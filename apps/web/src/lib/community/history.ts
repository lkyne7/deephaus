import type { SupabaseClient } from "@supabase/supabase-js";
import { applyDeckEdits, type DeckEdit } from "./apply-edits";
import { cardFields } from "./card-fields";
import { chunk, fetchAllRows, isMissingSchema } from "./db";
import { needsSecondMaintainer, SECOND_MAINTAINER_MESSAGE } from "./sharing";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

export type DeckChange = {
  id: string;
  version: number;
  author_id: string | null;
  kind: "publish" | "revert";
  summary: string | null;
  added: number;
  edited: number;
  removed: number;
  created_at: string;
  suggestion_id: string | null;
  /** Who accepted the suggestion behind this change, if one was. */
  accepted_by: string | null;
};

/** A deck's changes, newest first. `before` pages back from a version. */
export async function listChanges(
  service: SupabaseClient,
  publicationId: string,
  page: { before?: number; limit?: number } = {},
): Promise<DeckChange[]> {
  let query = service
    .from("deck_changes")
    .select("id, version, author_id, kind, summary, added, edited, removed, created_at, suggestion_id")
    .eq("publication_id", publicationId);
  if (page.before) query = query.lt("version", page.before);
  const { data, error } = await query.order("version", { ascending: false }).limit(page.limit ?? 30);
  if (error) {
    if (isMissingSchema(error)) return [];
    throw new Error(error.message);
  }
  const changes = (data ?? []) as Array<Omit<DeckChange, "accepted_by">>;
  const suggestionIds = changes.map((c) => c.suggestion_id).filter((id): id is string => !!id);
  const acceptedBy = new Map<string, string | null>();
  for (const batch of chunk(suggestionIds, 100)) {
    const { data: rows } = await service.from("deck_suggestions").select("id, resolved_by").in("id", batch);
    for (const row of rows ?? []) acceptedBy.set(row.id as string, (row.resolved_by as string | null) ?? null);
  }
  return changes.map((change) => ({
    ...change,
    accepted_by: change.suggestion_id ? (acceptedBy.get(change.suggestion_id) ?? null) : null,
  }));
}

export type CardRevisionView = {
  source_card_id: string;
  op: "add" | "edit" | "remove";
  revision: number;
  /** The card before this change; null for an addition. */
  before: PublicationCardContent | null;
  /** The card after it; null for a removal. */
  after: PublicationCardContent | null;
  /** True while the deck still says what this change made it say. */
  current: boolean;
};

type RevisionRow = {
  source_card_id: string;
  revision: number;
  op: "add" | "edit" | "remove";
  content: PublicationCardContent;
};

/** Every card a change touched, as it was before and after. */
export async function loadChangeCards(
  service: SupabaseClient,
  publicationId: string,
  changeId: string,
): Promise<CardRevisionView[]> {
  // Every row, however many: a first publish touches each card, and an undo
  // worked from a list cut at the response cap would undo only part of it.
  const rows = await fetchAllRows<RevisionRow>((from, to) =>
    service
      .from("publication_card_revisions")
      .select("source_card_id, revision, op, content")
      .eq("publication_id", publicationId)
      .eq("change_id", changeId)
      .order("source_card_id", { ascending: true })
      .order("revision", { ascending: true })
      .range(from, to),
  );
  if (rows.length === 0) return [];

  // The revision before each one, for an edit's "before".
  const previous = new Map<string, RevisionRow>();
  const edited = rows.filter((row) => row.op === "edit");
  for (const batch of chunk(edited, 100)) {
    const prior = await fetchAllRows<RevisionRow>((from, to) =>
      service
        .from("publication_card_revisions")
        .select("source_card_id, revision, op, content")
        .eq("publication_id", publicationId)
        .in("source_card_id", batch.map((row) => row.source_card_id))
        .order("source_card_id", { ascending: true })
        .order("revision", { ascending: true })
        .range(from, to),
    );
    for (const row of prior) {
      const wanted = batch.find((r) => r.source_card_id === row.source_card_id);
      if (wanted && row.revision === wanted.revision - 1) previous.set(row.source_card_id, row);
    }
  }

  const live = new Map<string, number>();
  for (const batch of chunk(rows.map((row) => row.source_card_id), 200)) {
    const { data: cards } = await service
      .from("publication_cards")
      .select("source_card_id, revision")
      .eq("publication_id", publicationId)
      .in("source_card_id", batch);
    for (const card of cards ?? []) live.set(card.source_card_id as string, (card.revision as number) ?? 1);
  }

  return rows.map((row) => ({
    source_card_id: row.source_card_id,
    op: row.op,
    revision: row.revision,
    before:
      row.op === "add" ? null : row.op === "remove" ? cardFields(row.content) : previous.get(row.source_card_id)?.content ?? null,
    after: row.op === "remove" ? null : cardFields(row.content),
    current: row.op === "remove" ? !live.has(row.source_card_id) : live.get(row.source_card_id) === row.revision,
  }));
}

/**
 * Undo a change, as a new change: added cards are removed, edited cards go
 * back to what they said before, removed cards come back with their old id,
 * so learners who still have them stay linked. A card changed again since is
 * put back too: a revert restores what the deck said before this change.
 */
export async function revertChange(
  service: SupabaseClient,
  input: { publicationId: string; changeId: string; actorId: string },
) {
  const { data: change } = await service
    .from("deck_changes")
    .select("id, version, summary")
    .eq("id", input.changeId)
    .eq("publication_id", input.publicationId)
    .maybeSingle();
  if (!change) throw new Error("Change not found");
  // An undo publishes straight away, with no suggestion a second maintainer could review.
  if (await needsSecondMaintainer(service, input.publicationId, input.actorId)) {
    throw new Error(`${SECOND_MAINTAINER_MESSAGE} Only its owner can undo a change.`);
  }

  const cards = await loadChangeCards(service, input.publicationId, input.changeId);
  const edits: DeckEdit[] = [];
  for (const card of cards) {
    if (card.op === "add") {
      edits.push({ op: "remove", source_card_id: card.source_card_id });
    } else if (card.op === "remove" && card.before) {
      edits.push({ op: "add", source_card_id: card.source_card_id, proposed: card.before });
    } else if (card.op === "edit" && card.before) {
      const { data: now } = await service
        .from("publication_cards")
        .select(PUBLICATION_CARD_COLUMNS)
        .eq("publication_id", input.publicationId)
        .eq("source_card_id", card.source_card_id)
        .maybeSingle();
      if (now) {
        edits.push({
          op: "edit",
          source_card_id: card.source_card_id,
          base: cardFields(now as unknown as PublicationCardContent),
          proposed: card.before,
        });
      }
    }
  }
  if (edits.length === 0) throw new Error("Nothing in this change can be undone");

  const label = change.summary ? `"${change.summary}"` : `the change of version ${change.version}`;
  return applyDeckEdits(service, {
    publicationId: input.publicationId,
    actorId: input.actorId,
    edits,
    summary: `Reverted ${label}`.slice(0, 500),
    kind: "revert",
  });
}
