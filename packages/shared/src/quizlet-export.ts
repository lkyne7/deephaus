import { clozeHintPlaceholder } from "./cloze-hint.js";

/**
 * Quizlet export: a deck as the text Quizlet's "Import" box reads with its
 * default settings, a tab between term and definition and a new line between
 * cards. Quizlet imports words only, so pictures, image occlusion cards and
 * review history stay behind.
 */

/** Joins what were separate lines in a card field: a row must stay on one line. */
export const QUIZLET_LINE_JOIN = " / ";

/** Joins the answers of one cloze number, in reading order. */
export const QUIZLET_ANSWER_JOIN = "; ";

export type QuizletExportSourceCard = {
  type: string;
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
};

export type QuizletExportResult = {
  /** Rows of `term\tdefinition`, one per line. */
  text: string;
  /** Quizlet cards written (a cloze card with c1 and c2 makes two). */
  rows: number;
  /** Dekki cards those rows came from. */
  cards: number;
  /** Image occlusion cards, which need their picture. */
  skippedImageCards: number;
  /** Cards with nothing left on one side once pictures are taken out. */
  skippedEmpty: number;
  /** Rows written without the pictures their card had. */
  rowsWithoutImages: number;
};

const MEDIA_RE = /!\[[^\]]*\]\([^)]+\)|<img\b[^>]*>|<audio\b[^>]*>(?:\s*<\/audio>)?/gi;
const ESCAPED_TAG_RE =
  /<\/?(?:a|b|br|div|em|font|h[1-6]|hr|i|img|li|ol|p|s|small|span|strong|sub|sup|table|tbody|td|th|tr|u|ul)\b[^<>]*>/gi;
const CLOZE_RE = /\{\{c(\d+)::((?:(?!\}\})[\s\S])*?)\}\}/g;

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, key: string) => {
    const lower = key.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower]!;
    if (!lower.startsWith("#")) return entity;
    const code = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function fieldHasMedia(text: string | null | undefined): boolean {
  if (!text) return false;
  MEDIA_RE.lastIndex = 0;
  const found = MEDIA_RE.test(text);
  MEDIA_RE.lastIndex = 0;
  return found;
}

/**
 * A card field as one line of plain text: pictures and audio removed, HTML
 * and Markdown markup stripped, numbered list markers kept, and separate
 * lines joined with " / ". Tabs become spaces, since a tab ends the term.
 */
export function quizletFieldText(raw: string | null | undefined): string {
  if (!raw) return "";
  const lines = decodeEntities(
    raw
      .replace(MEDIA_RE, " ")
      .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|blockquote|tr)>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    // Imported decks sometimes hold escaped markup (`&lt;span&gt;`), which only
    // shows up once decoded. Known tag names only, so "a < b" or a
    // `<https://…>` link stays.
    .replace(ESCAPED_TAG_RE, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(?<!\w)[*_](?=\S)|(?<=\S)[*_](?!\w)/g, "")
    .replace(/\[([^\]]+)\]\((?:https?:|mailto:)[^)]*\)/g, "$1")
    .replace(/\t/g, " ")
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return lines.join(QUIZLET_LINE_JOIN);
}

/** The cloze numbers a text asks about, lowest first. */
export function quizletClozeNumbers(text: string | null | undefined): number[] {
  if (!text) return [];
  const numbers = new Set<number>();
  for (const match of text.matchAll(CLOZE_RE)) numbers.add(Number(match[1]));
  return [...numbers].filter((n) => n > 0).sort((a, b) => a - b);
}

function splitCloze(content: string): { answer: string; hint: string | null } {
  const sep = content.indexOf("::");
  return sep === -1
    ? { answer: content, hint: null }
    : { answer: content.slice(0, sep), hint: content.slice(sep + 2) };
}

/**
 * One cloze number as a Quizlet card: the text with that number's blanks
 * hidden ("[...]" or "[hint]") and the others filled in, and its answers.
 */
export function clozeToQuizlet(text: string, number: number): { term: string; definition: string } {
  const answers: string[] = [];
  const masked = text.replace(CLOZE_RE, (_match, n: string, content: string) => {
    const { answer, hint } = splitCloze(content);
    if (Number(n) !== number) return answer;
    answers.push(quizletFieldText(answer));
    return clozeHintPlaceholder(hint ? quizletFieldText(hint) : null);
  });
  return {
    term: quizletFieldText(masked),
    definition: answers.filter(Boolean).join(QUIZLET_ANSWER_JOIN),
  };
}

function withExtra(definition: string, extra: string | null | undefined): string {
  const notes = quizletFieldText(extra);
  if (!notes) return definition;
  return definition ? `${definition}${QUIZLET_LINE_JOIN}${notes}` : notes;
}

/** The whole deck as Quizlet import text, in deck order. */
export function buildQuizletExport(cards: QuizletExportSourceCard[]): QuizletExportResult {
  const rows: string[] = [];
  let sourceCards = 0;
  let skippedImageCards = 0;
  let skippedEmpty = 0;
  let rowsWithoutImages = 0;

  /** Adds a row; false when one side is empty. */
  const push = (term: string, definition: string, hadMedia: boolean): boolean => {
    if (!term || !definition) return false;
    rows.push(`${term}\t${definition}`);
    if (hadMedia) rowsWithoutImages += 1;
    return true;
  };

  for (const card of cards) {
    if (card.type === "image_occlusion") {
      skippedImageCards += 1;
      continue;
    }
    if (card.type === "cloze") {
      const text = card.cloze_text ?? "";
      const numbers = quizletClozeNumbers(text);
      const hadMedia = fieldHasMedia(text) || fieldHasMedia(card.extra);
      let wrote = false;
      for (const number of numbers) {
        const row = clozeToQuizlet(text, number);
        if (push(row.term, withExtra(row.definition, card.extra), hadMedia)) wrote = true;
      }
      if (wrote) sourceCards += 1;
      else skippedEmpty += 1;
      continue;
    }
    const wrote = push(
      quizletFieldText(card.front),
      withExtra(quizletFieldText(card.back), card.extra),
      fieldHasMedia(card.front) || fieldHasMedia(card.back) || fieldHasMedia(card.extra),
    );
    if (wrote) sourceCards += 1;
    else skippedEmpty += 1;
  }

  return {
    text: rows.join("\n"),
    rows: rows.length,
    cards: sourceCards,
    skippedImageCards,
    skippedEmpty,
    rowsWithoutImages,
  };
}

/** A file name for the export, e.g. "Renal physiology (Quizlet).txt". */
export function quizletExportFilename(deckName: string): string {
  const base = deckName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim() || "Deck";
  return `${base.slice(0, 120)} (Quizlet).txt`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}

/**
 * "12 cards ready to paste into Quizlet.", or, when clozes split into one
 * Quizlet card per number, "19 Quizlet cards from 8 cards, one per cloze number."
 */
export function quizletReadyLabel(result: Pick<QuizletExportResult, "rows" | "cards">): string {
  if (result.rows <= 0) return "None of these cards can go to Quizlet.";
  if (result.rows === result.cards) return `${plural(result.rows, "card")} ready to paste into Quizlet.`;
  return `${plural(result.rows, "Quizlet card")} from ${plural(result.cards, "card")}, one per cloze number.`;
}

/** What an export leaves out, in a sentence or two, or null when nothing is. */
export function quizletLeftOutSummary(
  result: Pick<QuizletExportResult, "skippedImageCards" | "skippedEmpty" | "rowsWithoutImages">,
): string | null {
  const parts: string[] = [];
  if (result.skippedImageCards > 0) parts.push(plural(result.skippedImageCards, "image occlusion card"));
  if (result.skippedEmpty > 0) parts.push(plural(result.skippedEmpty, "blank or picture-only card"));
  const leftOutCount = result.skippedImageCards + result.skippedEmpty;
  const left = parts.length ? `${parts.join(" and ")} ${leftOutCount === 1 ? "is" : "are"} left out.` : "";
  const n = result.rowsWithoutImages;
  const lost = n > 0 ? `${plural(n, "card")} ${n === 1 ? "goes without its picture" : "go without their pictures"}.` : "";
  return [left, lost].filter(Boolean).join(" ") || null;
}

/** What Quizlet's import keeps, said once wherever the export is offered. */
export const QUIZLET_EXPORT_NOTE =
  "Quizlet imports terms and definitions only. Your review history, pictures and image occlusion cards stay in Dekki. To keep your progress, export .apkg for Anki.";
