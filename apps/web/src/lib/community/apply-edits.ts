import type { SupabaseClient } from "@supabase/supabase-js";
import { cardFields, MERGE_FIELDS, mergeCard, sameCard, sameField } from "./card-fields";
import { chunk, fetchAllRows } from "./db";
import { resolveFlags } from "./flags";
import {
  applyCardDiff,
  bumpPublicationVersion,
  continueRevisions,
  loadPublishedCards,
  recordChange,
  withDeckWriteLock,
  type CardDiff,
  type DeckWriteLockOptions,
  type ProjectCard,
  type PublishChanges,
  type PublishedCard,
} from "./publish";
import { withAuthorMedia } from "./shared-media";
import { PUBLICATION_CARD_COLUMNS, type DeckPublication, type PublicationCardContent } from "./types";

/**
 * One change to a shared deck's cards, from a suggestion, a maintainer's own
 * edit, or a revert. An edit applies the fields that differ between `base`
 * and `proposed`, so a field the deck changed meanwhile and the edit didn't
 * touch keeps the deck's newer words. Without a base, every proposed field
 * applies.
 */
export type DeckEdit =
  | { op: "edit"; source_card_id: string; base?: PublicationCardContent | null; proposed: PublicationCardContent }
  | { op: "add"; proposed: PublicationCardContent; source_card_id?: string | null; local_card_id?: string | null }
  | { op: "remove"; source_card_id: string };

export type ApplyEditsInput = {
  publicationId: string;
  actorId: string;
  edits: DeckEdit[];
  summary?: string | null;
  kind?: "publish" | "revert";
  suggestionId?: string | null;
};

export type ApplyEditsResult = {
  publication: DeckPublication;
  changes: PublishChanges;
  changeId: string | null;
  /** Source ids given to added cards, in the order the additions came. */
  addedSourceIds: string[];
};

export const EMPTY_DECK_MESSAGE =
  "This would remove every card in the deck. A shared deck keeps at least one card.";

/** The fields of `proposed` that differ from `base`, laid over `current`. */
export function applyOnto(
  current: PublicationCardContent,
  base: PublicationCardContent | null | undefined,
  proposed: PublicationCardContent,
): PublicationCardContent {
  if (!base) return cardFields(proposed);
  const next = { ...cardFields(current) } as Record<string, unknown>;
  for (const field of MERGE_FIELDS) {
    if (!sameField(field, proposed[field], base[field])) next[field] = proposed[field];
  }
  return next as PublicationCardContent;
}

type OwnerCard = PublicationCardContent & { id: string };

async function loadOwnerCards(service: SupabaseClient, projectId: string): Promise<Map<string, OwnerCard>> {
  const rows = await fetchAllRows<Record<string, unknown>>((from, to) =>
    service
      .from("cards")
      .select(`id, ${PUBLICATION_CARD_COLUMNS}, generation_jobs!inner(sources!inner(project_id))`)
      .eq("generation_jobs.sources.project_id", projectId)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return new Map(
    rows.map((row) => [
      row.id as string,
      { id: row.id as string, ...cardFields(row as unknown as PublicationCardContent) },
    ]),
  );
}

/** The job new cards in the owner's deck go into: its newest one, or a new one. */
async function ownerJobForNewCards(service: SupabaseClient, projectId: string): Promise<string> {
  const { data: jobs } = await service
    .from("generation_jobs")
    .select("id, created_at, sources!inner(project_id)")
    .eq("sources.project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(1);
  const existing = jobs?.[0]?.id as string | undefined;
  if (existing) return existing;

  const { data: source, error: sourceError } = await service
    .from("sources")
    .insert({ project_id: projectId, type: "text", raw_text: "Added to the shared deck" })
    .select("id")
    .single();
  if (sourceError || !source) throw new Error(sourceError?.message ?? "Could not add to the deck");
  const { data: job, error: jobError } = await service
    .from("generation_jobs")
    .insert({ source_id: source.id, status: "ready", progress: 100 })
    .select("id")
    .single();
  if (jobError || !job) throw new Error(jobError?.message ?? "Could not add to the deck");
  return job.id as string;
}

/**
 * Apply changes to a shared deck as one publish. Runs with the service role;
 * the caller has already checked the actor may make them.
 *
 * The owner's own deck is the source the published cards come from, so it is
 * changed too, field by field, keeping any edit the owner hasn't published
 * yet. Otherwise the owner's next publish would undo the change. The deck's
 * version goes up once every card is written, then the change is logged.
 * Followers' copies are not touched here: call `syncFollowersOfPublication`.
 *
 * The whole change holds the deck's write lock, so a publish or another
 * accepted change waits for this one and then reads what it wrote.
 */
export async function applyDeckEdits(
  service: SupabaseClient,
  input: ApplyEditsInput,
  lock: DeckWriteLockOptions = {},
): Promise<ApplyEditsResult> {
  return withDeckWriteLock(service, input.publicationId, () => applyEditsLocked(service, input), lock);
}

async function applyEditsLocked(service: SupabaseClient, input: ApplyEditsInput): Promise<ApplyEditsResult> {
  const { data: publication, error } = await service
    .from("deck_publications")
    .select("*")
    .eq("id", input.publicationId)
    .single();
  if (error || !publication) throw new Error("Deck not found");

  const projectId = publication.source_project_id as string;
  const [published, ownerCards] = await Promise.all([
    loadPublishedCards(service, input.publicationId),
    loadOwnerCards(service, projectId),
  ]);
  const bySource = new Map(published.filter((c) => c.source_card_id).map((c) => [c.source_card_id!, c]));
  const authorMedia = <T extends PublicationCardContent>(card: T) =>
    withAuthorMedia(card, publication.publisher_id as string, input.publicationId);

  const diff: CardDiff = { added: [], edited: [], removed: [] };
  const ownerUpdates: Array<{ id: string; fields: PublicationCardContent }> = [];
  const ownerInserts: Array<PublicationCardContent & { id: string }> = [];
  const ownerDeletes: string[] = [];
  const addedSourceIds: string[] = [];
  const touched = new Set<string>();
  let nextSort = Math.max(0, ...published.map((c) => c.sort_order ?? 0)) + 1;

  for (const edit of input.edits) {
    if (edit.op === "edit") {
      const before = bySource.get(edit.source_card_id);
      if (!before || touched.has(edit.source_card_id)) continue;
      const after = applyOnto(before, edit.base, edit.proposed);
      if (sameCard(before, after)) continue;
      touched.add(edit.source_card_id);
      diff.edited.push({ before, after: { ...after, source_card_id: edit.source_card_id } });
      const mine = ownerCards.get(edit.source_card_id);
      if (mine) {
        // The owner's card points at their own images and the published card at
        // the deck's copies. Compared as they are, every field with an image
        // would look like an edit the owner hasn't published, the change would
        // skip their card, and their next publish would undo it.
        const own = authorMedia(mine);
        const merged = mergeCard(own, authorMedia(before), authorMedia(after));
        if (merged.changed) {
          // A field the change left alone stays exactly as the owner has it;
          // a changed one takes the published words, images included.
          const fields = { ...cardFields(mine) } as Record<string, unknown>;
          for (const field of MERGE_FIELDS) {
            if (!sameField(field, merged.fields[field], own[field])) fields[field] = after[field];
          }
          ownerUpdates.push({ id: mine.id, fields: fields as PublicationCardContent });
        }
      }
    } else if (edit.op === "remove") {
      const before = bySource.get(edit.source_card_id);
      if (!before || touched.has(edit.source_card_id)) continue;
      touched.add(edit.source_card_id);
      diff.removed.push(before);
      if (ownerCards.has(edit.source_card_id)) ownerDeletes.push(edit.source_card_id);
    } else {
      // A restored card keeps its old id; a new one gets a fresh id, which is also the owner's card id.
      const sourceId = edit.source_card_id && !bySource.has(edit.source_card_id) ? edit.source_card_id : crypto.randomUUID();
      const fields = { ...cardFields(edit.proposed), sort_order: edit.proposed.sort_order ?? nextSort++ };
      diff.added.push({ ...fields, source_card_id: sourceId } as ProjectCard);
      addedSourceIds.push(sourceId);
      if (!ownerCards.has(sourceId)) ownerInserts.push({ id: sourceId, ...fields });
    }
  }

  const changes: PublishChanges = {
    added: diff.added.length,
    edited: diff.edited.length,
    removed: diff.removed.length,
  };
  if (changes.added + changes.edited + changes.removed === 0) {
    return { publication: publication as DeckPublication, changes, changeId: null, addedSourceIds };
  }

  // An emptied deck can't be added, synced or published again, and the owner's
  // own cards would go with it.
  if (changes.removed > 0 && published.length + changes.added - changes.removed <= 0) {
    throw new Error(EMPTY_DECK_MESSAGE);
  }

  // The owner's deck first: if this fails, nothing is published.
  if (ownerInserts.length > 0) {
    const jobId = await ownerJobForNewCards(service, projectId);
    for (const batch of chunk(ownerInserts, 500)) {
      const { error: insertError } = await service.from("cards").insert(batch.map((card) => ({ ...card, job_id: jobId })));
      if (insertError) throw new Error(insertError.message);
    }
  }
  for (const { id, fields } of ownerUpdates) {
    const { error: updateError } = await service.from("cards").update(cardFields(fields)).eq("id", id);
    if (updateError) throw new Error(updateError.message);
  }

  await continueRevisions(service, input.publicationId, diff.added);
  await applyCardDiff(service, input.publicationId, diff);

  for (const batch of chunk(ownerDeletes, 200)) {
    const { error: deleteError } = await service.from("cards").delete().in("id", batch);
    if (deleteError) throw new Error(deleteError.message);
  }

  const now = new Date().toISOString();
  const updated = await bumpPublicationVersion(service, input.publicationId, publication.version as number, {
    card_count: published.length + changes.added - changes.removed,
    updated_at: now,
    content_updated_at: now,
  });

  const changeId = await recordChange(
    service,
    input.publicationId,
    updated.version,
    input.actorId,
    input.summary?.trim() || null,
    diff,
    { kind: input.kind ?? "publish", suggestionId: input.suggestionId ?? null },
  );

  // Flags on a card the change fixed or removed are dealt with.
  const fixed = [...diff.edited.map(({ after }) => after.source_card_id), ...diff.removed.map((c) => c.source_card_id!)];
  if (fixed.length > 0) {
    await resolveFlags(service, { publicationId: input.publicationId, sourceCardIds: fixed, actorId: input.actorId }).catch(
      (error: unknown) => console.warn("[community] could not close flags", error),
    );
  }

  return { publication: updated, changes, changeId, addedSourceIds };
}

export type { PublishedCard };
