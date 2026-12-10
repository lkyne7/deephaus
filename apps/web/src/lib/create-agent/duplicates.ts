/**
 * Finding cards that ask the same thing, in one deck or across a person's
 * decks. Pure and model-free: questions are reduced to their content words and
 * compared by overlap, with an index over each card's rarest words so a deck
 * of thousands doesn't compare every pair.
 */

export type DuplicateCandidate = {
  /** Any id the caller can map back. */
  ref: string;
  /** The question: a basic card's front, or a cloze card's sentence with its answers filled in. */
  question: string;
  /** The answer: a basic card's back, or a cloze card's hidden words. */
  answer: string;
};

export type DuplicatePair = {
  a: string;
  b: string;
  /** 1 for the same words; lower for a near match. */
  similarity: number;
  /** The questions match but the answers don't: one of them may be wrong. */
  answersDiffer: boolean;
};

const STOP_WORDS = new Set(
  "a an and are as at be by can do does for from has have how if in into is it its of on or that the their this to was were what when where which who why will with".split(
    " ",
  ),
);

/**
 * Lowercase content words, in order, without punctuation or filler. A single
 * digit or capital letter is kept: "vitamin A" and "vitamin K", or "2 ATP"
 * and "4 ATP", differ by exactly that.
 */
export function contentWords(text: string): string[] {
  return text
    .replace(/<[a-z/!][^>]*>/gi, " ")
    .replace(/\{\{c\d+::([\s\S]+?)(?:::[\s\S]+?)?\}\}/g, "$1")
    .split(/[^\p{L}\p{N}]+/u)
    .flatMap((word) => {
      const lower = word.toLowerCase();
      if (word.length === 0) return [];
      if (word.length === 1) return /\p{N}/u.test(word) || word !== lower ? [lower] : [];
      return STOP_WORDS.has(lower) ? [] : [lower];
    });
}

function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared++;
  return shared / (a.size + b.size - shared);
}

/** Questions at or above this overlap are the same question in other words. */
export const NEAR_DUPLICATE_THRESHOLD = 0.8;
/** Answers below this overlap count as different answers. */
const SAME_ANSWER_THRESHOLD = 0.5;
/** Each card is compared with cards sharing one of its rarest words. */
const INDEX_WORDS = 3;
/** A word in more cards than this says too little to index on. */
const MAX_POSTING = 400;

type Prepared = { ref: string; words: Set<string>; answer: Set<string>; key: string };

function prepare(card: DuplicateCandidate): Prepared {
  const words = contentWords(card.question);
  return { ref: card.ref, words: new Set(words), answer: new Set(contentWords(card.answer)), key: words.join(" ") };
}

function answersDiffer(a: Prepared, b: Prepared): boolean {
  if (a.answer.size === 0 || b.answer.size === 0) return false;
  // "ATP" against "adenosine triphosphate (ATP)" is the same answer, said longer.
  const [small, large] = a.answer.size <= b.answer.size ? [a.answer, b.answer] : [b.answer, a.answer];
  let contained = 0;
  for (const word of small) if (large.has(word)) contained++;
  if (contained === small.size) return false;
  return jaccard(a.answer, b.answer) < SAME_ANSWER_THRESHOLD;
}

/**
 * Pairs of cards asking the same question. With `others`, pairs run from
 * `cards` to `others` only (the same deck's pairs are found by a call without
 * it). Best matches first, at most `limit`.
 */
export function findDuplicatePairs(
  cards: DuplicateCandidate[],
  options: { others?: DuplicateCandidate[]; threshold?: number; limit?: number } = {},
): DuplicatePair[] {
  const threshold = options.threshold ?? NEAR_DUPLICATE_THRESHOLD;
  const limit = options.limit ?? 200;
  const own = cards.map(prepare).filter((card) => card.words.size >= 2);
  const pool = options.others ? options.others.map(prepare).filter((card) => card.words.size >= 2) : own;

  // How many pool cards use each word, to pick every card's rarest ones.
  const frequency = new Map<string, number>();
  for (const card of pool) for (const word of card.words) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const rarest = (card: Prepared) =>
    [...card.words]
      .filter((word) => (frequency.get(word) ?? 0) <= MAX_POSTING)
      .sort((a, b) => (frequency.get(a) ?? 0) - (frequency.get(b) ?? 0))
      .slice(0, INDEX_WORDS);

  const index = new Map<string, number[]>();
  pool.forEach((card, at) => {
    for (const word of rarest(card)) {
      const list = index.get(word);
      if (list) list.push(at);
      else index.set(word, [at]);
    }
  });

  const pairs: DuplicatePair[] = [];
  const seen = new Set<string>();
  own.forEach((card, at) => {
    const candidates = new Set<number>();
    // The card's own rarest words by the pool's counts; words the pool never uses find nothing.
    for (const word of rarest(card)) for (const other of index.get(word) ?? []) candidates.add(other);
    for (const other of candidates) {
      const match = pool[other]!;
      if (!options.others) {
        // Within one deck each pair is seen from both sides; keep one.
        if (other <= at) continue;
      }
      if (match.ref === card.ref) continue;
      const similarity = card.key === match.key ? 1 : jaccard(card.words, match.words);
      if (similarity < threshold) continue;
      const id = `${card.ref}\n${match.ref}`;
      if (seen.has(id)) continue;
      seen.add(id);
      pairs.push({ a: card.ref, b: match.ref, similarity, answersDiffer: answersDiffer(card, match) });
    }
  });
  pairs.sort((x, y) => y.similarity - x.similarity);
  return pairs.slice(0, limit);
}

/** Pairs within one deck folded into groups: cards that all match each other, directly or through another. */
export function duplicateGroups(pairs: DuplicatePair[]): string[][] {
  const parent = new Map<string, string>();
  const find = (ref: string): string => {
    const up = parent.get(ref) ?? ref;
    if (up === ref) return ref;
    const root = find(up);
    parent.set(ref, root);
    return root;
  };
  for (const pair of pairs) {
    parent.set(find(pair.a), find(pair.b));
  }
  const groups = new Map<string, string[]>();
  for (const pair of pairs) {
    for (const ref of [pair.a, pair.b]) {
      const root = find(ref);
      const group = groups.get(root) ?? [];
      if (!group.includes(ref)) group.push(ref);
      groups.set(root, group);
    }
  }
  return [...groups.values()];
}
