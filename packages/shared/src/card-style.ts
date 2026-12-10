import { stripCardMedia } from "./card-content.js";
import { stripMarkdownLinks } from "./safe-link.js";

/**
 * Adaptive generation: what card generation learns about how a person likes
 * their flashcards.
 *
 * Two things are learned, and both end up as short plain-text guidance in the
 * generation prompt:
 *
 * - The learner's own preferences, from what they do to AI-written cards: how
 *   they change them (fewer cloze deletions, shorter answers, notes added to
 *   Extra), which ones they delete, and what they ask for when they generate.
 *   A small model turns that evidence into a few preference statements; the
 *   code here prepares the evidence and measures the obvious tendencies.
 * - The deck's style, from the cards the person shaped in it (written by
 *   hand, imported, or edited): how many deletions a cloze has, how long
 *   questions and answers run, plus a few example cards.
 *
 * Everything in this file is pure, so the web app, the workers and the tests
 * share one implementation.
 */

/** The card fields style is read from, in database naming. */
export interface StyleCard {
  type: string;
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
}

/** One thing the learner did to an AI-written card. */
export interface StyleSignal {
  kind: "edited" | "deleted";
  /** The deck the card belongs to. */
  projectId: string | null;
  /** The card as the model wrote it. */
  before: StyleCard;
  /** The card as the learner left it; absent for a deleted card. */
  after?: StyleCard | null;
  /** When the learner last touched it (ISO). */
  at: string;
}

/** A card shown to the model as a style reference. */
export interface StyleExample {
  type: "basic" | "cloze";
  front?: string;
  back?: string;
  cloze_text?: string;
  extra?: string;
}

/**
 * What a generation run is told about style. Every field is finished prompt
 * text, so the same object works on the server and in the desktop app's
 * local engines.
 */
export interface GenerationStyle {
  /** How the learner likes cards in general, most important first. */
  learner?: string[];
  /** The style of the deck the new cards are going into. */
  deck?: {
    name?: string;
    /** Preferences learned from the learner's edits in this deck. */
    learned?: string[];
    /** What the deck's own cards look like. */
    notes?: string[];
    examples?: StyleExample[];
  };
}

/** Most preference statements kept per scope (the learner, or one deck). */
export const MAX_STYLE_GUIDANCE = 6;
/** Longest a single preference statement may be. */
export const MAX_STYLE_GUIDANCE_CHARS = 200;
/** Example cards shown from the deck. */
export const MAX_STYLE_EXAMPLES = 4;
/** A deck needs this many cards the person shaped before it has a style. */
export const MIN_DECK_STYLE_CARDS = 4;
/** Fewest signals worth drawing a preference from. */
export const MIN_STYLE_SIGNALS = 3;
/**
 * More deletions than this in one burst is a clear-out (a whole run or
 * selection removed), which says nothing about how single cards should read.
 */
export const BULK_DELETE_THRESHOLD = 8;
/**
 * Deletions this close together belong to one burst. The web deletes a
 * selection in one statement (one timestamp); the phone uploads them one row
 * at a time, a few milliseconds apart.
 */
const BULK_DELETE_GAP_MS = 2000;

export function hasGenerationStyle(style: GenerationStyle | null | undefined): style is GenerationStyle {
  if (!style) return false;
  return Boolean(
    style.learner?.length ||
      style.deck?.learned?.length ||
      style.deck?.notes?.length ||
      style.deck?.examples?.length,
  );
}

// --- Reading a card -------------------------------------------------------

const CLOZE_RE = /\{\{c(\d+)::((?:(?!\}\})[\s\S])*?)\}\}/g;

export interface ClozeShape {
  /** Deletions on the card, counting repeats of a number. */
  deletions: number;
  /** Distinct cloze numbers, which is how many cards Anki makes of the note. */
  ordinals: number;
  /** Words hidden by each deletion. */
  answerWords: number[];
  /** Deletions carrying a `::hint`. */
  hinted: number;
}

export function clozeShape(text: string | null | undefined): ClozeShape {
  const ordinals = new Set<string>();
  const answerWords: number[] = [];
  let hinted = 0;
  for (const match of (text ?? "").matchAll(CLOZE_RE)) {
    ordinals.add(match[1]!);
    const inner = match[2]!;
    const sep = inner.indexOf("::");
    if (sep !== -1 && inner.slice(sep + 2).trim()) hinted += 1;
    answerWords.push(countWords(sep === -1 ? inner : inner.slice(0, sep)));
  }
  return { deletions: answerWords.length, ordinals: ordinals.size, answerWords, hinted };
}

/** Card text as a reader sees it: no media, markup or cloze syntax. */
export function plainCardText(text: string | null | undefined): string {
  if (!text) return "";
  return stripMarkdownLinks(stripCardMedia(text))
    .replace(/\[(?:image|audio)\]/g, " ")
    .replace(CLOZE_RE, (_match, _n, inner: string) => {
      const sep = inner.indexOf("::");
      return sep === -1 ? inner : inner.slice(0, sep);
    })
    .replace(/<[a-z/!][^>]*>/gi, " ")
    .replace(/[*_`#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function countWords(text: string | null | undefined): number {
  const plain = plainCardText(text);
  return plain ? plain.split(" ").length : 0;
}

const BOLD_RE = /\*\*[^*]+\*\*|<(b|strong)\b/i;
const LIST_RE = /(^|\n)\s*(?:[-*•]|\d+[.)])\s+\S|<li\b|(?:<br\s*\/?>[\s\S]*){2,}/i;

function usesBold(card: StyleCard): boolean {
  return BOLD_RE.test(`${card.front ?? ""}\n${card.back ?? ""}\n${card.cloze_text ?? ""}`);
}

function isTextCard(card: StyleCard): boolean {
  if (card.type === "basic") return Boolean(plainCardText(card.front) && plainCardText(card.back));
  if (card.type === "cloze") return clozeShape(card.cloze_text).deletions > 0;
  return false;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

function share(count: number, total: number): number {
  return total ? count / total : 0;
}

// --- The deck's style ------------------------------------------------------

export interface DeckStyleStats {
  /** Text cards measured. */
  cards: number;
  basic: number;
  cloze: number;
  /** Share of cards that put something in bold. */
  boldShare: number;
  clozeCards?: {
    deletionsMedian: number;
    /** Nine in ten cloze cards have this many deletions or fewer. */
    deletionsHigh: number;
    /** Of cards with several deletions, the share that hide them together (one number). */
    groupedShare: number;
    /** Median words hidden by one deletion. */
    answerWords: number;
    /** Median words in the whole sentence. */
    sentenceWords: number;
    extraShare: number;
  };
  basicCards?: {
    frontWords: number;
    backWords: number;
    /** Share of fronts written as a question. */
    questionShare: number;
    /** Share of answers written as a list. */
    listShare: number;
  };
}

/** Measure what a set of cards looks like. Image occlusion and empty cards are skipped. */
export function measureDeckStyle(cards: StyleCard[]): DeckStyleStats {
  const text = cards.filter(isTextCard);
  const basic = text.filter((card) => card.type === "basic");
  const cloze = text.filter((card) => card.type === "cloze");
  const stats: DeckStyleStats = {
    cards: text.length,
    basic: basic.length,
    cloze: cloze.length,
    boldShare: share(text.filter(usesBold).length, text.length),
  };

  if (cloze.length) {
    const shapes = cloze.map((card) => clozeShape(card.cloze_text));
    const several = shapes.filter((shape) => shape.deletions > 1);
    stats.clozeCards = {
      deletionsMedian: median(shapes.map((shape) => shape.deletions)),
      deletionsHigh: percentile(shapes.map((shape) => shape.deletions), 0.9),
      groupedShare: share(several.filter((shape) => shape.ordinals === 1).length, several.length),
      answerWords: median(shapes.flatMap((shape) => shape.answerWords)),
      sentenceWords: median(cloze.map((card) => countWords(card.cloze_text))),
      extraShare: share(cloze.filter((card) => plainCardText(card.extra)).length, cloze.length),
    };
  }

  if (basic.length) {
    stats.basicCards = {
      frontWords: median(basic.map((card) => countWords(card.front))),
      backWords: median(basic.map((card) => countWords(card.back))),
      questionShare: share(basic.filter((card) => /\?\s*$/.test(plainCardText(card.front))).length, basic.length),
      listShare: share(basic.filter((card) => LIST_RE.test(card.back ?? "")).length, basic.length),
    };
  }

  return stats;
}

function approx(value: number): number {
  return Math.max(1, Math.round(value));
}

function answerLength(words: number): string {
  if (words <= 3) return "a word or short phrase";
  if (words <= 14) return `one short sentence (about ${approx(words)} words)`;
  return `a longer explanation (about ${approx(words / 5) * 5} words)`;
}

/**
 * The deck's measured style as short statements for the prompt. A statement
 * is only made when enough cards back it up.
 */
export function deckStyleNotes(stats: DeckStyleStats): string[] {
  const notes: string[] = [];
  const cloze = stats.clozeCards;
  const basic = stats.basicCards;

  if (cloze && stats.cloze >= MIN_DECK_STYLE_CARDS) {
    const usual = approx(cloze.deletionsMedian);
    const high = Math.min(9, approx(cloze.deletionsHigh));
    notes.push(
      high > usual
        ? `Cloze cards usually have ${usual} deletion${usual === 1 ? "" : "s"}, and at most ${high}.`
        : `Cloze cards have ${usual} deletion${usual === 1 ? "" : "s"} each.`,
    );
    if (usual > 1 || high > 1) {
      if (cloze.groupedShare >= 0.7) {
        notes.push("Deletions on one card share a number (all {{c1::…}}), so they are hidden together.");
      } else if (cloze.groupedShare <= 0.3) {
        notes.push("Each deletion on a card gets its own number (c1, c2, …), so each is tested separately.");
      }
    }
    notes.push(
      cloze.answerWords <= 1.5
        ? "A deletion hides a single word, term or number."
        : cloze.answerWords <= 3.5
          ? `A deletion hides a short phrase of ${approx(cloze.answerWords)} words or so.`
          : `A deletion hides a longer phrase, about ${approx(cloze.answerWords)} words.`,
    );
    notes.push(`Cloze sentences run about ${approx(cloze.sentenceWords)} words.`);
    if (cloze.extraShare >= 0.6) notes.push("Most cloze cards carry a note in Extra.");
    else if (cloze.extraShare <= 0.1) notes.push("Extra is left empty on cloze cards.");
  }

  if (basic && stats.basic >= MIN_DECK_STYLE_CARDS) {
    if (basic.questionShare >= 0.75) {
      notes.push(`Fronts are full questions of about ${approx(basic.frontWords)} words.`);
    } else if (basic.questionShare <= 0.25) {
      notes.push(
        basic.frontWords <= 4
          ? "Fronts are a bare term or short prompt, not a full question."
          : `Fronts are prompts of about ${approx(basic.frontWords)} words, not phrased as questions.`,
      );
    } else {
      notes.push(`Fronts run about ${approx(basic.frontWords)} words.`);
    }
    notes.push(`Answers are ${answerLength(basic.backWords)}.`);
    if (basic.listShare >= 0.4) notes.push("Answers are often written as a list.");
  }

  if (notes.length && stats.cards >= MIN_DECK_STYLE_CARDS) {
    if (stats.boldShare >= 0.3) notes.push("Key terms are often in bold.");
  }

  return notes;
}

const EXAMPLE_FIELD_CHARS = 260;

function exampleText(text: string | null | undefined): string | undefined {
  const cleaned = stripCardMedia(text).replace(/\[(?:image|audio)\]/g, "").replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.length > EXAMPLE_FIELD_CHARS ? undefined : cleaned;
}

function toExample(card: StyleCard): StyleExample | null {
  if (card.type === "basic") {
    const front = exampleText(card.front);
    const back = exampleText(card.back);
    return front && back ? { type: "basic", front, back } : null;
  }
  if (card.type === "cloze") {
    const cloze_text = exampleText(card.cloze_text);
    if (!cloze_text || !clozeShape(cloze_text).deletions) return null;
    const extra = exampleText(card.extra);
    return { type: "cloze", cloze_text, ...(extra ? { extra } : {}) };
  }
  return null;
}

function cardLength(card: StyleCard): number {
  return card.type === "cloze"
    ? countWords(card.cloze_text)
    : countWords(card.front) + countWords(card.back);
}

/**
 * Pick a few cards that look like the rest of the deck: the ones nearest the
 * typical length for their type, split between basic and cloze the way the
 * deck is. Cards with media or very long fields are left out.
 */
export function selectStyleExamples(cards: StyleCard[], limit = MAX_STYLE_EXAMPLES): StyleExample[] {
  const text = cards.filter(isTextCard);
  if (!text.length || limit <= 0) return [];
  const byType = {
    basic: text.filter((card) => card.type === "basic"),
    cloze: text.filter((card) => card.type === "cloze"),
  };
  const clozeSlots = byType.cloze.length
    ? Math.min(byType.cloze.length, Math.max(1, Math.round((limit * byType.cloze.length) / text.length)))
    : 0;
  const slots = { cloze: clozeSlots, basic: byType.basic.length ? Math.max(limit - clozeSlots, 1) : 0 };

  const picked: StyleExample[] = [];
  for (const type of ["cloze", "basic"] as const) {
    const group = byType[type];
    if (!group.length || !slots[type]) continue;
    const typical = median(group.map(cardLength));
    const ranked = [...group].sort(
      (a, b) => Math.abs(cardLength(a) - typical) - Math.abs(cardLength(b) - typical),
    );
    const seen = new Set<string>();
    let taken = 0;
    for (const card of ranked) {
      if (taken >= slots[type]) break;
      const example = toExample(card);
      if (!example) continue;
      const key = (example.cloze_text ?? example.front ?? "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      picked.push(example);
      taken += 1;
    }
  }
  return picked.slice(0, limit);
}

// --- The learner's edits ---------------------------------------------------

function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").replace(/\s+/g, " ").trim() === (b ?? "").replace(/\s+/g, " ").trim();
}

/** True when an edit changed what the card says, not just its whitespace. */
export function isMeaningfulEdit(signal: StyleSignal): boolean {
  if (signal.kind !== "edited" || !signal.after) return false;
  const { before, after } = signal;
  return (
    before.type !== after.type ||
    !sameText(before.front, after.front) ||
    !sameText(before.back, after.back) ||
    !sameText(before.cloze_text, after.cloze_text) ||
    !sameText(before.extra, after.extra)
  );
}

/**
 * Keep the signals worth learning from: real edits, and deletions of single
 * cards. Deletions that arrived together in a large batch are dropped.
 */
export function usableStyleSignals(signals: StyleSignal[]): StyleSignal[] {
  const deletions = signals
    .filter((signal) => signal.kind === "deleted")
    .map((signal) => ({ signal, time: Date.parse(signal.at) }))
    .sort((a, b) => a.time - b.time);
  const bulk = new Set<StyleSignal>();
  let burst: StyleSignal[] = [];
  const closeBurst = () => {
    if (burst.length > BULK_DELETE_THRESHOLD) for (const signal of burst) bulk.add(signal);
    burst = [];
  };
  let previous = Number.NEGATIVE_INFINITY;
  for (const { signal, time } of deletions) {
    if (time - previous > BULK_DELETE_GAP_MS) closeBurst();
    burst.push(signal);
    previous = time;
  }
  closeBurst();

  return signals.filter((signal) =>
    signal.kind === "deleted" ? !bulk.has(signal) && isTextCard(signal.before) : isMeaningfulEdit(signal),
  );
}

export interface EditTendencies {
  edits: number;
  deletions: number;
  clozeEdits: number;
  fewerDeletions: number;
  moreDeletions: number;
  /** Median deletions per cloze card after the learner's edits. */
  deletionsAfter: number;
  shorterDeletions: number;
  longerDeletions: number;
  hintsAdded: number;
  hintsRemoved: number;
  basicEdits: number;
  shorterAnswers: number;
  longerAnswers: number;
  shorterQuestions: number;
  longerQuestions: number;
  toCloze: number;
  toBasic: number;
  extraAdded: number;
  extraRemoved: number;
  boldAdded: number;
  deletedBasic: number;
  deletedCloze: number;
}

function changed(before: number, after: number): -1 | 0 | 1 {
  if (before === 0 && after === 0) return 0;
  const delta = after - before;
  // Small rewordings are not a preference; a fifth of the length is.
  if (Math.abs(delta) < Math.max(1, 0.2 * Math.max(before, after))) return 0;
  return delta < 0 ? -1 : 1;
}

/** Count the consistent things the learner does to AI-written cards. */
export function measureEditTendencies(signals: StyleSignal[]): EditTendencies {
  const t: EditTendencies = {
    edits: 0, deletions: 0, clozeEdits: 0, fewerDeletions: 0, moreDeletions: 0, deletionsAfter: 0,
    shorterDeletions: 0, longerDeletions: 0, hintsAdded: 0, hintsRemoved: 0, basicEdits: 0,
    shorterAnswers: 0, longerAnswers: 0, shorterQuestions: 0, longerQuestions: 0, toCloze: 0,
    toBasic: 0, extraAdded: 0, extraRemoved: 0, boldAdded: 0, deletedBasic: 0, deletedCloze: 0,
  };
  const deletionsAfter: number[] = [];

  for (const signal of usableStyleSignals(signals)) {
    const { before } = signal;
    if (signal.kind === "deleted") {
      t.deletions += 1;
      if (before.type === "cloze") t.deletedCloze += 1;
      else t.deletedBasic += 1;
      continue;
    }
    const after = signal.after!;
    t.edits += 1;

    if (before.type !== after.type) {
      if (after.type === "cloze") t.toCloze += 1;
      else if (after.type === "basic") t.toBasic += 1;
    } else if (after.type === "cloze") {
      const was = clozeShape(before.cloze_text);
      const now = clozeShape(after.cloze_text);
      if (now.deletions) {
        t.clozeEdits += 1;
        deletionsAfter.push(now.deletions);
        if (now.deletions < was.deletions) t.fewerDeletions += 1;
        if (now.deletions > was.deletions) t.moreDeletions += 1;
        const span = changed(median(was.answerWords), median(now.answerWords));
        if (span < 0) t.shorterDeletions += 1;
        if (span > 0) t.longerDeletions += 1;
        if (now.hinted > was.hinted) t.hintsAdded += 1;
        if (now.hinted < was.hinted) t.hintsRemoved += 1;
      }
    } else if (after.type === "basic") {
      t.basicEdits += 1;
      const answer = changed(countWords(before.back), countWords(after.back));
      if (answer < 0) t.shorterAnswers += 1;
      if (answer > 0) t.longerAnswers += 1;
      const question = changed(countWords(before.front), countWords(after.front));
      if (question < 0) t.shorterQuestions += 1;
      if (question > 0) t.longerQuestions += 1;
    }

    const hadExtra = Boolean(plainCardText(before.extra));
    const hasExtra = Boolean(plainCardText(after.extra));
    if (!hadExtra && hasExtra) t.extraAdded += 1;
    if (hadExtra && !hasExtra) t.extraRemoved += 1;
    if (!usesBold(before) && usesBold(after)) t.boldAdded += 1;
  }

  t.deletionsAfter = median(deletionsAfter);
  return t;
}

/** A tendency counts once it shows up at least three times and in half the cards it could. */
function consistent(count: number, outOf: number): boolean {
  return count >= MIN_STYLE_SIGNALS && count >= outOf / 2;
}

/**
 * The learner's tendencies as preference statements. These are what the
 * numbers alone can say; they ground the model that writes the fuller
 * profile, and stand in for it when that model is unavailable.
 */
export function editTendencyNotes(t: EditTendencies): string[] {
  const notes: string[] = [];
  const perCard = approx(t.deletionsAfter);

  if (consistent(t.fewerDeletions, t.clozeEdits) && t.fewerDeletions > t.moreDeletions) {
    notes.push(
      `Use fewer cloze deletions: the learner cuts them back to about ${perCard} per card.`,
    );
  } else if (consistent(t.moreDeletions, t.clozeEdits) && t.moreDeletions > t.fewerDeletions) {
    notes.push(
      `Use more cloze deletions: the learner adds them, ending with about ${perCard} per card.`,
    );
  }
  if (consistent(t.shorterDeletions, t.clozeEdits) && t.shorterDeletions > t.longerDeletions) {
    notes.push("Hide less in each cloze deletion: the learner narrows deletions to the key word or number.");
  } else if (consistent(t.longerDeletions, t.clozeEdits) && t.longerDeletions > t.shorterDeletions) {
    notes.push("Hide more in each cloze deletion: the learner widens deletions to the whole phrase.");
  }
  if (consistent(t.shorterAnswers, t.basicEdits) && t.shorterAnswers > t.longerAnswers) {
    notes.push("Keep answers shorter: the learner trims them.");
  } else if (consistent(t.longerAnswers, t.basicEdits) && t.longerAnswers > t.shorterAnswers) {
    notes.push("Give fuller answers: the learner adds detail to them.");
  }
  if (consistent(t.shorterQuestions, t.basicEdits) && t.shorterQuestions > t.longerQuestions) {
    notes.push("Keep questions shorter: the learner trims them.");
  } else if (consistent(t.longerQuestions, t.basicEdits) && t.longerQuestions > t.shorterQuestions) {
    notes.push("Give questions more context: the learner adds to them.");
  }
  if (consistent(t.toCloze, t.edits) && t.toCloze > t.toBasic) {
    notes.push("The learner turns question-and-answer cards into cloze cards; write facts as cloze where the card types allow.");
  } else if (consistent(t.toBasic, t.edits) && t.toBasic > t.toCloze) {
    notes.push("The learner turns cloze cards into question-and-answer cards; write facts as questions where the card types allow.");
  }
  if (consistent(t.extraAdded, t.edits) && t.extraAdded > t.extraRemoved) {
    notes.push("Add a short note in Extra: the learner often adds one.");
  } else if (consistent(t.extraRemoved, t.edits) && t.extraRemoved > t.extraAdded) {
    notes.push("Leave Extra empty unless it is needed: the learner often clears it.");
  }
  if (consistent(t.boldAdded, t.edits)) notes.push("Put the key term in bold: the learner often does.");

  return notes.slice(0, MAX_STYLE_GUIDANCE);
}

/** Tidy preference statements from a model or a stored profile before they reach a prompt. */
export function cleanStyleGuidance(value: unknown, limit = MAX_STYLE_GUIDANCE): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const text = item.replace(/\s+/g, " ").replace(/^[-•*\d.)\s]+/, "").trim();
    if (!text || text.length > MAX_STYLE_GUIDANCE_CHARS) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= limit) break;
  }
  return out;
}

/** Validate a style object that crossed a network or storage boundary. */
export function parseGenerationStyle(raw: unknown): GenerationStyle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as { learner?: unknown; deck?: unknown };
  const style: GenerationStyle = {};
  const learner = cleanStyleGuidance(value.learner);
  if (learner.length) style.learner = learner;
  if (value.deck && typeof value.deck === "object") {
    const deck = value.deck as { name?: unknown; learned?: unknown; notes?: unknown; examples?: unknown };
    const examples = Array.isArray(deck.examples)
      ? deck.examples.flatMap((item): StyleExample[] => {
          const example = toExample((item ?? {}) as StyleCard);
          return example ? [example] : [];
        }).slice(0, MAX_STYLE_EXAMPLES)
      : [];
    const learned = cleanStyleGuidance(deck.learned);
    const notes = cleanStyleGuidance(deck.notes, 10);
    if (learned.length || notes.length || examples.length) {
      style.deck = {
        ...(typeof deck.name === "string" && deck.name.trim() ? { name: deck.name.trim().slice(0, 120) } : {}),
        ...(learned.length ? { learned } : {}),
        ...(notes.length ? { notes } : {}),
        ...(examples.length ? { examples } : {}),
      };
    }
  }
  return hasGenerationStyle(style) ? style : undefined;
}
