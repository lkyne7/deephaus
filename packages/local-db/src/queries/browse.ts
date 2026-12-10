import type { AbstractPowerSyncDatabase } from "@powersync/common";
import { tagTreeLevel } from "@deephaus/shared";

/** Mirrors the web BrowseCardRow (api-client shape). */
export interface LocalBrowseCardRow {
  id: string;
  deck_id: string;
  deck_name: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  one_by_one?: boolean;
  tags: string[];
  sort_order: number;
  user_edited: boolean;
  suspended: boolean;
  source_ref?: string | null;
  source_quote?: string | null;
  /** Where the card came from and when it was made and last saved. */
  source_id?: string | null;
  job_id?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface LocalBrowseFilters {
  decks: Array<{ id: string; name: string }>;
  tags: string[];
}

export interface LocalBrowseResult {
  cards: LocalBrowseCardRow[];
  total: number;
  limit: number;
  offset: number;
  filters?: LocalBrowseFilters | null;
}

export interface LocalBrowseParams {
  deck_id?: string;
  tag?: string;
  q?: string;
  state?: "active" | "suspended";
  limit?: number;
  offset?: number;
  filters?: boolean;
  /** A CardSort from @deephaus/shared card-sort.ts; anything else is deck order. */
  sort?: string;
  /** Only cards made from this source. */
  source_id?: string;
  /** Only cards written by these generation runs. */
  job_ids?: string[];
  /** These cards too (with `job_ids`, either one; on their own, just these). */
  card_ids?: string[];
}

function parseTags(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.length === 0) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function parseJson(raw: unknown): unknown {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const BROWSE_SELECT = `
  c.id,
  p.id AS deck_id,
  COALESCE(NULLIF(p.deck_name, ''), p.name) AS deck_name,
  c.type,
  c.front,
  c.back,
  c.cloze_text,
  c.extra,
  c.occlusion_data,
  c.one_by_one,
  c.tags,
  c.sort_order,
  c.user_edited,
  c.source_ref,
  c.source_quote,
  c.job_id,
  gj.source_id AS source_id,
  c.created_at,
  c.updated_at,
  COALESCE((
    SELECT MAX(cr.suspended) FROM card_reviews cr WHERE cr.card_id = c.id
  ), 0) AS suspended`;

const BROWSE_FROM = `
  FROM cards c
  JOIN generation_jobs gj ON gj.id = c.job_id
  JOIN sources s ON s.id = gj.source_id
  JOIN projects p ON p.id = s.project_id`;

function buildBrowseWhere(params: LocalBrowseParams): { where: string; args: unknown[] } {
  const clauses: string[] = [];
  const args: unknown[] = [];
  if (params.deck_id) {
    clauses.push("p.id = ?");
    args.push(params.deck_id);
  }
  if (params.source_id) {
    clauses.push("gj.source_id = ?");
    args.push(params.source_id);
  }
  const picked: string[] = [];
  if (params.job_ids && params.job_ids.length > 0) {
    picked.push(`c.job_id IN (${params.job_ids.map(() => "?").join(", ")})`);
    args.push(...params.job_ids);
  }
  if (params.card_ids && params.card_ids.length > 0) {
    picked.push(`c.id IN (${params.card_ids.map(() => "?").join(", ")})`);
    args.push(...params.card_ids);
  }
  if (picked.length > 0) clauses.push(`(${picked.join(" OR ")})`);
  if (params.tag) {
    // The tag or one of its subtags ("Cardiology" takes "Cardiology::Arrhythmia"),
    // as in browse_cards. substr, not LIKE: tags can hold % and _.
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(c.tags)
               WHERE json_each.value = ? OR substr(json_each.value, 1, ?) = ?)`,
    );
    const prefix = `${params.tag}::`;
    args.push(params.tag, prefix.length, prefix);
  }
  if (params.state) {
    clauses.push(
      `${params.state === "active" ? "NOT " : ""}EXISTS (
        SELECT 1 FROM card_reviews cr WHERE cr.card_id = c.id AND cr.suspended = 1
      )`,
    );
  }
  const search = params.q?.trim();
  if (search) {
    clauses.push(
      `(COALESCE(c.front, '') LIKE ? OR COALESCE(c.back, '') LIKE ? OR
        COALESCE(c.cloze_text, '') LIKE ? OR COALESCE(c.extra, '') LIKE ?)`,
    );
    const pattern = `%${search}%`;
    args.push(pattern, pattern, pattern, pattern);
  }
  return { where: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "", args };
}

/**
 * ORDER BY for each card sort, matching the browse_cards RPC (migration
 * 20261117000000_browse_cards_sort): a card with several blanks takes its
 * soonest due date, total lapses and highest difficulty; new rows (state 0)
 * have no due date or difficulty; ties fall back to deck order.
 */
function browseOrderBy(sort: string | undefined): string {
  const reviews = (expr: string, extra = "") =>
    `(SELECT ${expr} FROM card_reviews cr WHERE cr.card_id = c.id${extra})`;
  const question = `TRIM(COALESCE(NULLIF(c.cloze_text, ''), c.front, ''))`;
  const keys: Record<string, string> = {
    newest: "c.created_at DESC NULLS LAST",
    oldest: "c.created_at ASC NULLS LAST",
    // A cloze that opens on a blank sorts by its answer.
    alpha: `LOWER(CASE WHEN ${question} LIKE '{{c%::%'
      THEN SUBSTR(${question}, INSTR(${question}, '::') + 2) ELSE ${question} END) ASC NULLS LAST`,
    due: `${reviews("MIN(cr.due)", " AND cr.state <> 0")} ASC NULLS LAST`,
    lapses: `COALESCE(${reviews("SUM(cr.lapses)")}, 0) DESC`,
    difficulty: `${reviews("MAX(cr.difficulty)", " AND cr.state <> 0")} DESC NULLS LAST`,
  };
  const key = sort ? keys[sort] : undefined;
  return `ORDER BY ${key ? `${key}, ` : ""}deck_name, c.sort_order, c.id`;
}

function rowToBrowseCard(row: Record<string, unknown>): LocalBrowseCardRow {
  return {
    id: String(row.id),
    deck_id: String(row.deck_id),
    deck_name: String(row.deck_name ?? ""),
    type: String(row.type) as LocalBrowseCardRow["type"],
    front: (row.front as string | null) ?? null,
    back: (row.back as string | null) ?? null,
    cloze_text: (row.cloze_text as string | null) ?? null,
    extra: (row.extra as string | null) ?? null,
    occlusion_data: parseJson(row.occlusion_data),
    one_by_one: Number(row.one_by_one ?? 0) !== 0,
    tags: parseTags(row.tags),
    sort_order: Number(row.sort_order ?? 0),
    user_edited: Number(row.user_edited ?? 0) !== 0,
    suspended: Number(row.suspended ?? 0) !== 0,
    source_ref: (row.source_ref as string | null) ?? null,
    source_quote: (row.source_quote as string | null) ?? null,
    source_id: (row.source_id as string | null) ?? null,
    job_id: (row.job_id as string | null) ?? null,
    created_at: (row.created_at as string | null) ?? null,
    updated_at: (row.updated_at as string | null) ?? null,
  };
}

/** Local mirror of GET /api/projects (all rows are the user's own). */
export async function listLocalProjects(db: AbstractPowerSyncDatabase): Promise<
  Array<{
    id: string;
    user_id: string;
    name: string;
    deck_name: string;
    settings: unknown;
    created_at: string;
    updated_at: string;
  }>
> {
  const rows = await db.getAll<Record<string, unknown>>(
    `SELECT id, user_id, name, deck_name, settings, created_at, updated_at
     FROM projects ORDER BY updated_at DESC`,
  );
  return rows.map((row) => ({
    id: String(row.id),
    user_id: String(row.user_id ?? ""),
    name: String(row.name ?? ""),
    deck_name: String(row.deck_name ?? row.name ?? ""),
    settings: parseJson(row.settings) ?? {},
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  }));
}

/**
 * How many tags the filter options list, as the API does: browse_card_tags
 * comes back in at most 1,000 rows. A whole AnKing collection has over 45,000,
 * and the phone's Tag menu makes a native menu item for every one.
 */
export const LOCAL_FILTER_TAG_LIMIT = 1000;

/** Local filter options: decks by recency plus distinct tags (scoped to deck). */
export async function getLocalBrowseFilters(
  db: AbstractPowerSyncDatabase,
  deckId?: string,
): Promise<LocalBrowseFilters> {
  const [projects, tagRows] = await Promise.all([
    db.getAll<{ id: string; name: string; deck_name: string | null }>(
      `SELECT id, name, deck_name FROM projects ORDER BY updated_at DESC`,
    ),
    db.getAll<{ tag: string }>(
      `SELECT DISTINCT json_each.value AS tag
       FROM cards c
       JOIN generation_jobs gj ON gj.id = c.job_id
       JOIN sources s ON s.id = gj.source_id
       JOIN projects p ON p.id = s.project_id, json_each(c.tags)
       ${deckId ? "WHERE p.id = ?" : ""}
       ORDER BY tag
       LIMIT ${LOCAL_FILTER_TAG_LIMIT}`,
      deckId ? [deckId] : [],
    ),
  ]);
  return {
    decks: projects.map((p) => ({ id: p.id, name: p.deck_name || p.name })),
    tags: tagRows.map((r) => r.tag).filter((t) => typeof t === "string" && t.length > 0),
  };
}

export interface LocalTagOption {
  tag: string;
  cards: number;
  /** Set for a tree level: the tag's last part and whether it has subtags. */
  name?: string;
  has_children?: boolean;
}

/**
 * Local mirror of GET /api/browse/tags: with `tree`, one level of the tag tree
 * under `parent` (browse_tag_children); otherwise the tags containing `q`, an
 * exact match first, then tags starting with it, then the most used
 * (browse_tag_options). `total` counts every match before `limit`.
 */
export async function getLocalTagOptions(
  db: AbstractPowerSyncDatabase,
  params: { deck_id?: string; q?: string; tree?: boolean; parent?: string; limit?: number } = {},
): Promise<{ tags: LocalTagOption[]; total: number }> {
  const rows = await db.getAll<{ tags: string | null }>(
    `SELECT c.tags ${BROWSE_FROM}
     WHERE c.tags IS NOT NULL AND c.tags <> '[]'${params.deck_id ? " AND p.id = ?" : ""}`,
    params.deck_id ? [params.deck_id] : [],
  );
  const cardTags = rows.map((row) => parseTags(row.tags).filter((tag) => tag !== ""));
  if (params.tree) {
    const level = tagTreeLevel(cardTags, params.parent?.trim() ? params.parent : null);
    const limit = Math.max(1, Math.min(1000, params.limit ?? 500));
    return { tags: level.slice(0, limit), total: level.length };
  }
  const counts = new Map<string, number>();
  for (const tags of cardTags) {
    for (const tag of new Set(tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const q = params.q?.trim().toLowerCase() ?? "";
  const matches = [...counts]
    .filter(([tag]) => !q || tag.toLowerCase().includes(q))
    .map(([tag, cards]) => ({ tag, cards, lower: tag.toLowerCase() }))
    .sort(
      (a, b) =>
        Number(b.lower === q) - Number(a.lower === q) ||
        Number(q !== "" && b.lower.startsWith(q)) - Number(q !== "" && a.lower.startsWith(q)) ||
        b.cards - a.cards ||
        (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0),
    );
  const limit = Math.max(1, Math.min(500, params.limit ?? 200));
  return {
    tags: matches.slice(0, limit).map(({ tag, cards }) => ({ tag, cards })),
    total: matches.length,
  };
}

/** Local mirror of the browse_cards RPC (deck/tag/state/search filters, sort, paging). */
export async function browseLocalCards(
  db: AbstractPowerSyncDatabase,
  params: LocalBrowseParams = {},
): Promise<LocalBrowseResult> {
  const limit = Math.max(1, Math.min(200, params.limit ?? 50));
  const offset = Math.max(0, params.offset ?? 0);
  const { where, args } = buildBrowseWhere(params);

  const [rows, countRow, filters] = await Promise.all([
    db.getAll<Record<string, unknown>>(
      `SELECT ${BROWSE_SELECT} ${BROWSE_FROM} ${where}
       ${browseOrderBy(params.sort)}
       LIMIT ? OFFSET ?`,
      [...args, limit, offset],
    ),
    db.get<{ count: number }>(
      `SELECT COUNT(*) AS count ${BROWSE_FROM} ${where}`,
      args,
    ),
    params.filters ? getLocalBrowseFilters(db, params.deck_id) : Promise.resolve(null),
  ]);

  return {
    cards: rows.map(rowToBrowseCard),
    total: Number(countRow?.count ?? 0),
    limit,
    offset,
    filters,
  };
}

/** What "Select all" acts on; mirrors the web BrowseSelectAll. */
export interface LocalBrowseSelectAll {
  /** The matching cards' ids, in deck order, at most `limit`. */
  ids: string[];
  /** How many of those are suspended. */
  suspended: number;
  /** How many cards match in all. */
  total: number;
  /** Their most used tags, at most `tagLimit`. */
  tags: string[];
  truncated: boolean;
}

/**
 * Local mirror of the browse_card_targets RPC: every card the filters match
 * (not one page of them), for "Select all" on the Cards and Create pages. Counting tags
 * and suspended cards happens here rather than in SQL, so the per-card
 * suspended check runs once per card.
 */
export async function browseLocalCardTargets(
  db: AbstractPowerSyncDatabase,
  params: Pick<
    LocalBrowseParams,
    "deck_id" | "tag" | "q" | "state" | "source_id" | "job_ids" | "card_ids"
  > = {},
  { limit = 50_000, tagLimit = 300 }: { limit?: number; tagLimit?: number } = {},
): Promise<LocalBrowseSelectAll> {
  const { where, args } = buildBrowseWhere(params);
  const [rows, countRow] = await Promise.all([
    db.getAll<{ id: string; tags: unknown; suspended: number }>(
      `SELECT
         c.id,
         c.tags,
         EXISTS (
           SELECT 1 FROM card_reviews cr WHERE cr.card_id = c.id AND cr.suspended = 1
         ) AS suspended,
         COALESCE(NULLIF(p.deck_name, ''), p.name) AS deck_name
       ${BROWSE_FROM} ${where}
       ORDER BY deck_name, c.sort_order, c.id
       LIMIT ?`,
      [...args, Math.max(0, limit)],
    ),
    db.get<{ count: number }>(`SELECT COUNT(*) AS count ${BROWSE_FROM} ${where}`, args),
  ]);

  let suspended = 0;
  const tagCounts = new Map<string, number>();
  for (const row of rows) {
    if (Number(row.suspended) !== 0) suspended += 1;
    for (const tag of parseTags(row.tags)) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
  }
  const tags = [...tagCounts]
    .sort(([a, aCount], [b, bCount]) => bCount - aCount || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, Math.max(0, tagLimit))
    .map(([tag]) => tag);
  const ids = rows.map((row) => String(row.id));
  const total = Number(countRow?.count ?? ids.length);
  return { ids, suspended, total, tags, truncated: total > ids.length };
}

/** Single card with deck context, matching GET /api/cards/[id]. */
export async function getLocalBrowseCard(
  db: AbstractPowerSyncDatabase,
  cardId: string,
): Promise<LocalBrowseCardRow | null> {
  const row = await db.getOptional<Record<string, unknown>>(
    `SELECT ${BROWSE_SELECT} ${BROWSE_FROM} WHERE c.id = ?`,
    [cardId],
  );
  return row ? rowToBrowseCard(row) : null;
}
