/**
 * Location/source-reference style labels that describe *where* a card came from
 * rather than *what* it is about (e.g. "Page 12", "Slide 3", "Figure 2").
 * Auto-tags should be topical (e.g. "Cardiology"), so these are filtered out.
 */
const SOURCE_LOCATION_TAG_PATTERNS: RegExp[] = [
  // "Page 1", "Page12", "pg. 3", "p 5", "slide 2", "figure 4", "section 8",
  // "chapter 5", "unit 3", "lecture 7", "lesson 2", "module 1", "part 4", "table 2".
  /^(pages?|pgs?|p|slides?|figs?|figures?|sections?|secs?|chapters?|chaps?|ch|units?|lectures?|lessons?|modules?|parts?|tables?|appendix|exhibits?)\s*\.?\s*[-#]?\s*\d+[a-z]?$/i,
  // Bare numbers ("1", "42").
  /^\d+$/,
  // Timestamps ("00:12", "1:02:33").
  /^\d{1,2}:\d{2}(:\d{2})?$/,
];

/** True when a tag looks like a source/location reference rather than a topic. */
export function isSourceLocationTag(tag: string): boolean {
  const trimmed = tag.trim();
  if (!trimmed) return false;
  return SOURCE_LOCATION_TAG_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Flatten hierarchical tags (e.g. `Topic::Subtopic`) into simple tags without
 * `::`, and drop source/location references so auto-tags stay topical.
 */
export function normalizeGeneratedTags(tags: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of tags ?? []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const parts = trimmed
      .split("::")
      .map((part) => part.trim())
      .filter(Boolean);

    for (const part of parts) {
      if (isSourceLocationTag(part)) continue;
      const key = part.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(part);
    }
  }

  return out;
}

/**
 * Keeps one spelling per tag: "Ion channels" becomes "Ion Channels" when that
 * is how the deck writes it. Sections of a run are written side by side, so
 * the model can't keep to one by itself. `existing` is every use of a tag in
 * the deck; the most used spelling wins, and new tags keep their first one.
 */
export function createTagSpeller(existing: Iterable<string>): (tags: readonly string[]) => string[] {
  const uses = new Map<string, number>();
  for (const tag of existing) uses.set(tag, (uses.get(tag) ?? 0) + 1);
  const spelling = new Map<string, string>();
  for (const [tag, count] of uses) {
    const known = spelling.get(tag.toLowerCase());
    if (known === undefined || count > uses.get(known)!) spelling.set(tag.toLowerCase(), tag);
  }
  return (tags) => {
    const out = new Set<string>();
    for (const tag of tags) {
      const key = tag.toLowerCase();
      if (!spelling.has(key)) spelling.set(key, tag);
      out.add(spelling.get(key)!);
    }
    return [...out];
  };
}

/**
 * Anki-style subtags: `Cardiology::Arrhythmia` is the tag `Arrhythmia` under
 * `Cardiology`. Tags are stored as full paths; these helpers read the
 * hierarchy out of them. Matching is by exact path prefix, as on the server
 * (browse_cards, exam_units) and in the local replica.
 */
export const TAG_PATH_SEPARATOR = "::";

/** True when `tag` is `filter` itself or one of its subtags. */
export function tagMatchesFilter(tag: string, filter: string): boolean {
  return tag === filter || tag.startsWith(filter + TAG_PATH_SEPARATOR);
}

/** True when any of `tags` is one of `filters` or a subtag of one. */
export function tagsMatchAnyFilter(tags: readonly string[], filters: readonly string[]): boolean {
  return tags.some((tag) => filters.some((filter) => tagMatchesFilter(tag, filter)));
}

/** The last part of a tag path: `Arrhythmia` for `Cardiology::Arrhythmia`. */
export function tagLeafName(tag: string): string {
  const at = tag.lastIndexOf(TAG_PATH_SEPARATOR);
  return at === -1 ? tag : tag.slice(at + TAG_PATH_SEPARATOR.length);
}

/** The tag a subtag sits under, or null for a top-level tag. */
export function tagParentPath(tag: string): string | null {
  const at = tag.lastIndexOf(TAG_PATH_SEPARATOR);
  return at <= 0 ? null : tag.slice(0, at);
}

/**
 * Every path a tag sits under, then the tag itself: `A::B::C` gives
 * `A`, `A::B`, `A::B::C`. Empty parts (`A::::B`, a trailing `::`) make no path.
 */
export function tagAncestorPaths(tag: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = tag.indexOf(TAG_PATH_SEPARATOR, from);
    const end = at === -1 ? tag.length : at;
    if (end > from) out.push(tag.slice(0, end));
    if (at === -1) return out;
    from = at + TAG_PATH_SEPARATOR.length;
  }
}

/**
 * For each tag path (and every path above it), how many cards carry it or one
 * of its subtags. A card counts once per path however many subtags it has.
 */
export function countCardsByTagPath(cards: ReadonlyArray<{ tags: readonly string[] }>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const card of cards) {
    const paths = new Set<string>();
    for (const tag of card.tags) for (const path of tagAncestorPaths(tag)) paths.add(path);
    for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return counts;
}

export type TagTreeNode = {
  /** The full path, which is what a filter or an exam stores. */
  path: string;
  /** The last part of the path, for display. */
  name: string;
  /** Cards with this tag or a subtag, when known. */
  count?: number;
  children: TagTreeNode[];
};

/**
 * Tag paths as a tree, each level sorted by name (any case). Paths above a tag
 * that aren't tags themselves still get a node, so `A::B` alone gives `A` with
 * `B` under it. `counts` fills each node's count.
 */
export function buildTagTree(
  tags: Iterable<string>,
  counts?: ReadonlyMap<string, number>,
): TagTreeNode[] {
  const roots: TagTreeNode[] = [];
  const byPath = new Map<string, TagTreeNode>();
  for (const tag of tags) {
    let siblings = roots;
    for (const path of tagAncestorPaths(tag)) {
      let node = byPath.get(path);
      if (!node) {
        node = { path, name: tagLeafName(path), children: [] };
        const count = counts?.get(path);
        if (count !== undefined) node.count = count;
        byPath.set(path, node);
        siblings.push(node);
      }
      siblings = node.children;
    }
  }
  const sort = (nodes: TagTreeNode[]) => {
    nodes.sort((a, b) => compareTagNames(a.name, b.name));
    for (const node of nodes) sort(node.children);
  };
  sort(roots);
  return roots;
}

/** True when any tag has a subtag, so a tree view says more than a flat list. */
export function hasTagHierarchy(tags: Iterable<string>): boolean {
  for (const tag of tags) if (tagParentPath(tag) !== null) return true;
  return false;
}

function compareTagNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
}

export type TagLevelEntry = {
  /** Full path of the tag. */
  tag: string;
  /** Its last part. */
  name: string;
  /** Cards with this tag or a subtag. */
  cards: number;
  has_children: boolean;
};

/**
 * One level of the tag tree from each card's tags: the tags directly under
 * `parent` (the top level when null), sorted by name. The same as the
 * browse_tag_children database function, for the local replica.
 */
export function tagTreeLevel(
  cardTags: Iterable<readonly string[]>,
  parent: string | null,
): TagLevelEntry[] {
  const prefix = parent ? parent + TAG_PATH_SEPARATOR : "";
  const byName = new Map<string, { cards: number; has_children: boolean }>();
  for (const tags of cardTags) {
    const seen = new Set<string>();
    for (const tag of tags) {
      if (prefix && !tag.startsWith(prefix)) continue;
      const rest = tag.slice(prefix.length);
      const at = rest.indexOf(TAG_PATH_SEPARATOR);
      const name = at === -1 ? rest : rest.slice(0, at);
      if (!name) continue;
      let entry = byName.get(name);
      if (!entry) {
        entry = { cards: 0, has_children: false };
        byName.set(name, entry);
      }
      if (at !== -1) entry.has_children = true;
      if (!seen.has(name)) {
        seen.add(name);
        entry.cards += 1;
      }
    }
  }
  return [...byName]
    .sort(([a], [b]) => compareTagNames(a, b))
    .map(([name, entry]) => ({ tag: prefix + name, name, ...entry }));
}
