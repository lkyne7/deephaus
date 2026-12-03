import {
  DEFAULT_CARD_SORT,
  occlusionCardPreviewText,
  stripCardMedia,
  type CardSort,
} from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";

export type BrowseCardRow = {
  id: string;
  deck_id: string;
  deck_name: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[];
  sort_order: number;
  user_edited: boolean;
  suspended: boolean;
  occlusion_data?: unknown;
  /** Cloze cards: reveal the asked blanks one at a time in study. */
  one_by_one?: boolean;
  source_ref?: string | null;
  source_quote?: string | null;
  /** Where the card came from; filled in when asked for with `origin`. */
  source_id?: string | null;
  /** The generation run that wrote the card; filled in with `origin`. */
  job_id?: string | null;
  created_at?: string | null;
  /** When the card was last saved; filled in when asked for with `updatedAt`. */
  updated_at?: string | null;
};

export type BrowseFilters = {
  decks: Array<{ id: string; name: string }>;
  tags: string[];
};

export type BrowseCardState = "active" | "suspended";

export type BrowseResult = {
  cards: BrowseCardRow[];
  total: number;
  limit: number;
  offset: number;
};

/** Most tags one Tag-filter search returns. */
export const TAG_SEARCH_LIMIT = 200;

export type BrowseTagOption = {
  tag: string;
  /** Cards with this tag (a tree level: or one of its subtags). */
  cards: number;
  /** Set for a tree level: the tag's last part and whether it has subtags. */
  name?: string;
  has_children?: boolean;
};

/** Most tags one level of the Tag filter's tree returns. */
export const TAG_LEVEL_LIMIT = 500;

/**
 * One level of the user's tag tree: the tags directly under `parent` (the top
 * level when null), each with how many cards carry it or a subtag. `total`
 * counts the whole level, so the menu can say there are more.
 */
export async function loadBrowseTagLevel(
  supabase: SupabaseClient,
  userId: string,
  opts: { deckId?: string | null; parent?: string | null; limit?: number },
): Promise<{ tags: BrowseTagOption[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? TAG_LEVEL_LIMIT, 1), TAG_LEVEL_LIMIT);
  const { data, error } = await supabase.rpc("browse_tag_children", {
    p_user_id: userId,
    p_deck_id: opts.deckId ?? null,
    p_parent: opts.parent || null,
    p_limit: limit,
  });
  if (error) {
    // A database from before 20261220120000_tag_hierarchy: no tree, so the top
    // level is the flat list, as before.
    if (error.code === "PGRST202" && !opts.parent) {
      const flat = await searchBrowseTags(supabase, userId, { deckId: opts.deckId, limit: TAG_SEARCH_LIMIT });
      return {
        tags: flat.tags.map((option) => ({ ...option, name: option.tag, has_children: false })),
        total: flat.total,
      };
    }
    throw new Error(error.message);
  }
  const rows = (data ?? []) as Array<{
    tag: string;
    name: string;
    cards: number;
    has_children: boolean;
    total_count: number;
  }>;
  return {
    tags: rows.map((row) => ({
      tag: row.tag,
      name: row.name,
      cards: Number(row.cards),
      has_children: Boolean(row.has_children),
    })),
    total: rows.length > 0 ? Number(rows[0].total_count) : 0,
  };
}

/**
 * The user's tags containing `query` (any case), with how many cards carry
 * each: an exact match first, then tags starting with `query`, then the most
 * used. `total` counts every match, so the menu can say there are more.
 */
export async function searchBrowseTags(
  supabase: SupabaseClient,
  userId: string,
  opts: { deckId?: string | null; query?: string | null; limit?: number },
): Promise<{ tags: BrowseTagOption[]; total: number }> {
  const limit = Math.min(Math.max(opts.limit ?? TAG_SEARCH_LIMIT, 1), TAG_SEARCH_LIMIT);
  const { data, error } = await supabase.rpc("browse_tag_options", {
    p_user_id: userId,
    p_deck_id: opts.deckId ?? null,
    p_query: opts.query?.trim() || null,
    p_limit: limit,
  });
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{ tag: string; cards: number; total_count: number }>;
  return {
    tags: rows.map((row) => ({ tag: row.tag, cards: Number(row.cards) })),
    total: rows.length > 0 ? Number(rows[0].total_count) : 0,
  };
}

export async function loadBrowseFilters(
  supabase: SupabaseClient,
  userId: string,
  deckId?: string | null,
): Promise<BrowseFilters> {
  const [{ data: projects }, { data: tagRows, error: tagError }] = await Promise.all([
    supabase
      .from("projects")
      .select("id, name, deck_name")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false }),
    supabase.rpc("browse_card_tags", {
      p_user_id: userId,
      p_deck_id: deckId ?? null,
    }),
  ]);

  if (tagError) {
    console.error("[browse] browse_card_tags failed:", tagError.message);
  }

  return {
    decks: (projects ?? []).map((p) => ({
      id: p.id,
      name: p.deck_name || p.name,
    })),
    tags: ((tagRows ?? []) as { tag: string }[]).map((r) => r.tag),
  };
}

type BrowseQuery = {
  deckId?: string | null;
  tag?: string | null;
  search?: string | null;
  sort?: CardSort | null;
  /** Only cards generated from this source. */
  sourceId?: string | null;
  /** Only cards written by these generation runs. */
  jobIds?: string[] | null;
  /** These cards too (with `jobIds`, either one; on their own, just these). */
  cardIds?: string[] | null;
};

const SCOPED_CARD_COLUMNS =
  "id, job_id, type, front, back, cloze_text, extra, tags, sort_order, user_edited, source_ref, source_quote, occlusion_data, one_by_one, created_at, updated_at";

/** Characters that would break a PostgREST `or=(…)` filter or an ilike pattern. */
export function filterSafeSearch(search: string | null | undefined): string | null {
  const term = (search ?? "").replace(/[,()%*\\]/g, " ").trim();
  return term ? term : null;
}

/**
 * Generation runs in scope (by source and/or run id, within the deck), keyed to
 * their source. Only runs from the user's own decks count: a personal access
 * token gets a service-role client, so RLS does not scope these tables.
 */
async function scopedJobs(
  supabase: SupabaseClient,
  userId: string,
  query: BrowseQuery,
): Promise<Map<string, string>> {
  let jobsQuery = supabase.from("generation_jobs").select("id, source_id");
  if (query.sourceId) jobsQuery = jobsQuery.eq("source_id", query.sourceId);
  if (query.jobIds && query.jobIds.length > 0) jobsQuery = jobsQuery.in("id", query.jobIds);
  const { data: jobs, error } = await jobsQuery;
  if (error) throw new Error(error.message);
  const rows = (jobs ?? []) as Array<{ id: string; source_id: string }>;
  if (rows.length === 0) return new Map();
  let sourcesQuery = supabase
    .from("sources")
    .select("id, project_id")
    .in("id", [...new Set(rows.map((job) => job.source_id))]);
  if (query.deckId) sourcesQuery = sourcesQuery.eq("project_id", query.deckId);
  const { data: sourceRows, error: sourcesError } = await sourcesQuery;
  if (sourcesError) throw new Error(sourcesError.message);
  const sources = (sourceRows ?? []) as Array<{ id: string; project_id: string }>;
  if (sources.length === 0) return new Map();
  const { data: ownedRows, error: ownedError } = await supabase
    .from("projects")
    .select("id")
    .eq("user_id", userId)
    .in("id", [...new Set(sources.map((source) => source.project_id))]);
  if (ownedError) throw new Error(ownedError.message);
  const owned = new Set(((ownedRows ?? []) as Array<{ id: string }>).map((p) => p.id));
  const inScope = new Set(sources.filter((s) => owned.has(s.project_id)).map((s) => s.id));
  return new Map(rows.filter((job) => inScope.has(job.source_id)).map((job) => [job.id, job.source_id]));
}

/**
 * Cards from one source or a set of generation runs, in any of browse_cards'
 * orders and with its tag and state filters. browse_cards can't filter by
 * source or run, so this path queries the tables directly (scoped to the
 * user's decks in scopedJobs) and always fills in each card's origin. Deck
 * order and age sorts page in the database; the rest sort in memory.
 */
/**
 * A source's or batch's cards as a query builder (the cards in scope that
 * match the search), with each run's source; null when nothing is in scope.
 */
async function scopedCards(
  supabase: SupabaseClient,
  userId: string,
  query: BrowseQuery,
): Promise<{ inScope: (columns: string, count?: "exact") => any; jobs: Map<string, string> } | null> {
  // Single cards are checked like runs: through the run each was saved under.
  const asked = query.cardIds ?? [];
  let cardJobs = new Map<string, string>();
  if (asked.length > 0) {
    const { data: cardRows, error: cardError } = await supabase.from("cards").select("id, job_id").in("id", asked);
    if (cardError) throw new Error(cardError.message);
    cardJobs = new Map(
      ((cardRows ?? []) as Array<{ id: string; job_id: string | null }>)
        .filter((row) => Boolean(row.job_id))
        .map((row) => [row.id, row.job_id as string]),
    );
  }
  const runIds = query.jobIds ?? [];
  const jobs = await scopedJobs(supabase, userId, {
    ...query,
    jobIds: asked.length > 0 ? [...new Set([...runIds, ...cardJobs.values()])] : runIds,
  });
  if (jobs.size === 0) return null;

  const ownedCards = [...cardJobs].filter(([, jobId]) => jobs.has(jobId)).map(([id]) => id);
  const ownedRuns = runIds.filter((id) => jobs.has(id));
  if (asked.length > 0 && ownedCards.length === 0 && ownedRuns.length === 0) return null;
  const term = filterSafeSearch(query.search);
  /** The cards in scope, matching the search. */
  const inScope = (columns: string, count?: "exact") => {
    let cardsQuery = supabase.from("cards").select(columns, count ? { count } : undefined);
    if (asked.length > 0) {
      cardsQuery =
        ownedRuns.length === 0
          ? cardsQuery.in("id", ownedCards)
          : ownedCards.length === 0
            ? cardsQuery.in("job_id", ownedRuns)
            : cardsQuery.or(`job_id.in.(${ownedRuns.join(",")}),id.in.(${ownedCards.join(",")})`);
    } else {
      cardsQuery = cardsQuery.in("job_id", [...jobs.keys()]);
    }
    if (term) {
      cardsQuery = cardsQuery.or(
        ["front", "back", "cloze_text", "extra"].map((col) => `${col}.ilike.%${term}%`).join(","),
      );
    }
    return cardsQuery;
  };
  return { inScope, jobs };
}

async function fetchScopedPage(
  supabase: SupabaseClient,
  userId: string,
  query: BrowseQuery,
  limit: number,
  offset: number,
  state: BrowseCardState | null = null,
): Promise<{ cards: BrowseCardRow[]; total: number }> {
  const scope = await scopedCards(supabase, userId, query);
  if (!scope) return { cards: [], total: 0 };
  const { inScope, jobs } = scope;

  let rows: Array<Omit<BrowseCardRow, "deck_id" | "deck_name" | "suspended">>;
  let total: number;
  const suspended = new Set<string>();
  if (needsReviewOrder(query, state)) {
    const page = await sortScopedInMemory(supabase, userId, query, state, inScope, limit, offset);
    rows = page.rows;
    total = page.total;
    for (const id of page.suspended) suspended.add(id);
  } else {
    let cardsQuery = inScope(SCOPED_CARD_COLUMNS, "exact");
    // Ties (cards saved together) fall back to deck order, as in browse_cards.
    if (query.sort === "newest") cardsQuery = cardsQuery.order("created_at", { ascending: false });
    else if (query.sort === "oldest") cardsQuery = cardsQuery.order("created_at", { ascending: true });
    const { data, count, error } = await cardsQuery
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + Math.max(limit, 1) - 1);
    if (error) throw new Error(error.message);
    rows = (data ?? []) as unknown as typeof rows;
    total = count ?? rows.length;
    const reviews = await reviewTotals(
      supabase,
      userId,
      rows.map((row) => row.id),
    );
    for (const [id, review] of reviews) if (review.suspended) suspended.add(id);
  }

  return {
    cards: rows.map((row) => ({
      ...row,
      deck_id: query.deckId ?? "",
      deck_name: "",
      suspended: suspended.has(row.id),
      source_id: row.job_id ? (jobs.get(row.job_id) ?? null) : null,
    })),
    total,
  };
}

/** Most cards one source or batch is sorted over in memory. */
const MAX_SCOPED_SORT = 10_000;
/** Rows PostgREST returns per request (the project's max_rows). */
const ROWS_PER_REQUEST = 1000;

/** Every row in scope, in deck order, a request's worth at a time, up to `cap`. */
async function readAllRows<T>(
  inScope: (columns: string) => any,
  columns: string,
  cap: number,
): Promise<T[]> {
  const rows: T[] = [];
  while (rows.length < cap) {
    const from = rows.length;
    const to = Math.min(cap, from + ROWS_PER_REQUEST) - 1;
    const { data, error } = await inScope(columns)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < to - from + 1) break;
  }
  return rows;
}
/** Ids per `in` filter, so the request URL stays short. */
const ID_CHUNK = 200;

type ReviewTotals = { suspended: boolean; due: string | null; lapses: number; difficulty: number | null };

/**
 * Each card's review totals, as browse_cards works them out: suspended if any
 * review row is, the earliest due and highest difficulty among started rows,
 * and lapses summed.
 */
async function reviewTotals(
  supabase: SupabaseClient,
  userId: string,
  ids: string[],
): Promise<Map<string, ReviewTotals>> {
  const totals = new Map<string, ReviewTotals>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await supabase
      .from("card_reviews")
      .select("card_id, suspended, due, lapses, difficulty, state")
      .eq("user_id", userId)
      .in("card_id", ids.slice(i, i + ID_CHUNK));
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Array<{
      card_id: string;
      suspended: boolean | null;
      due: string | null;
      lapses: number | null;
      difficulty: number | null;
      state: number | null;
    }>) {
      const total = totals.get(row.card_id) ?? { suspended: false, due: null, lapses: 0, difficulty: null };
      total.suspended ||= Boolean(row.suspended);
      total.lapses += row.lapses ?? 0;
      if (row.state !== 0) {
        if (row.due && (!total.due || row.due < total.due)) total.due = row.due;
        if (row.difficulty !== null && (total.difficulty === null || row.difficulty > total.difficulty)) {
          total.difficulty = row.difficulty;
        }
      }
      totals.set(row.card_id, total);
    }
  }
  return totals;
}

/** Whether a scoped list needs sorting or filtering the database query can't do. */
function needsReviewOrder(query: BrowseQuery, state: BrowseCardState | null): boolean {
  const sort = query.sort ?? DEFAULT_CARD_SORT;
  return Boolean(state) || Boolean(query.tag) || !(sort === "deck" || sort === "newest" || sort === "oldest");
}

/** A card's question for A-Z: its text without a leading cloze marker, lowercased. */
export function alphaSortText(card: { front?: string | null; cloze_text?: string | null }): string {
  const text = (card.cloze_text || card.front || "").trim();
  const start = text.startsWith("{{c") ? text.indexOf("::") : -1;
  return (start >= 0 ? text.slice(start + 2) : text).toLowerCase();
}

type SortRow = { id: string; tags: string[] | null; sort_order: number; created_at: string | null; front: string | null; cloze_text: string | null };

/**
 * Orders cards the way browse_cards does for each sort; ties keep deck order.
 * Exported for tests.
 */
export function compareForSort(
  sort: CardSort,
  a: SortRow,
  b: SortRow,
  reviews: ReadonlyMap<string, ReviewTotals>,
): number {
  const ra = reviews.get(a.id);
  const rb = reviews.get(b.id);
  /** Missing values go last whichever way the sort runs. */
  const nullsLast = <T>(x: T | null | undefined, y: T | null | undefined, cmp: (x: T, y: T) => number) =>
    x == null ? (y == null ? 0 : 1) : y == null ? -1 : cmp(x, y);
  let order = 0;
  if (sort === "newest") order = nullsLast(a.created_at, b.created_at, (x, y) => y.localeCompare(x));
  else if (sort === "oldest") order = nullsLast(a.created_at, b.created_at, (x, y) => x.localeCompare(y));
  else if (sort === "alpha") order = alphaSortText(a).localeCompare(alphaSortText(b));
  else if (sort === "due") order = nullsLast(ra?.due, rb?.due, (x, y) => x.localeCompare(y));
  else if (sort === "lapses") order = (rb?.lapses ?? 0) - (ra?.lapses ?? 0);
  else if (sort === "difficulty") order = nullsLast(ra?.difficulty, rb?.difficulty, (x, y) => y - x);
  return order || a.sort_order - b.sort_order || a.id.localeCompare(b.id);
}

/** A tag filter takes the tag and its subtags (`Tag::Sub`), as browse_cards does. */
function hasTag(tags: string[] | null, tag: string): boolean {
  return (tags ?? []).some((t) => t === tag || t.startsWith(`${tag}::`));
}

/**
 * One page of a scoped list sorted or filtered by review totals, tag or state:
 * the narrow rows in scope are read, filtered and sorted here, and only the
 * page's cards are read in full.
 */
async function sortScopedInMemory(
  supabase: SupabaseClient,
  userId: string,
  query: BrowseQuery,
  state: BrowseCardState | null,
  /** The scoped query builder (its full type is the client's generated one). */
  inScope: (columns: string) => any,
  limit: number,
  offset: number,
): Promise<{ rows: Array<Omit<BrowseCardRow, "deck_id" | "deck_name" | "suspended">>; total: number; suspended: string[] }> {
  let narrow = await readAllRows<SortRow>(inScope, "id, tags, sort_order, created_at, front, cloze_text", MAX_SCOPED_SORT);
  if (query.tag) narrow = narrow.filter((row) => hasTag(row.tags, query.tag!));
  const sort = query.sort ?? DEFAULT_CARD_SORT;
  // Review rows: for a state filter, the review sorts, and the page's suspended marks.
  const needsReviews = Boolean(state) || sort === "due" || sort === "lapses" || sort === "difficulty";
  const reviews = await reviewTotals(
    supabase,
    userId,
    needsReviews ? narrow.map((row) => row.id) : [],
  );
  if (state) narrow = narrow.filter((row) => (reviews.get(row.id)?.suspended ?? false) === (state === "suspended"));
  narrow.sort((a, b) => compareForSort(sort, a, b, reviews));

  const pageIds = narrow.slice(offset, offset + Math.max(limit, 1)).map((row) => row.id);
  if (pageIds.length === 0) return { rows: [], total: narrow.length, suspended: [] };
  const { data: full, error: fullError } = await supabase.from("cards").select(SCOPED_CARD_COLUMNS).in("id", pageIds);
  if (fullError) throw new Error(fullError.message);
  const byId = new Map(
    ((full ?? []) as Array<Omit<BrowseCardRow, "deck_id" | "deck_name" | "suspended">>).map((row) => [row.id, row]),
  );
  const pageReviews = needsReviews ? reviews : await reviewTotals(supabase, userId, pageIds);
  return {
    rows: pageIds.map((id) => byId.get(id)).filter((row): row is NonNullable<typeof row> => Boolean(row)),
    total: narrow.length,
    suspended: pageIds.filter((id) => pageReviews.get(id)?.suspended),
  };
}

/** Fill in each card's last-saved time (browse_cards doesn't return it). */
async function addUpdatedAt(supabase: SupabaseClient, cards: BrowseCardRow[]): Promise<void> {
  if (cards.length === 0) return;
  const { data, error } = await supabase
    .from("cards")
    .select("id, updated_at")
    .in(
      "id",
      cards.map((card) => card.id),
    );
  if (error) throw new Error(error.message);
  const byId = new Map(((data ?? []) as Array<{ id: string; updated_at: string | null }>).map((row) => [row.id, row.updated_at]));
  for (const card of cards) card.updated_at = byId.get(card.id) ?? null;
}

/** Fill in each card's generation run, source and creation time. */
async function addCardOrigins(supabase: SupabaseClient, cards: BrowseCardRow[]): Promise<void> {
  if (cards.length === 0) return;
  const { data: origins, error } = await supabase
    .from("cards")
    .select("id, job_id, created_at")
    .in(
      "id",
      cards.map((card) => card.id),
    );
  if (error) throw new Error(error.message);
  const originRows = (origins ?? []) as Array<{ id: string; job_id: string | null; created_at: string | null }>;
  const jobIds = [...new Set(originRows.map((row) => row.job_id).filter((id): id is string => Boolean(id)))];
  const sourceByJob = new Map<string, string>();
  if (jobIds.length > 0) {
    const { data: jobs, error: jobsError } = await supabase
      .from("generation_jobs")
      .select("id, source_id")
      .in("id", jobIds);
    if (jobsError) throw new Error(jobsError.message);
    for (const job of (jobs ?? []) as Array<{ id: string; source_id: string }>) {
      sourceByJob.set(job.id, job.source_id);
    }
  }
  const byId = new Map(originRows.map((row) => [row.id, row]));
  for (const card of cards) {
    const origin = byId.get(card.id);
    card.job_id = origin?.job_id ?? null;
    card.created_at = origin?.created_at ?? null;
    card.source_id = origin?.job_id ? (sourceByJob.get(origin.job_id) ?? null) : null;
  }
}

async function fetchBrowsePage(
  supabase: SupabaseClient,
  userId: string,
  query: BrowseQuery,
  limit: number,
  offset: number,
  state: BrowseCardState | null = null,
): Promise<{ cards: BrowseCardRow[]; total: number }> {
  const { data, error } = await supabase.rpc("browse_cards", {
    p_user_id: userId,
    p_deck_id: query.deckId ?? null,
    p_tag: query.tag ?? null,
    p_search: query.search?.trim() || null,
    p_limit: limit,
    p_offset: offset,
    p_sort: query.sort ?? DEFAULT_CARD_SORT,
    // Only sent when filtering, so this also works against a database from
    // before p_state existed (20261212120000_browse_cards_large_collections).
    ...(state ? { p_state: state } : {}),
  });

  if (error) throw new Error(error.message);

  const rows = (data ?? []) as Array<BrowseCardRow & { total_count: number }>;
  return {
    cards: rows.map(({ total_count: _total, ...card }) => card),
    total: rows.length > 0 ? Number(rows[0].total_count) : 0,
  };
}

export async function loadBrowseCards(
  supabase: SupabaseClient,
  userId: string,
  opts: BrowseQuery & {
    state?: BrowseCardState | null;
    limit?: number;
    offset?: number;
    /** Also return each card's source, generation run and creation time. */
    origin?: boolean;
    /** Also return each card's last-saved time (an editor checks device drafts against it). */
    updatedAt?: boolean;
  },
): Promise<BrowseResult> {
  const limit = opts.limit ?? 50;
  const offset = opts.offset ?? 0;
  const scoped =
    Boolean(opts.sourceId) || Boolean(opts.jobIds && opts.jobIds.length > 0) || Boolean(opts.cardIds && opts.cardIds.length > 0);

  const { cards, total } = scoped
    ? await fetchScopedPage(supabase, userId, opts, limit, offset, opts.state ?? null)
    : await fetchBrowsePage(supabase, userId, opts, limit, offset, opts.state ?? null);
  if (opts.origin && !scoped) await addCardOrigins(supabase, cards);
  if (opts.updatedAt && !scoped) await addUpdatedAt(supabase, cards);

  // The browse_cards RPC predates occlusion_data in its return type. Until the
  // migration adding it lands, hydrate regions for occlusion cards directly so
  // editors don't open generated cards with an empty region list.
  const missing = cards.filter(
    (c) => c.type === "image-occlusion" && c.occlusion_data === undefined,
  );
  if (missing.length > 0) {
    const { data: occRows } = await supabase
      .from("cards")
      .select("id, occlusion_data")
      .in("id", missing.map((c) => c.id));
    const byId = new Map((occRows ?? []).map((r) => [r.id, r.occlusion_data]));
    for (const card of cards) {
      if (byId.has(card.id)) card.occlusion_data = byId.get(card.id) ?? null;
    }
  }

  // browse_cards doesn't return one_by_one either: read it for the cloze cards.
  const clozeIds = cards
    .filter((c) => c.type === "cloze" && c.one_by_one === undefined)
    .map((c) => c.id);
  if (clozeIds.length > 0) {
    const { data: flagRows, error: flagError } = await supabase
      .from("cards")
      .select("id, one_by_one")
      .in("id", clozeIds);
    // Before the column exists every card reads as off.
    const byId = new Map(
      flagError ? [] : (flagRows ?? []).map((r) => [r.id as string, r.one_by_one === true]),
    );
    for (const card of cards) {
      if (card.type === "cloze" && card.one_by_one === undefined) {
        card.one_by_one = byId.get(card.id) ?? false;
      }
    }
  }

  return { cards, total, limit, offset };
}

/** Most cards one "Select all" can cover. */
export const MAX_SELECT_ALL = 50_000;
/** Most of the selection's tags sent for the remove-tag menu, most used first. */
export const MAX_SELECTION_TAGS = 300;

/** What "Select all" needs to act on every card the Cards page's filters match. */
export type BrowseSelectAll = {
  /** The matching cards' ids, in deck order, at most MAX_SELECT_ALL. */
  ids: string[];
  /** How many of those are suspended (Suspend or Unsuspend). */
  suspended: number;
  /** How many cards match in all. */
  total: number;
  /** Their most used tags, at most MAX_SELECTION_TAGS. */
  tags: string[];
  truncated: boolean;
};

/** Every card the Cards page's filters match (not just the loaded page), for "Select all". */
export async function loadBrowseSelectAll(
  supabase: SupabaseClient,
  userId: string,
  opts: BrowseQuery & { state?: BrowseCardState | null },
): Promise<BrowseSelectAll> {
  if (opts.sourceId || (opts.jobIds?.length ?? 0) > 0 || (opts.cardIds?.length ?? 0) > 0) {
    return loadScopedSelectAll(supabase, userId, opts);
  }
  const { data, error } = await supabase
    .rpc("browse_card_targets", {
      p_user_id: userId,
      p_deck_id: opts.deckId ?? null,
      p_tag: opts.tag ?? null,
      p_search: opts.search?.trim() || null,
      p_state: opts.state ?? null,
      p_limit: MAX_SELECT_ALL,
      p_tag_limit: MAX_SELECTION_TAGS,
    })
    .single();
  if (error) throw new Error(error.message);
  const row = data as { ids: string[] | null; suspended: number; total: number; tags: string[] | null };
  const ids = row.ids ?? [];
  return {
    ids,
    suspended: Number(row.suspended ?? 0),
    total: Number(row.total ?? ids.length),
    tags: row.tags ?? [],
    truncated: Number(row.total ?? 0) > ids.length,
  };
}

/**
 * "Select all" over one source or batch (the Create page's list): every
 * matching card's id in deck order, filtered by tag and state as the list is.
 */
async function loadScopedSelectAll(
  supabase: SupabaseClient,
  userId: string,
  opts: BrowseQuery & { state?: BrowseCardState | null },
): Promise<BrowseSelectAll> {
  const scope = await scopedCards(supabase, userId, opts);
  if (!scope) return { ids: [], suspended: 0, total: 0, tags: [], truncated: false };
  let rows = await readAllRows<{ id: string; tags: string[] | null }>(scope.inScope, "id, tags", MAX_SELECT_ALL + 1);
  if (opts.tag) rows = rows.filter((row) => hasTag(row.tags, opts.tag!));
  const truncated = rows.length > MAX_SELECT_ALL;
  rows = rows.slice(0, MAX_SELECT_ALL);
  const state = opts.state ?? null;
  // Review rows only matter to a state filter (the Create page reads nothing else from them).
  const reviews = state
    ? await reviewTotals(
        supabase,
        userId,
        rows.map((row) => row.id),
      )
    : new Map<string, ReviewTotals>();
  if (state) rows = rows.filter((row) => (reviews.get(row.id)?.suspended ?? false) === (state === "suspended"));
  const tagCounts = new Map<string, number>();
  for (const row of rows) for (const tag of row.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  return {
    ids: rows.map((row) => row.id),
    suspended: rows.filter((row) => reviews.get(row.id)?.suspended).length,
    total: rows.length,
    tags: [...tagCounts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, MAX_SELECTION_TAGS)
      .map(([tag]) => tag),
    truncated,
  };
}

export function cardPreviewText(card: Pick<BrowseCardRow, "type" | "front" | "cloze_text" | "back">) {
  if (card.type === "image-occlusion") {
    return occlusionCardPreviewText(card.front, card.back);
  }
  const raw =
    card.type === "cloze" && card.cloze_text ? card.cloze_text : (card.front ?? "");
  return stripCardMedia(raw);
}

/** Back side text: basic uses `back`, cloze uses `extra` (Anki back field). */
export function cardAnswerText(card: Pick<BrowseCardRow, "type" | "back" | "extra">) {
  const raw =
    card.type === "basic" ? (card.back ?? card.extra ?? "") : (card.extra ?? "");
  return stripCardMedia(raw);
}
