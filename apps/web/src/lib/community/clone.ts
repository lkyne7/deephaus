import type { SupabaseClient } from "@supabase/supabase-js";
import { cardFields, hasPersonalEdits, mergeCard, sameCard } from "./card-fields";
import { chunk, fetchAllRows, isMissingSchema } from "./db";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

/** A published card as a learner's copy receives it. */
export type IncomingCard = PublicationCardContent & {
  source_card_id?: string | null;
  /** The published card's revision; absent before the shared-deck migration. */
  revision?: number | null;
};

type CardInsert = PublicationCardContent & { id: string; job_id: string };

function cardInsert(jobId: string, card: PublicationCardContent): CardInsert {
  // The id is chosen here so each new card can be linked to its published card.
  return { id: crypto.randomUUID(), job_id: jobId, ...cardFields(card) };
}

/** What a card says, ignoring its tags and position. Two cards with one key are the same card. */
function contentKey(card: Pick<PublicationCardContent, "type" | "front" | "back" | "cloze_text" | "extra">): string {
  return JSON.stringify([card.type, card.front ?? "", card.back ?? "", card.cloze_text ?? "", card.extra ?? ""]);
}

/**
 * Which local card came from which published card. `local_card_id` is null
 * once the learner deleted their card, so updates leave it deleted. `base` is
 * what the published card said when this card was last synced.
 */
export type CardLink = {
  source_card_id: string;
  local_card_id: string | null;
  base?: PublicationCardContent | null;
  base_revision?: number | null;
  personal_fields?: string[];
};

/** A link for a card that now says exactly what the published card says. */
function linkTo(card: IncomingCard, localCardId: string, personal: string[] = []): CardLink {
  return {
    source_card_id: card.source_card_id!,
    local_card_id: localCardId,
    base: cardFields(card),
    base_revision: card.revision ?? null,
    personal_fields: personal,
  };
}

export async function createProjectFromCards(
  supabase: SupabaseClient,
  userId: string,
  title: string,
  cards: IncomingCard[],
): Promise<{ projectId: string; jobId: string; links: CardLink[] }> {
  const { data: project, error: projectError } = await supabase
    .from("projects")
    .insert({
      user_id: userId,
      name: title,
      deck_name: title,
      settings: { cardMix: "basic", detailLevel: "medium" },
    })
    .select("id")
    .single();

  if (projectError || !project) {
    throw new Error(projectError?.message ?? "Failed to create project");
  }

  const { data: source, error: sourceError } = await supabase
    .from("sources")
    .insert({
      project_id: project.id,
      type: "text",
      raw_text: "Imported from Dekki Community",
    })
    .select("id")
    .single();

  if (sourceError || !source) {
    throw new Error(sourceError?.message ?? "Failed to create source");
  }

  const { data: job, error: jobError } = await supabase
    .from("generation_jobs")
    .insert({
      source_id: source.id,
      status: "ready",
      progress: 100,
    })
    .select("id")
    .single();

  if (jobError || !job) {
    throw new Error(jobError?.message ?? "Failed to create generation job");
  }

  const links: CardLink[] = [];
  const rows = cards.map((card) => {
    const row = cardInsert(job.id, card);
    if (card.source_card_id) links.push(linkTo(card, row.id));
    return row;
  });
  for (const batch of chunk(rows, 500)) {
    const { error: cardsError } = await supabase.from("cards").insert(batch);
    if (cardsError) throw new Error(cardsError.message);
  }

  return { projectId: project.id, jobId: job.id, links };
}

const LINK_EXTRA_COLUMNS = ["base", "base_revision", "personal_fields"] as const;

/** True when a write failed because one of these columns isn't in the table yet. */
function missingColumn(error: { message?: string; code?: string }, columns: readonly string[]): boolean {
  if (error.code === "42703") return true;
  return columns.some((column) => (error.message ?? "").includes(`'${column}'`));
}

/** Remember which local card came from which published card. Skipped until the table exists. */
export async function saveCardLinks(
  supabase: SupabaseClient,
  subscriptionId: string,
  links: CardLink[],
): Promise<void> {
  let withBase = true;
  const rowsFor = (batch: CardLink[]) =>
    batch.map((link) => {
      const row: Record<string, unknown> = { subscription_id: subscriptionId, ...link };
      if (!withBase) for (const column of LINK_EXTRA_COLUMNS) delete row[column];
      return row;
    });
  for (const batch of chunk(links, 500)) {
    const write = () =>
      supabase.from("deck_subscription_cards").upsert(rowsFor(batch), { onConflict: "subscription_id,source_card_id" });
    let { error } = await write();
    if (error && withBase && isMissingSchema(error) && missingColumn(error, LINK_EXTRA_COLUMNS)) {
      // The links table is there but the shared-deck columns aren't yet.
      withBase = false;
      ({ error } = await write());
    }
    if (error) {
      if (isMissingSchema(error)) return;
      throw new Error(error.message);
    }
  }
}

async function loadCardLinks(supabase: SupabaseClient, subscriptionId: string): Promise<CardLink[]> {
  const read = (columns: string) =>
    fetchAllRows<CardLink>((from, to) =>
      supabase
        .from("deck_subscription_cards")
        .select(columns)
        .eq("subscription_id", subscriptionId)
        .order("source_card_id", { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: CardLink[] | null; error: { message: string } | null }>,
    );
  try {
    return await read(`source_card_id, local_card_id, ${LINK_EXTRA_COLUMNS.join(", ")}`);
  } catch {
    try {
      // Before the shared-deck migration: links have no base.
      return await read("source_card_id, local_card_id");
    } catch {
      // Before the listing migration: no links at all, so every update matches by content.
      return [];
    }
  }
}

type LocalCard = PublicationCardContent & { id: string; job_id: string };

export type SyncResult = {
  kept: number;
  updated: number;
  added: number;
  removed: number;
  /** Cards that keep at least one field of the learner's own. */
  personal: number;
  /** Published cards the learner deleted from their copy, left deleted. */
  dismissed: number;
};

/**
 * Bring a learner's copy up to date with the published deck without throwing
 * their progress or their own edits away.
 *
 * Review history hangs off the card row, so a card that is still in the deck
 * keeps its row. Each published card is paired with a local one: by the saved
 * link when there is one, otherwise with a local card that says the same thing.
 * A paired card is merged field by field (see `mergeCard`): fields the learner
 * edited stay theirs, the rest take the deck's new words. Published cards with
 * no pair are added, unless the learner deleted that card. A local card whose
 * published card is gone is removed, unless the learner had edited it: then it
 * stays as their own card, no longer linked.
 *
 * Cards the learner added themselves are never linked, so they are left alone,
 * except in a copy made before links existed: there the deck's first job holds
 * only published cards and is treated as such, as the old replace-all sync did.
 */
export async function syncProjectCards(
  supabase: SupabaseClient,
  subscriptionId: string,
  projectId: string,
  incoming: IncomingCard[],
): Promise<SyncResult> {
  const { data: jobs } = await supabase
    .from("generation_jobs")
    .select("id, created_at, sources!inner(project_id)")
    .eq("sources.project_id", projectId)
    .order("created_at", { ascending: true })
    .limit(1);
  const importJobId = jobs?.[0]?.id as string | undefined;
  if (!importJobId) throw new Error("Project has no generation job");

  const [local, links] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from("cards")
        .select(`id, job_id, ${PUBLICATION_CARD_COLUMNS}, generation_jobs!inner(sources!inner(project_id))`)
        .eq("generation_jobs.sources.project_id", projectId)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    loadCardLinks(supabase, subscriptionId),
  ]);

  const localById = new Map<string, LocalCard>(
    local.map((row) => [
      row.id as string,
      { id: row.id as string, job_id: row.job_id as string, ...cardFields(row as unknown as PublicationCardContent) },
    ]),
  );
  const linkBySource = new Map(links.map((link) => [link.source_card_id, link]));
  const linkedLocalIds = new Set(
    links.map((link) => link.local_card_id).filter((id): id is string => !!id && localById.has(id)),
  );
  const hadLinks = links.length > 0;

  // Unlinked cards in the import job, by what they say, for content matching.
  const byContent = new Map<string, string[]>();
  for (const card of localById.values()) {
    if (card.job_id !== importJobId || linkedLocalIds.has(card.id)) continue;
    const key = contentKey(card);
    byContent.set(key, [...(byContent.get(key) ?? []), card.id]);
  }

  const paired = new Set<string>();
  const updates: Array<{ id: string; card: PublicationCardContent }> = [];
  const inserts: CardInsert[] = [];
  const newLinks: CardLink[] = [];
  const result: SyncResult = { kept: 0, updated: 0, added: 0, removed: 0, personal: 0, dismissed: 0 };
  const incomingSources = new Set<string>();

  for (const card of incoming) {
    const sourceId = card.source_card_id ?? null;
    if (sourceId) incomingSources.add(sourceId);
    const link = sourceId ? linkBySource.get(sourceId) : undefined;

    if (link && !(link.local_card_id && localById.has(link.local_card_id))) {
      // The learner deleted this card from their copy; leave it deleted.
      result.dismissed += 1;
      continue;
    }

    if (link?.local_card_id) {
      const mine = localById.get(link.local_card_id)!;
      paired.add(mine.id);
      const merged = mergeCard(mine, link.base, card);
      if (merged.changed) updates.push({ id: mine.id, card: merged.fields });
      else result.kept += 1;
      if (merged.personal.length > 0) result.personal += 1;
      newLinks.push(linkTo(card, mine.id, merged.personal));
      continue;
    }

    const matchedId = byContent.get(contentKey(card))?.shift();
    if (matchedId) {
      paired.add(matchedId);
      if (sameCard(localById.get(matchedId)!, card)) result.kept += 1;
      else updates.push({ id: matchedId, card: cardFields(card) });
      if (sourceId) newLinks.push(linkTo(card, matchedId));
      continue;
    }

    const row = cardInsert(importJobId, card);
    inserts.push(row);
    if (sourceId) newLinks.push(linkTo(card, row.id));
  }

  // Linked cards whose published card is gone, and legacy import-job cards with no pair.
  const removeIds: string[] = [];
  const unlinkSources: string[] = [];
  for (const link of links) {
    if (incomingSources.has(link.source_card_id)) continue;
    const mine = link.local_card_id ? localById.get(link.local_card_id) : undefined;
    // The learner deleted this card. Its empty link stays, so an undo that
    // brings the card back to the deck doesn't bring it back to them.
    if (!mine) continue;
    unlinkSources.push(link.source_card_id);
    if (paired.has(mine.id)) continue;
    // A card the learner edited stays as their own card when the deck drops it.
    if (link.base && hasPersonalEdits(mine, link.base)) continue;
    removeIds.push(mine.id);
  }
  if (!hadLinks) {
    for (const card of localById.values()) {
      if (card.job_id === importJobId && !paired.has(card.id) && !linkedLocalIds.has(card.id)) {
        removeIds.push(card.id);
      }
    }
  }

  // Add and change before removing, so a failure part-way never leaves fewer cards than before.
  for (const batch of chunk(inserts, 500)) {
    const { error } = await supabase.from("cards").insert(batch);
    if (error) throw new Error(error.message);
  }
  for (const { id, card } of updates) {
    const { error } = await supabase.from("cards").update(cardFields(card)).eq("id", id);
    if (error) throw new Error(error.message);
  }
  await saveCardLinks(supabase, subscriptionId, newLinks);
  for (const batch of chunk(unlinkSources, 200)) {
    const { error } = await supabase
      .from("deck_subscription_cards")
      .delete()
      .eq("subscription_id", subscriptionId)
      .in("source_card_id", batch);
    if (error && !isMissingSchema(error)) throw new Error(error.message);
  }
  for (const batch of chunk(removeIds, 200)) {
    const { error } = await supabase.from("cards").delete().in("id", batch);
    if (error) throw new Error(error.message);
  }

  result.updated = updates.length;
  result.added = inserts.length;
  result.removed = removeIds.length;
  return result;
}
