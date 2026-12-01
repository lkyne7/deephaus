import type { SupabaseClient } from "@supabase/supabase-js";
import { cardFields, sameCard } from "./card-fields";
import { chunk, fetchAllRows, isMissingSchema } from "./db";
import type { SharedMediaCopier } from "./shared-media";
import {
  PUBLICATION_CARD_COLUMNS,
  type DeckPublication,
  type PublicationCardContent,
} from "./types";

export type ProjectCard = PublicationCardContent & {
  source_card_id: string;
  /** For a card added back to a deck it was in before: the revision it returns at. */
  revision?: number;
};

/** A published card as stored: its row id, stable source id and revision. */
export type PublishedCard = PublicationCardContent & {
  id: string;
  source_card_id: string | null;
  revision: number;
};

/** Fields that arrive with the Community listing migration. */
const LISTING_COLUMNS = ["subject", "content_updated_at"] as const;
/** Fields that arrive with the shared-deck migration. */
const REVISION_COLUMNS = ["revision", "updated_at"] as const;

export type PublishOptions = {
  /** Listing title. A first publish defaults to the deck's name; a republish keeps the listing's. */
  title?: string;
  /** `undefined` keeps the current description; null or "" clears it. */
  description?: string | null;
  /** `undefined` keeps the current subject; null clears it. */
  subject?: string | null;
  /** What changed, in the publisher's words. Shown in the deck's history. */
  summary?: string | null;
  /** Copies card images into the deck's own folder. Left out in tests. */
  media?: SharedMediaCopier;
};

/** What a publish changed in the deck's cards. */
export type PublishChanges = { added: number; edited: number; removed: number };

export type PublishResult = DeckPublication & { changes: PublishChanges };

async function loadProjectCards(
  supabase: SupabaseClient,
  projectId: string,
): Promise<ProjectCard[]> {
  const rows = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from("cards")
      .select(
        `id, ${PUBLICATION_CARD_COLUMNS}, generation_jobs!inner(source_id, sources!inner(project_id))`,
      )
      .eq("generation_jobs.sources.project_id", projectId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  );

  return rows.map((c) => ({
    source_card_id: c.id as string,
    ...cardFields({
      type: c.type as ProjectCard["type"],
      front: c.front as string | null,
      back: c.back as string | null,
      cloze_text: c.cloze_text as string | null,
      extra: c.extra as string | null,
      occlusion_data: c.occlusion_data ?? null,
      tags: (c.tags as string[] | null) ?? [],
      sort_order: c.sort_order as number,
    }),
  }));
}

export async function loadPublishedCards(supabase: SupabaseClient, publicationId: string): Promise<PublishedCard[]> {
  const rows = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from("publication_cards")
      .select("*")
      .eq("publication_id", publicationId)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return rows.map((row) => ({
    id: row.id as string,
    source_card_id: (row.source_card_id as string | null) ?? null,
    revision: typeof row.revision === "number" ? row.revision : 1,
    ...cardFields(row as unknown as PublicationCardContent),
  }));
}

export type CardDiff = {
  added: ProjectCard[];
  edited: Array<{ before: PublishedCard; after: ProjectCard }>;
  removed: PublishedCard[];
};

/** Compare the author's deck with what is published, card by card, by the author's card id. */
export function diffCards(project: ProjectCard[], published: PublishedCard[]): CardDiff {
  const bySource = new Map(
    published.filter((card) => card.source_card_id).map((card) => [card.source_card_id!, card]),
  );
  const diff: CardDiff = { added: [], edited: [], removed: [] };
  const kept = new Set<string>();
  for (const card of project) {
    const before = bySource.get(card.source_card_id);
    if (!before) {
      diff.added.push(card);
      continue;
    }
    kept.add(before.id);
    if (!sameCard(before, card)) diff.edited.push({ before, after: card });
  }
  diff.removed = published.filter((card) => !kept.has(card.id));
  return diff;
}

/**
 * A card that was in the deck before (removed, then restored by an undo or put
 * back by its author) keeps its id, so it carries on from its last revision.
 * Starting again at 1 would reuse the numbers its earlier history is kept under.
 */
export async function continueRevisions(
  supabase: SupabaseClient,
  publicationId: string,
  added: ProjectCard[],
): Promise<void> {
  const last = new Map<string, number>();
  try {
    for (const batch of chunk(added.map((card) => card.source_card_id), 100)) {
      const rows = await fetchAllRows<{ source_card_id: string; revision: number }>((from, to) =>
        supabase
          .from("publication_card_revisions")
          .select("source_card_id, revision")
          .eq("publication_id", publicationId)
          .in("source_card_id", batch)
          .order("source_card_id", { ascending: true })
          .order("revision", { ascending: true })
          .range(from, to),
      );
      for (const row of rows) last.set(row.source_card_id, Math.max(last.get(row.source_card_id) ?? 0, row.revision));
    }
  } catch {
    // No history table yet, or it can't be read: cards start at 1, as before.
    return;
  }
  for (const card of added) {
    const revision = last.get(card.source_card_id);
    if (revision) card.revision = revision + 1;
  }
}

/** Drop columns the database doesn't have yet from rows about to be written. */
function withoutColumns<T extends Record<string, unknown>>(rows: T[], columns: readonly string[]): T[] {
  return rows.map((row) => {
    const copy = { ...row };
    for (const column of columns) delete copy[column];
    return copy;
  });
}

/** Write the diff to the published cards: update in place, insert new, delete removed. */
export async function applyCardDiff(supabase: SupabaseClient, publicationId: string, diff: CardDiff): Promise<void> {
  const now = new Date().toISOString();
  let revisions = true;

  const run = async (
    write: (strip: boolean) => PromiseLike<{ error: { message: string; code?: string } | null }>,
  ) => {
    let { error } = await write(!revisions);
    if (error && revisions && isMissingSchema(error)) {
      revisions = false;
      ({ error } = await write(true));
    }
    if (error && isMissingSchema(error) && /source_card_id/.test(error.message)) {
      throw new Error("Publishing needs the Community listing migration");
    }
    if (error) throw new Error(error.message);
  };

  const inserts = diff.added.map((card) => ({
    publication_id: publicationId,
    ...cardFields(card),
    // Lets a learner's copy be updated card by card instead of replaced.
    source_card_id: card.source_card_id,
    revision: card.revision ?? 1,
    updated_at: now,
  }));
  for (const batch of chunk(inserts, 500)) {
    await run((strip) =>
      supabase.from("publication_cards").insert(strip ? withoutColumns(batch, REVISION_COLUMNS) : batch),
    );
  }

  for (const { before, after } of diff.edited) {
    const values: Record<string, unknown> = { ...cardFields(after), revision: before.revision + 1, updated_at: now };
    await run((strip) =>
      supabase
        .from("publication_cards")
        .update(strip ? withoutColumns([values], REVISION_COLUMNS)[0] : values)
        .eq("id", before.id),
    );
  }

  for (const batch of chunk(diff.removed.map((card) => card.id), 200)) {
    const { error } = await supabase.from("publication_cards").delete().in("id", batch);
    if (error) throw new Error(error.message);
  }
}

/**
 * Log a publish: one change row and a revision per card it touched. History is
 * best kept, not required: a failure here never undoes a publish that already
 * reached the cards.
 */
export async function recordChange(
  supabase: SupabaseClient,
  publicationId: string,
  version: number,
  authorId: string,
  summary: string | null,
  diff: CardDiff,
  extra: { kind?: "publish" | "revert"; suggestionId?: string | null } = {},
): Promise<string | null> {
  const row: Record<string, unknown> = {
    publication_id: publicationId,
    version,
    author_id: authorId,
    kind: extra.kind ?? "publish",
    summary,
    added: diff.added.length,
    edited: diff.edited.length,
    removed: diff.removed.length,
  };
  if (extra.suggestionId) row.suggestion_id = extra.suggestionId;
  const { data: change, error } = await supabase.from("deck_changes").insert(row).select("id").single();
  if (error || !change) {
    if (!error || !isMissingSchema(error)) console.warn("[community] could not log a publish", error?.message);
    return null;
  }

  const revisions = [
    ...diff.added.map((card) => ({
      source_card_id: card.source_card_id,
      revision: card.revision ?? 1,
      op: "add",
      content: cardFields(card),
    })),
    ...diff.edited.map(({ before, after }) => ({
      source_card_id: after.source_card_id,
      revision: before.revision + 1,
      op: "edit",
      content: cardFields(after),
    })),
    ...diff.removed
      .filter((card) => card.source_card_id)
      .map((card) => ({
        source_card_id: card.source_card_id!,
        revision: card.revision + 1,
        op: "remove",
        content: cardFields(card),
      })),
  ].map((row) => ({ ...row, publication_id: publicationId, change_id: (change as { id: string }).id }));

  for (const batch of chunk(revisions, 500)) {
    // Never write over a revision that is already kept: it belongs to an earlier change.
    const { error: revisionError } = await supabase.from("publication_card_revisions").upsert(batch, {
      onConflict: "publication_id,source_card_id,revision",
      ignoreDuplicates: true,
    });
    if (revisionError) {
      console.warn("[community] could not save card history", revisionError.message);
      break;
    }
  }
  return (change as { id: string }).id;
}

type PublicationWrite = (values: Record<string, unknown>) => PromiseLike<{
  data: unknown;
  error: { message: string; code?: string } | null;
}>;

/** Write a publication row, retrying without the listing columns if they aren't there yet. Null when no row matched. */
async function tryWritePublication(run: PublicationWrite, values: Record<string, unknown>): Promise<DeckPublication | null> {
  let { data, error } = await run(values);
  if (error && isMissingSchema(error)) {
    const core = { ...values };
    for (const column of LISTING_COLUMNS) delete core[column];
    ({ data, error } = await run(core));
  }
  if (error) throw new Error(error.message);
  return (data as DeckPublication | null) ?? null;
}

/** Write a publication row, retrying without the listing columns if they aren't there yet. */
export async function writePublication(run: PublicationWrite, values: Record<string, unknown>): Promise<DeckPublication> {
  const data = await tryWritePublication(run, values);
  if (!data) throw new Error("Publish failed");
  return data;
}

/**
 * Bump a deck's version after its cards are written, from the version the
 * change read. The write only lands if the version is still that one; if
 * another change bumped it meanwhile, this one takes the next number, so each
 * change gets its own version, followers see both, and each logs its own
 * history row. With the write lock held this never retries; it is the safety
 * net for a deck whose lock lapsed or a database without the lock migration.
 */
export async function bumpPublicationVersion(
  supabase: SupabaseClient,
  publicationId: string,
  readVersion: number,
  values: Record<string, unknown>,
): Promise<DeckPublication> {
  let version = readVersion;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const updated = await tryWritePublication(
      (row) =>
        supabase
          .from("deck_publications")
          .update(row)
          .eq("id", publicationId)
          .eq("version", version)
          .select("*")
          .maybeSingle(),
      { ...values, version: version + 1 },
    );
    if (updated) return updated;

    const { data: current, error } = await supabase
      .from("deck_publications")
      .select("version")
      .eq("id", publicationId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!current) throw new Error("Deck not found");
    console.warn("[community] another change bumped the deck's version meanwhile", {
      publicationId,
      read: version,
      now: current.version,
    });
    version = current.version as number;
  }
  throw new Error("This deck is changing too fast to save. Try again in a moment.");
}

/** A claim lapses after this long, longer than a request may run, so a writer that died frees the deck. */
const WRITE_LOCK_TTL_SECONDS = 360;

export const DECK_BUSY_MESSAGE = "Someone else is changing this deck right now. Try again in a minute.";

export type DeckWriteLockOptions = {
  /** How long to wait for another change to finish before giving up. */
  waitMs?: number;
  /** How often to try again while waiting. */
  pollMs?: number;
};

/**
 * Run one change to a shared deck with the deck to itself: claim it, run,
 * release. A second change waits for the first to finish, then reads the deck
 * fresh, so neither writes over the other's cards or takes its version. If the
 * lock migration isn't applied yet, the change runs unlocked and the version
 * compare-and-set in `bumpPublicationVersion` keeps the versions apart.
 */
export async function withDeckWriteLock<T>(
  supabase: SupabaseClient,
  publicationId: string,
  run: () => Promise<T>,
  opts: DeckWriteLockOptions = {},
): Promise<T> {
  const token = crypto.randomUUID();
  const deadline = Date.now() + (opts.waitMs ?? 20_000);
  let locked = false;
  for (;;) {
    const { data, error } = await supabase.rpc("claim_deck_write", {
      p_publication_id: publicationId,
      p_token: token,
      p_ttl_seconds: WRITE_LOCK_TTL_SECONDS,
    });
    if (error) {
      if (isMissingSchema(error)) break;
      throw new Error(error.message);
    }
    // Null: no such deck, or not one this caller may change. The change's own reads say which.
    if (data !== false) {
      locked = data === true;
      break;
    }
    if (Date.now() >= deadline) throw new Error(DECK_BUSY_MESSAGE);
    await new Promise((resolve) => setTimeout(resolve, opts.pollMs ?? 250));
  }

  try {
    return await run();
  } finally {
    if (locked) {
      try {
        const { error } = await supabase.rpc("release_deck_write", { p_publication_id: publicationId, p_token: token });
        if (error) console.warn("[community] could not release a deck's write lock", error.message);
      } catch (error) {
        // The claim lapses on its own.
        console.warn("[community] could not release a deck's write lock", error);
      }
    }
  }
}

function listingValues(opts: PublishOptions): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (opts.title?.trim()) values.title = opts.title.trim();
  if (opts.description !== undefined) values.description = opts.description?.trim() || null;
  if (opts.subject !== undefined) values.subject = opts.subject || null;
  return values;
}

/**
 * Publish a deck, or publish its changes. The published cards are edited in
 * place, so each keeps its identity, and only the cards that changed get a
 * new revision. The version goes up only when a card changed, and only after
 * every card is written, so a learner's update never reads a half-written deck.
 *
 * A republish holds the deck's write lock from reading the author's cards to
 * logging the change, so it can't interleave with an accepted suggestion or
 * a revert, which also change the author's cards.
 */
export async function publishProject(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  opts: PublishOptions = {},
  lock: DeckWriteLockOptions = {},
): Promise<PublishResult> {
  const { data: project, error: projectError } = await supabase
    .from("projects")
    .select("id, deck_name, name, user_id")
    .eq("id", projectId)
    .single();

  if (projectError || !project) throw new Error("Deck not found");
  if (project.user_id !== userId) throw new Error("Not authorized");

  // A copy of someone else's deck is theirs to publish, not this user's.
  const { data: addedFrom } = await supabase
    .from("deck_subscriptions")
    .select("id")
    .eq("local_project_id", projectId)
    .limit(1);
  if ((addedFrom ?? []).length > 0) {
    throw new Error("Decks added from Community can't be published");
  }

  const { data: listed } = await supabase
    .from("deck_publications")
    .select("id")
    .eq("source_project_id", projectId)
    .maybeSingle();
  if (!listed) return publishCards(supabase, userId, project, opts);
  return withDeckWriteLock(supabase, listed.id as string, () => publishCards(supabase, userId, project, opts), lock);
}

/** The body of a publish: read the author's cards and the listing, write what changed, log it. */
async function publishCards(
  supabase: SupabaseClient,
  userId: string,
  project: { id: string; deck_name: string | null; name: string },
  opts: PublishOptions,
): Promise<PublishResult> {
  const projectId = project.id;
  let cards = await loadProjectCards(supabase, projectId);
  if (cards.length === 0) throw new Error("Publish a deck with at least one card");

  // Read inside the lock: a change that finished while this one waited has moved the version on.
  const { data: existing } = await supabase
    .from("deck_publications")
    .select("*")
    .eq("source_project_id", projectId)
    .maybeSingle();

  const now = new Date().toISOString();
  const summary = opts.summary?.trim() || null;

  let publication: DeckPublication;
  if (existing) {
    publication = existing as DeckPublication;
  } else {
    // A first publish creates the listing first: its id names the deck's image folder.
    publication = await writePublication(
      (row) => supabase.from("deck_publications").insert(row).select("*").single(),
      {
        publisher_id: userId,
        source_project_id: projectId,
        title: opts.title?.trim() || project.deck_name || project.name,
        description: opts.description?.trim() || null,
        subject: opts.subject || null,
        card_count: cards.length,
        content_updated_at: now,
      },
    );
  }

  if (opts.media) cards = await opts.media.share(userId, publication.id, cards);

  const published = existing ? await loadPublishedCards(supabase, publication.id) : [];
  const diff = diffCards(cards, published);
  const changes: PublishChanges = {
    added: diff.added.length,
    edited: diff.edited.length,
    removed: diff.removed.length,
  };
  const changed = changes.added + changes.edited + changes.removed > 0;

  if (existing && !changed) {
    // Nothing new in the cards: only the listing's own words can change.
    const values = listingValues(opts);
    if (Object.keys(values).length === 0) return { ...publication, changes };
    const updated = await writePublication(
      (row) => supabase.from("deck_publications").update(row).eq("id", publication.id).select("*").single(),
      { ...values, updated_at: now },
    );
    return { ...updated, changes };
  }

  if (existing) await continueRevisions(supabase, publication.id, diff.added);
  await applyCardDiff(supabase, publication.id, diff);

  if (existing) {
    publication = await bumpPublicationVersion(supabase, publication.id, existing.version as number, {
      ...listingValues(opts),
      card_count: cards.length,
      updated_at: now,
      content_updated_at: now,
    });
  }

  await recordChange(supabase, publication.id, publication.version, userId, summary, diff);
  return { ...publication, changes };
}

/** Edit the listing's own words without bumping the version or re-syncing cards. */
export async function updatePublicationListing(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  changes: { title?: string; description?: string | null; subject?: string | null },
): Promise<DeckPublication> {
  const { data: existing, error: existingError } = await supabase
    .from("deck_publications")
    .select("*")
    .eq("source_project_id", projectId)
    .eq("publisher_id", userId)
    .maybeSingle();

  if (existingError) throw new Error(existingError.message);
  if (!existing) throw new Error("Deck is not published");

  return writePublication(
    (row) => supabase.from("deck_publications").update(row).eq("id", existing.id).select("*").single(),
    { ...listingValues(changes), updated_at: new Date().toISOString() },
  );
}

export async function unpublishProject(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
): Promise<void> {
  const { data: publication } = await supabase
    .from("deck_publications")
    .select("id, publisher_id")
    .eq("source_project_id", projectId)
    .maybeSingle();

  if (!publication) return;
  if (publication.publisher_id !== userId) throw new Error("Not authorized");

  const { error } = await supabase.from("deck_publications").delete().eq("id", publication.id);
  if (error) throw new Error(error.message);
}
