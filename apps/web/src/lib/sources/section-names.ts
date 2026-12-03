import { formatSegmentLabel, parseSegmentPageRange, webSourceUrl } from "@/lib/sources/chunks";

/**
 * Sources without pages (pasted text, websites, Word, Notion) are cut into
 * ~6,000-character blocks that cards cite as `Website::Chunk3`. "Section 3"
 * says nothing about where that is, so each block gets a name (its heading or
 * opening words) and a snippet of its first passage to scroll the source to.
 */
export type SourceSection = {
  /** A heading or the opening words; null for page and slide refs, which already say where they are. */
  name: string | null;
  /** The block's first real passage, as plain text, for "jump to section". */
  snippet: string;
};

const MARKER = /---[^\n]*?---/g;

const MARKDOWN_HEADING = /^#{1,2}\s+(.{3,90}?)\s*#*\s*$/m;
const NAMED_HEADING = /^(?:\*\*)?((?:chapter|part|unit|lecture|module|section|week|topic)\s+[\dIVXLC]+\b[^\n]{0,80}?)(?:\*\*)?\s*$/im;

/** The section heading a chunk opens with, if it has one. */
export function chunkHeading(text: string): string | null {
  const clean = text.replace(/---[^\n]*?---/g, "");
  const match = clean.match(NAMED_HEADING) ?? clean.match(MARKDOWN_HEADING);
  const heading = match?.[1]?.replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
  return heading && heading.length >= 3 ? heading.slice(0, 90) : null;
}

/** A title for a stretch with no heading: its opening words. */
export function openingWords(text: string, max = 7): string | null {
  const line = text
    .replace(/---[^\n]*?---/g, " ")
    .split("\n")
    .filter((l) => !/^\s*[|!]/.test(l))
    .map(plainLine)
    .find((l) => l.split(" ").length >= 2);
  if (!line) return null;
  const words = line.split(" ");
  const clipped = words.slice(0, max).join(" ").replace(/[,;:.]+$/, "");
  return words.length > max ? `${clipped}…` : clipped;
}

/** Markdown to the plain text the source viewer shows. */
function plainLine(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The first passage of a block: the first line long enough to find again (a
 * bare heading like "Overview" would match an earlier mention), else the first
 * line at all. Tables and images are skipped.
 */
export function sectionSnippet(text: string, max = 120): string {
  const lines = text
    .replace(MARKER, "\n")
    .split("\n")
    .filter((line) => !/^\s*[|!]/.test(line))
    .map(plainLine)
    .filter(Boolean);
  const line = lines.find((l) => l.length >= 24) ?? lines[0] ?? "";
  return line.slice(0, max);
}

/** Whether a ref is a numbered block with no page, slide or time to say where it is. */
export function isBlockRef(sourceRef: string | null | undefined): boolean {
  return Boolean(sourceRef && /::Chunk\d+$/.test(sourceRef) && !webSourceUrl(sourceRef));
}

export function describeSection(sourceRef: string, text: string): SourceSection {
  const paged = Boolean(parseSegmentPageRange(sourceRef));
  const name = paged || !isBlockRef(sourceRef) ? null : chunkHeading(text) ?? openingWords(text, 6);
  return { name, snippet: sectionSnippet(text) };
}

/** What a card's row and panel call its place in the source: the block's name when it has one. */
export function sectionLabel(sourceRef: string, section: SourceSection | null | undefined): string {
  const fallback = formatSegmentLabel(sourceRef);
  if (!section?.name || !isBlockRef(sourceRef)) return fallback;
  // Spreadsheet blocks keep their sheet: "Sheet Drugs · Beta blockers…".
  const prefix = sourceRef.slice(0, sourceRef.indexOf("::"));
  return prefix.startsWith("Sheet ") ? `${prefix} · ${section.name}` : section.name;
}
