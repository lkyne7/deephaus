import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExportCardProgress } from "@deephaus/apkg";

/** PostgREST returns at most this many rows per request. */
const PAGE_SIZE = 1000;
/** Card ids per `.in()` filter, keeping request URLs short. */
const ID_CHUNK = 200;
/** Requests in flight at once while loading a large deck. */
const LOAD_CONCURRENCY = 6;

/** Run `task` over `items` with at most `limit` running at once, keeping results in order. */
async function mapLimited<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export type ExportCardRow = {
  id: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  /** Cloze cards: reveal the asked blanks one at a time (exported to Anki's "One by one" field). */
  one_by_one?: boolean | null;
  tags: string[];
};

/** Card types that export to Anki: image occlusion becomes Anki's Image Occlusion note type. */
const EXPORT_TYPES = ["basic", "cloze", "image-occlusion"];

export interface ExportTarget {
  deckName: string;
  /** Generation jobs whose cards make up the export. */
  jobIds: string[];
}

/**
 * The deck name and generation jobs an export covers, or null when the user
 * does not own the project (or the requested job is not in it).
 */
export async function resolveExportTarget(
  supabase: SupabaseClient,
  userId: string,
  projectId: string,
  generationJobId: string | null,
): Promise<ExportTarget | null> {
  const { data: project } = await supabase
    .from("projects")
    .select("deck_name")
    .eq("id", projectId)
    .eq("user_id", userId)
    .maybeSingle();
  if (!project) return null;
  const deckName = String(project.deck_name ?? "deck");

  if (generationJobId) {
    const { data: job } = await supabase
      .from("generation_jobs")
      .select("id, sources!inner(project_id, projects!inner(user_id))")
      .eq("id", generationJobId)
      .eq("sources.project_id", projectId)
      .eq("sources.projects.user_id", userId)
      .maybeSingle();
    return job ? { deckName, jobIds: [generationJobId] } : null;
  }

  const { data: jobs } = await supabase
    .from("generation_jobs")
    .select("id, sources!inner(project_id, projects!inner(user_id))")
    .eq("sources.project_id", projectId)
    .eq("sources.projects.user_id", userId);
  return { deckName, jobIds: (jobs ?? []).map((job) => job.id as string) };
}

/** Number of exportable cards across these jobs. */
export async function countExportCards(supabase: SupabaseClient, jobIds: string[]): Promise<number> {
  if (jobIds.length === 0) return 0;
  const { count, error } = await supabase
    .from("cards")
    .select("id", { count: "exact", head: true })
    .in("job_id", jobIds)
    .in("type", EXPORT_TYPES);
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** True when any exportable card embeds media: a markdown or `<img>` image, or an `<audio>` clip. */
export async function exportHasMedia(supabase: SupabaseClient, jobIds: string[]): Promise<boolean> {
  if (jobIds.length === 0) return false;
  const fields = ["front", "back", "cloze_text", "extra"];
  // Image-occlusion fronts carry their image as markdown, so the `](` pattern covers them.
  const patterns = fields.flatMap((field) => [`${field}.ilike.%<img%`, `${field}.ilike.%<audio%`, `${field}.like.%](%`]);
  const { data, error } = await supabase
    .from("cards")
    .select("id")
    .in("job_id", jobIds)
    .in("type", EXPORT_TYPES)
    .or(patterns.join(","))
    .limit(1);
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/**
 * Every exportable card for these jobs, in deck order, paging past the row cap.
 *
 * Two steps: the card ids in deck order first, one page at a time (narrow
 * rows, so each page's sort stays cheap), then the cards themselves by id, a
 * few batches at a time over the primary key. Paging the full rows by offset
 * sorted the whole deck's text on every page, and several such pages at once
 * ran past the database's statement timeout on a 28k-card deck.
 */
export async function loadExportCards(supabase: SupabaseClient, jobIds: string[]): Promise<ExportCardRow[]> {
  if (jobIds.length === 0) return [];
  const ids: string[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("cards")
      .select("id")
      .in("job_id", jobIds)
      .in("type", EXPORT_TYPES)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as Array<{ id: string }>;
    for (const row of page) ids.push(row.id);
    if (page.length < PAGE_SIZE) break;
  }

  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) chunks.push(ids.slice(i, i + ID_CHUNK));
  const loaded = await mapLimited(chunks, LOAD_CONCURRENCY, async (chunk) => {
    const { data, error } = await supabase
      .from("cards")
      .select("id, type, front, back, cloze_text, extra, occlusion_data, one_by_one, tags")
      .in("id", chunk)
      .range(0, chunk.length - 1);
    if (error) throw new Error(error.message);
    return (data ?? []) as ExportCardRow[];
  });
  const byId = new Map<string, ExportCardRow>();
  for (const rows of loaded) for (const row of rows) byId.set(row.id, row);
  // A card deleted between the two steps is simply left out.
  return ids.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
}

/** Every row of `table` for these cards, paging past the PostgREST row cap. */
async function loadByCard<T extends { card_id: string }>(
  supabase: SupabaseClient,
  table: "card_reviews" | "review_logs",
  columns: string,
  userId: string,
  cardIds: string[],
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < cardIds.length; i += ID_CHUNK) chunks.push(cardIds.slice(i, i + ID_CHUNK));
  const perChunk = await mapLimited(chunks, LOAD_CONCURRENCY, async (ids) => {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = supabase.from(table).select(columns).eq("user_id", userId).in("card_id", ids);
      if (table === "review_logs") query = query.eq("undone", false);
      const { data, error } = await query.order("id", { ascending: true }).range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(error.message);
      const page = (data ?? []) as unknown as T[];
      rows.push(...page);
      if (page.length < PAGE_SIZE) return rows;
    }
  });
  return perChunk.flat();
}

/** The user's schedule and review history for each card, parallel to `cardIds`. */
export async function loadExportProgress(
  supabase: SupabaseClient,
  userId: string,
  cardIds: string[],
): Promise<Array<ExportCardProgress | undefined>> {
  type ReviewRow = {
    card_id: string; cloze_ord: number; due: string; stability: number; difficulty: number;
    fsrs_version: number | null; scheduled_days: number; reps: number; lapses: number; state: number; suspended: boolean;
  };
  type LogRow = {
    card_id: string; cloze_ord: number | null; rating: number; state: number; scheduled_days: number; review: string;
    response_ms: number | null;
  };

  const [reviews, logs] = await Promise.all([
    loadByCard<ReviewRow>(supabase, "card_reviews",
      "card_id, cloze_ord, due, stability, difficulty, fsrs_version, scheduled_days, reps, lapses, state, suspended", userId, cardIds),
    loadByCard<LogRow>(supabase, "review_logs",
      "id, card_id, cloze_ord, rating, state, scheduled_days, review, response_ms", userId, cardIds),
  ]);

  const byCard = new Map<string, ExportCardProgress>();
  const entry = (cardId: string) => {
    let progress = byCard.get(cardId);
    if (!progress) byCard.set(cardId, (progress = { reviews: [], logs: [] }));
    return progress;
  };
  for (const r of reviews) {
    entry(r.card_id).reviews.push({
      clozeOrd: r.cloze_ord, due: r.due, stability: r.stability, difficulty: r.difficulty,
      fsrsVersion: r.fsrs_version, scheduledDays: r.scheduled_days, reps: r.reps, lapses: r.lapses, state: r.state, suspended: r.suspended,
    });
  }
  for (const l of logs) {
    entry(l.card_id).logs.push({
      clozeOrd: l.cloze_ord ?? 0, rating: l.rating, state: l.state, scheduledDays: l.scheduled_days, review: l.review,
      responseMs: l.response_ms,
    });
  }
  return cardIds.map((id) => byCard.get(id));
}
