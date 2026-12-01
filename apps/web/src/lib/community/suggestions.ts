import type { SupabaseClient } from "@supabase/supabase-js";
import { applyDeckEdits, type DeckEdit } from "./apply-edits";
import { cardFields, hasPersonalEdits, PERSONAL_FIELDS, sameField, type PersonalField } from "./card-fields";
import { saveCardLinks } from "./clone";
import { chunk, fetchAllRows } from "./db";
import { maintainerIds, notify } from "./notifications";
import { canMaintain, canSuggest, type DeckAccess } from "./roles";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

export const SUGGESTION_KINDS = [
  "content_error",
  "adds_detail",
  "clearer_wording",
  "typo",
  "duplicate",
  "other",
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];

export type SuggestionStatus = "open" | "changes_requested" | "accepted" | "rejected" | "withdrawn";

/** A card in someone's copy whose shared fields they changed and haven't suggested yet. */
export type PendingEdit = {
  source_card_id: string;
  local_card_id: string;
  base: PublicationCardContent;
  base_revision: number | null;
  local: PublicationCardContent;
  /** The fields they changed. */
  fields: PersonalField[];
};

type Link = {
  source_card_id: string;
  local_card_id: string | null;
  base: PublicationCardContent | null;
  base_revision: number | null;
};

async function loadLocalCards(
  service: SupabaseClient,
  projectId: string,
): Promise<Map<string, PublicationCardContent & { id: string }>> {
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

/** Source ids already in this person's open suggestions for the deck. */
async function openlySuggested(service: SupabaseClient, publicationId: string, userId: string): Promise<Set<string>> {
  const { data: open } = await service
    .from("deck_suggestions")
    .select("id")
    .eq("publication_id", publicationId)
    .eq("author_id", userId)
    .in("status", ["open", "changes_requested"]);
  const ids = (open ?? []).map((row) => row.id as string);
  if (ids.length === 0) return new Set();
  const items: Array<{ source_card_id: string | null }> = [];
  for (const batch of chunk(ids, 100)) {
    const { data } = await service.from("deck_suggestion_items").select("source_card_id").in("suggestion_id", batch);
    items.push(...((data ?? []) as Array<{ source_card_id: string | null }>));
  }
  return new Set(items.map((item) => item.source_card_id).filter((id): id is string => !!id));
}

/**
 * The shared cards someone changed in their copy and hasn't suggested yet.
 * These are the Changes bar's count, and what Suggest or Publish sends.
 */
export async function loadPendingEdits(
  service: SupabaseClient,
  publicationId: string,
  userId: string,
  subscription: { id: string; local_project_id: string },
): Promise<PendingEdit[]> {
  const [links, local, suggested] = await Promise.all([
    fetchAllRows<Link>((from, to) =>
      service
        .from("deck_subscription_cards")
        .select("source_card_id, local_card_id, base, base_revision")
        .eq("subscription_id", subscription.id)
        .order("source_card_id", { ascending: true })
        .range(from, to),
    ),
    loadLocalCards(service, subscription.local_project_id),
    openlySuggested(service, publicationId, userId),
  ]);

  const pending: PendingEdit[] = [];
  for (const link of links) {
    if (!link.base || !link.local_card_id || suggested.has(link.source_card_id)) continue;
    const mine = local.get(link.local_card_id);
    if (!mine || !hasPersonalEdits(mine, link.base)) continue;
    pending.push({
      source_card_id: link.source_card_id,
      local_card_id: mine.id,
      base: cardFields(link.base),
      base_revision: link.base_revision,
      local: cardFields(mine),
      fields: PERSONAL_FIELDS.filter((field) => !sameField(field, mine[field], link.base![field])),
    });
  }
  return pending.sort((a, b) => (a.local.sort_order ?? 0) - (b.local.sort_order ?? 0));
}

export type SuggestionItemInput = {
  op: "edit" | "add" | "remove";
  /** The published card, for an edit or removal. */
  source_card_id?: string;
  /** The person's own card, for an addition. */
  local_card_id?: string;
  kind?: SuggestionKind;
  reason?: string | null;
  source_url?: string | null;
};

export type CreateSuggestionInput = {
  publicationId: string;
  userId: string;
  access: DeckAccess;
  items: SuggestionItemInput[];
  note?: string | null;
  /** A maintainer publishing their own edits: accepted as it is made. */
  publish?: boolean;
};

export type CreateSuggestionResult = {
  suggestionId: string;
  status: SuggestionStatus;
  /** Set when it was published: followers then need updating. */
  changeId: string | null;
};

const clean = (text: string | null | undefined, max: number) => {
  const trimmed = text?.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

/**
 * Turn someone's own edits into a suggestion, or, for a maintainer who
 * publishes, into a change to the deck. Each edit carries what the published
 * card said when they started (`base`) and what their card says now.
 */
export async function createSuggestion(
  service: SupabaseClient,
  input: CreateSuggestionInput,
): Promise<CreateSuggestionResult> {
  const { access } = input;
  if (!canSuggest(access)) throw new Error("Add this deck to suggest changes to it");
  if (input.publish && !canMaintain(access.role)) throw new Error("Only maintainers can publish changes");
  if (input.items.length === 0) throw new Error("Choose at least one change");

  let { data: publication } = await service
    .from("deck_publications")
    .select("id, version, require_review")
    .eq("id", input.publicationId)
    .single();
  if (!publication) {
    // Before the sharing migration there is no review setting.
    ({ data: publication } = await service.from("deck_publications").select("id, version").eq("id", input.publicationId).single());
  }
  if (!publication) throw new Error("Deck not found");
  // A deck can ask that a maintainer's own changes wait for a second maintainer.
  const publish = Boolean(input.publish) && !(publication as { require_review?: boolean }).require_review;

  const pending = access.subscription
    ? await loadPendingEdits(service, input.publicationId, input.userId, access.subscription)
    : [];
  const pendingBySource = new Map(pending.map((edit) => [edit.source_card_id, edit]));
  const localCards = access.subscription ? await loadLocalCards(service, access.subscription.local_project_id) : new Map();

  const rows: Array<Record<string, unknown>> = [];
  for (const [index, item] of input.items.entries()) {
    const common = {
      kind: item.kind ?? "other",
      reason: clean(item.reason, 1000),
      source_url: clean(item.source_url, 500),
      sort_order: index,
    };
    if (item.op === "edit") {
      const edit = item.source_card_id ? pendingBySource.get(item.source_card_id) : undefined;
      if (!edit) throw new Error("That card has no changes to suggest");
      rows.push({
        ...common,
        op: "edit",
        source_card_id: edit.source_card_id,
        local_card_id: edit.local_card_id,
        base: edit.base,
        base_revision: edit.base_revision,
        proposed: edit.local,
      });
    } else if (item.op === "add") {
      const card = item.local_card_id ? localCards.get(item.local_card_id) : undefined;
      if (!card) throw new Error("That card isn't in your copy");
      rows.push({ ...common, op: "add", local_card_id: card.id, base: null, proposed: cardFields(card) });
    } else {
      if (!item.source_card_id) throw new Error("Choose the card to remove");
      const { data: published } = await service
        .from("publication_cards")
        .select(`${PUBLICATION_CARD_COLUMNS}, revision`)
        .eq("publication_id", input.publicationId)
        .eq("source_card_id", item.source_card_id)
        .maybeSingle();
      if (!published) throw new Error("That card isn't in the deck any more");
      rows.push({
        ...common,
        op: "remove",
        source_card_id: item.source_card_id,
        base: cardFields(published as unknown as PublicationCardContent),
        base_revision: (published as { revision?: number }).revision ?? null,
        proposed: null,
      });
    }
  }

  const { data: suggestion, error } = await service
    .from("deck_suggestions")
    .insert({
      publication_id: input.publicationId,
      author_id: input.userId,
      status: "open",
      note: clean(input.note, 1000),
      base_version: publication.version,
    })
    .select("id")
    .single();
  if (error || !suggestion) throw new Error(error?.message ?? "Could not save the suggestion");
  const suggestionId = suggestion.id as string;

  const { error: itemsError } = await service
    .from("deck_suggestion_items")
    .insert(rows.map((row) => ({ ...row, suggestion_id: suggestionId })));
  if (itemsError) {
    await service.from("deck_suggestions").delete().eq("id", suggestionId);
    throw new Error(itemsError.message);
  }

  if (publish) {
    try {
      const accepted = await acceptSuggestion(service, { suggestionId, actorId: input.userId, own: true });
      return { suggestionId, status: "accepted", changeId: accepted.changeId };
    } catch (error) {
      // It was only the vehicle for this publish. Left open, it would hide the
      // maintainer's edits from their Changes bar with nothing published.
      await service.from("deck_suggestions").delete().eq("id", suggestionId);
      throw error;
    }
  }

  await notify(
    service,
    (await maintainerIds(service, input.publicationId)).map((userId) => ({
      user_id: userId,
      kind: "suggestion_received" as const,
      publication_id: input.publicationId,
      suggestion_id: suggestionId,
      actor_id: input.userId,
      data: { count: rows.length },
    })),
  );
  return { suggestionId, status: "open", changeId: null };
}

type SuggestionRow = {
  id: string;
  publication_id: string;
  author_id: string | null;
  status: SuggestionStatus;
  note: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
};

type ItemRow = {
  id: string;
  op: "edit" | "add" | "remove";
  source_card_id: string | null;
  local_card_id: string | null;
  reason: string | null;
  base: PublicationCardContent | null;
  proposed: PublicationCardContent | null;
  sort_order: number;
};

async function loadSuggestion(service: SupabaseClient, suggestionId: string) {
  const { data: suggestion } = await service
    .from("deck_suggestions")
    .select("id, publication_id, author_id, status, note, resolved_by, resolved_at")
    .eq("id", suggestionId)
    .maybeSingle();
  if (!suggestion) throw new Error("Suggestion not found");
  const { data: items } = await service
    .from("deck_suggestion_items")
    .select("id, op, source_card_id, local_card_id, reason, base, proposed, sort_order")
    .eq("suggestion_id", suggestionId)
    .order("sort_order", { ascending: true });
  return { suggestion: suggestion as SuggestionRow, items: (items ?? []) as ItemRow[] };
}

const isActive = (status: SuggestionStatus) => status === "open" || status === "changes_requested";

export const NOTHING_TO_ACCEPT_MESSAGE =
  "Nothing in this suggestion would change the deck now: its cards were removed, or already say this. Reject it instead.";

/**
 * Publish a suggestion. A maintainer may change what it proposes first ("Edit,
 * then accept"): `edited` replaces an item's proposed card. The suggester's
 * own card for an added card is linked to the new published card, so their
 * copy doesn't get it twice.
 */
export async function acceptSuggestion(
  service: SupabaseClient,
  input: {
    suggestionId: string;
    actorId: string;
    edited?: Record<string, PublicationCardContent>;
    note?: string | null;
    /** A maintainer publishing their own change, already allowed by the deck's settings. */
    own?: boolean;
  },
): Promise<{ changeId: string | null; publicationId: string }> {
  const { suggestion, items } = await loadSuggestion(service, input.suggestionId);
  if (!isActive(suggestion.status)) throw new Error("This suggestion was already closed");
  if (!input.own && suggestion.author_id === input.actorId) {
    const { data: deck } = await service
      .from("deck_publications")
      .select("require_review")
      .eq("id", suggestion.publication_id)
      .maybeSingle();
    if (deck?.require_review) throw new Error("Another maintainer has to accept your own change");
  }

  const edits: DeckEdit[] = items.map((item) => {
    const proposed = input.edited?.[item.id] ?? item.proposed;
    if (item.op === "remove") return { op: "remove", source_card_id: item.source_card_id! };
    if (item.op === "add") return { op: "add", proposed: proposed!, local_card_id: item.local_card_id };
    return { op: "edit", source_card_id: item.source_card_id!, base: item.base, proposed: proposed! };
  });

  // Claim it before publishing: of two accepts at once, only one finds it still
  // open. The other would publish its added cards a second time.
  const { data: claimed } = await service
    .from("deck_suggestions")
    .update({ status: "accepted", resolved_by: input.actorId, resolved_at: new Date().toISOString() })
    .eq("id", suggestion.id)
    .in("status", ["open", "changes_requested"])
    .select("id")
    .maybeSingle();
  if (!claimed) throw new Error("This suggestion was already closed");

  const summary = suggestion.note ?? items.find((item) => item.reason)?.reason ?? null;
  let result: Awaited<ReturnType<typeof applyDeckEdits>>;
  try {
    result = await applyDeckEdits(service, {
      publicationId: suggestion.publication_id,
      actorId: suggestion.author_id ?? input.actorId,
      edits,
      summary,
      suggestionId: suggestion.id,
    });
    // Its cards are gone from the deck, or already say this: telling the author
    // it was accepted would be untrue.
    if (result.changes.added + result.changes.edited + result.changes.removed === 0) {
      throw new Error(NOTHING_TO_ACCEPT_MESSAGE);
    }
  } catch (error) {
    // Nothing was published: the suggestion goes back to how it was.
    await service
      .from("deck_suggestions")
      .update({
        status: suggestion.status,
        resolved_by: suggestion.resolved_by ?? null,
        resolved_at: suggestion.resolved_at ?? null,
      })
      .eq("id", suggestion.id);
    throw error;
  }

  // Give accepted additions their published ids, and link the suggester's own cards to them.
  const adds = items.filter((item) => item.op === "add");
  if (adds.length > 0) {
    for (const [index, item] of adds.entries()) {
      await service
        .from("deck_suggestion_items")
        .update({ source_card_id: result.addedSourceIds[index] })
        .eq("id", item.id);
    }
    const { data: subscription } = suggestion.author_id
      ? await service
          .from("deck_subscriptions")
          .select("id")
          .eq("publication_id", suggestion.publication_id)
          .eq("subscriber_id", suggestion.author_id)
          .maybeSingle()
      : { data: null };
    if (subscription) {
      await saveCardLinks(
        service,
        subscription.id as string,
        adds
          .map((item, index) => ({ item, sourceId: result.addedSourceIds[index] }))
          .filter(({ item, sourceId }) => item.local_card_id && sourceId)
          .map(({ item, sourceId }) => ({
            source_card_id: sourceId,
            local_card_id: item.local_card_id,
            base: cardFields((input.edited?.[item.id] ?? item.proposed)!),
            base_revision: 1,
            personal_fields: [],
          })),
      );
    }
  }

  await service
    .from("deck_suggestions")
    .update({
      status: "accepted",
      resolved_by: input.actorId,
      resolved_at: new Date().toISOString(),
      resolution_note: clean(input.note, 1000),
      change_id: result.changeId,
      updated_at: new Date().toISOString(),
    })
    .eq("id", suggestion.id);

  if (suggestion.author_id) {
    await notify(service, [
      {
        user_id: suggestion.author_id,
        kind: "suggestion_accepted",
        publication_id: suggestion.publication_id,
        suggestion_id: suggestion.id,
        change_id: result.changeId,
        actor_id: input.actorId,
      },
    ]);
  }
  return { changeId: result.changeId, publicationId: suggestion.publication_id };
}

/** Close or send back a suggestion, with a note for its author. */
export async function resolveSuggestion(
  service: SupabaseClient,
  input: { suggestionId: string; actorId: string; action: "reject" | "request_changes"; note?: string | null },
): Promise<void> {
  const { suggestion } = await loadSuggestion(service, input.suggestionId);
  if (!isActive(suggestion.status)) throw new Error("This suggestion was already closed");
  const rejected = input.action === "reject";
  await service
    .from("deck_suggestions")
    .update({
      status: rejected ? "rejected" : "changes_requested",
      resolved_by: input.actorId,
      resolved_at: rejected ? new Date().toISOString() : null,
      resolution_note: clean(input.note, 1000),
      updated_at: new Date().toISOString(),
    })
    .eq("id", suggestion.id);
  if (suggestion.author_id) {
    await notify(service, [
      {
        user_id: suggestion.author_id,
        kind: rejected ? "suggestion_rejected" : "changes_requested",
        publication_id: suggestion.publication_id,
        suggestion_id: suggestion.id,
        actor_id: input.actorId,
        data: input.note?.trim() ? { note: input.note.trim().slice(0, 300) } : {},
      },
    ]);
  }
}

/** The author takes their suggestion back. */
export async function withdrawSuggestion(service: SupabaseClient, suggestionId: string, userId: string): Promise<void> {
  const { suggestion } = await loadSuggestion(service, suggestionId);
  if (suggestion.author_id !== userId) throw new Error("Only its author can withdraw a suggestion");
  if (!isActive(suggestion.status)) throw new Error("This suggestion was already closed");
  await service
    .from("deck_suggestions")
    .update({ status: "withdrawn", updated_at: new Date().toISOString() })
    .eq("id", suggestionId);
}

/**
 * After changes were asked for, the author edits their cards and sends the
 * suggestion again: each item takes what the author's card says now.
 */
export async function resubmitSuggestion(
  service: SupabaseClient,
  input: { suggestionId: string; userId: string; subscription: { local_project_id: string } },
): Promise<void> {
  const { suggestion, items } = await loadSuggestion(service, input.suggestionId);
  if (suggestion.author_id !== input.userId) throw new Error("Only its author can change a suggestion");
  if (suggestion.status !== "changes_requested") throw new Error("Only a suggestion sent back can be resubmitted");
  const local = await loadLocalCards(service, input.subscription.local_project_id);
  for (const item of items) {
    if (item.op === "remove" || !item.local_card_id) continue;
    const card = local.get(item.local_card_id);
    if (!card) continue;
    await service.from("deck_suggestion_items").update({ proposed: cardFields(card) }).eq("id", item.id);
  }
  await service
    .from("deck_suggestions")
    .update({ status: "open", updated_at: new Date().toISOString() })
    .eq("id", suggestion.id);
  await notify(
    service,
    (await maintainerIds(service, suggestion.publication_id)).map((userId) => ({
      user_id: userId,
      kind: "suggestion_received" as const,
      publication_id: suggestion.publication_id,
      suggestion_id: suggestion.id,
      actor_id: input.userId,
      data: { resubmitted: true },
    })),
  );
}

export type SuggestionView = {
  id: string;
  author_id: string | null;
  status: SuggestionStatus;
  note: string | null;
  base_version: number;
  created_at: string;
  updated_at: string;
  resolved_by: string | null;
  resolution_note: string | null;
  /** The AI's advice, when a maintainer asked for it. For maintainers only. */
  ai_check?: unknown;
  ai_checked_at?: string | null;
  items: Array<
    ItemRow & {
      kind: SuggestionKind;
      source_url: string | null;
      base_revision: number | null;
      /** What the deck says now, to show the change against. Null for an addition or a card gone since. */
      current: PublicationCardContent | null;
      current_revision: number | null;
    }
  >;
};

/**
 * A suggestion's AI check, for its maintainers. A check made before the
 * suggestion last changed is about other words: it is left out, so they can
 * ask again (asking rechecks on the same rule).
 */
export function currentAiCheck(check: unknown, checkedAt: string | null | undefined, updatedAt: string) {
  const current = !!check && !!checkedAt && Date.parse(checkedAt) >= Date.parse(updatedAt);
  return { ai_check: current ? check : null, ai_checked_at: current ? (checkedAt ?? null) : null };
}

/** Suggestions for a deck, newest first, with what each card says now. */
export async function listSuggestions(
  service: SupabaseClient,
  publicationId: string,
  filter: { statuses?: SuggestionStatus[]; authorId?: string; limit?: number } = {},
): Promise<SuggestionView[]> {
  let query = service
    .from("deck_suggestions")
    .select("*")
    .eq("publication_id", publicationId);
  if (filter.statuses?.length) query = query.in("status", filter.statuses);
  if (filter.authorId) query = query.eq("author_id", filter.authorId);
  const { data: suggestions, error } = await query.order("created_at", { ascending: false }).limit(filter.limit ?? 100);
  if (error) throw new Error(error.message);
  const list = (suggestions ?? []) as Array<Omit<SuggestionView, "items">>;
  if (list.length === 0) return [];

  type StoredItem = Omit<SuggestionView["items"][number], "current" | "current_revision"> & { suggestion_id: string };
  const items: StoredItem[] = [];
  for (const batch of chunk(list.map((s) => s.id), 100)) {
    const { data } = await service
      .from("deck_suggestion_items")
      .select("id, suggestion_id, op, source_card_id, local_card_id, kind, reason, source_url, base, base_revision, proposed, sort_order")
      .in("suggestion_id", batch)
      .order("sort_order", { ascending: true });
    items.push(...((data ?? []) as unknown as StoredItem[]));
  }

  const sourceIds = [...new Set(items.map((item) => item.source_card_id).filter((id): id is string => !!id))];
  const current = new Map<string, { fields: PublicationCardContent; revision: number | null }>();
  for (const batch of chunk(sourceIds, 200)) {
    const { data } = await service
      .from("publication_cards")
      .select(`source_card_id, revision, ${PUBLICATION_CARD_COLUMNS}`)
      .eq("publication_id", publicationId)
      .in("source_card_id", batch);
    for (const row of (data ?? []) as Array<Record<string, unknown>>) {
      current.set(row.source_card_id as string, {
        fields: cardFields(row as unknown as PublicationCardContent),
        revision: (row.revision as number | undefined) ?? null,
      });
    }
  }

  const bySuggestion = new Map<string, SuggestionView["items"]>();
  for (const item of items) {
    const now = item.source_card_id ? current.get(item.source_card_id) : undefined;
    const { suggestion_id: key, ...rest } = item;
    const row = { ...rest, current: now?.fields ?? null, current_revision: now?.revision ?? null };
    bySuggestion.set(key, [...(bySuggestion.get(key) ?? []), row]);
  }
  return list.map((suggestion) => ({ ...suggestion, items: bySuggestion.get(suggestion.id) ?? [] }));
}
