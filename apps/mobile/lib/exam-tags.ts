import { buildTagTree, tagAncestorPaths, type TagTreeNode } from "@deephaus/shared";

/** A tag the exam picker offers, with its card count (subtags included). */
export type ExamTagOption = { tag: string; count: number };

/** How many search matches the picker lists at once. */
export const TAG_SEARCH_LIMIT = 200;

export type ExamTagIndex = {
  /** Top-level tags. */
  roots: TagTreeNode[];
  /** Every node by its full path, for stepping into a tag's subtags. */
  byPath: Map<string, TagTreeNode>;
  /** Every path, for search. */
  paths: string[];
};

/**
 * The picker's tree, built once per options load. The server already lists
 * each tag a subtag sits under, with counts that take the subtags in.
 */
export function buildExamTagIndex(tags: ExamTagOption[]): ExamTagIndex {
  const counts = new Map(tags.map((option) => [option.tag, option.count]));
  const roots = buildTagTree(
    tags.map((option) => option.tag),
    counts,
  );
  // Walked in tree order, so search results come out sorted like the tree.
  const byPath = new Map<string, TagTreeNode>();
  const visit = (nodes: TagTreeNode[]) => {
    for (const node of nodes) {
      byPath.set(node.path, node);
      visit(node.children);
    }
  };
  visit(roots);
  return { roots, byPath, paths: [...byPath.keys()] };
}

/** The chosen tag that already covers `path` as one of its subtags, if any. */
export function coveringTag(selected: ReadonlySet<string>, path: string): string | null {
  return tagAncestorPaths(path).slice(0, -1).find((ancestor) => selected.has(ancestor)) ?? null;
}

/**
 * Ticks or unticks a tag. A tag covers its subtags, so ticking it drops any of
 * them already chosen, and a subtag under a chosen tag can't be ticked alone.
 */
export function toggleExamTag(selected: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(selected);
  if (next.has(path)) {
    next.delete(path);
    return next;
  }
  if (coveringTag(selected, path)) return next;
  const prefix = `${path}::`;
  for (const tag of selected) if (tag.startsWith(prefix)) next.delete(tag);
  next.add(path);
  return next;
}

/** Paths whose text holds the query, ignoring case, best matches first. */
export function searchExamTags(paths: string[], query: string, limit = TAG_SEARCH_LIMIT): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const leafHits: string[] = [];
  const pathHits: string[] = [];
  for (const path of paths) {
    const lower = path.toLowerCase();
    if (!lower.includes(needle)) continue;
    const leaf = lower.slice(lower.lastIndexOf("::") + 2);
    (leaf.includes(needle) ? leafHits : pathHits).push(path);
    if (leafHits.length >= limit) break;
  }
  return [...leafHits, ...pathHits].slice(0, limit);
}

/** What the chosen decks and tags mean together, in words. */
export function examCoverageNote(deckCount: number, tagCount: number): string | null {
  if (tagCount === 0) return null;
  const tags = tagCount === 1 ? "this tag or its subtags" : "any of these tags or their subtags";
  return deckCount > 0
    ? `Only cards in the chosen ${deckCount === 1 ? "deck" : "decks"} with ${tags}.`
    : `Cards from every deck with ${tags}.`;
}
