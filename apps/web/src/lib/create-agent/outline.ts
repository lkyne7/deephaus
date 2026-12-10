import { cardTargetForText, type DetailChoice, type TextChunk } from "@deephaus/shared";
import { formatSegmentLabel, parseSegmentPageRange } from "@/lib/sources/chunks";
import type { AgentOutlineSection } from "@/lib/create-agent/events";
import { chunkHeading, openingWords, sectionSnippet } from "@/lib/sources/section-names";

export { chunkHeading, openingWords };

/**
 * A long source split into sections the person can pick from: chapters where
 * the text has headings, otherwise even runs of pages. Each section carries the
 * generation chunks it covers, so picking it generates from exactly those.
 */

/** Most sections an outline shows; smaller neighbours merge to fit. */
export const OUTLINE_MAX_SECTIONS = 16;
/** A section shorter than this joins its neighbour. */
const MIN_SECTION_WORDS = 300;

function words(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Where a run of chunks is, e.g. "Pages 4–19" or "Section 3 – Section 5". */
export function chunkSpan(first: TextChunk, last: TextChunk): string | null {
  const a = parseSegmentPageRange(first.sourceRef);
  const b = parseSegmentPageRange(last.sourceRef);
  if (a && b) {
    const unit = first.sourceRef.startsWith("Slides::") ? "Slide" : "Page";
    return a.start === b.end ? `${unit} ${a.start}` : `${unit}s ${a.start}–${b.end}`;
  }
  const from = formatSegmentLabel(first.sourceRef);
  const to = formatSegmentLabel(last.sourceRef);
  return from === to ? from : `${from} – ${to}`;
}

type Draft = { chunks: TextChunk[]; title: string | null; words: number };

export function outlineSections(chunks: TextChunk[], detailLevel: DetailChoice): AgentOutlineSection[] {
  if (chunks.length === 0) return [];
  // A new section starts at every chunk that opens with a heading.
  let drafts: Draft[] = [];
  for (const chunk of chunks) {
    const heading = chunkHeading(chunk.text);
    const current = drafts[drafts.length - 1];
    if (!current || heading) drafts.push({ chunks: [chunk], title: heading, words: words(chunk.text) });
    else {
      current.chunks.push(chunk);
      current.words += words(chunk.text);
    }
  }
  // No headings at all: even runs of chunks.
  if (drafts.length === 1 && chunks.length > 1) {
    const per = Math.max(1, Math.ceil(chunks.length / Math.min(OUTLINE_MAX_SECTIONS, Math.ceil(chunks.length / 2) || 1)));
    drafts = [];
    for (let i = 0; i < chunks.length; i += per) {
      const run = chunks.slice(i, i + per);
      drafts.push({ chunks: run, title: null, words: run.reduce((n, c) => n + words(c.text), 0) });
    }
  }
  // Fold slivers into the section before them, then merge the smallest pair until it fits.
  const merge = (index: number) => {
    const [a, b] = [drafts[index]!, drafts[index + 1]!];
    drafts.splice(index, 2, { chunks: [...a.chunks, ...b.chunks], title: a.title ?? b.title, words: a.words + b.words });
  };
  for (let i = drafts.length - 1; i > 0; i--) if (drafts[i]!.words < MIN_SECTION_WORDS) merge(i - 1);
  if (drafts.length > 1 && drafts[0]!.words < MIN_SECTION_WORDS) merge(0);
  while (drafts.length > OUTLINE_MAX_SECTIONS) {
    let best = 0;
    for (let i = 1; i < drafts.length - 1; i++) {
      if (drafts[i]!.words + drafts[i + 1]!.words < drafts[best]!.words + drafts[best + 1]!.words) best = i;
    }
    merge(best);
  }
  return drafts.map((draft, index) => {
    const first = draft.chunks[0]!;
    const where = chunkSpan(first, draft.chunks[draft.chunks.length - 1]!);
    // Page and slide ranges say where a section is; "Section 2 – Section 4" says nothing, so use its opening words.
    const paged = Boolean(parseSegmentPageRange(first.sourceRef));
    const title = draft.title ?? (paged ? where : openingWords(first.text)) ?? where ?? `Part ${index + 1}`;
    return {
      chunkIndices: draft.chunks.map((chunk) => chunk.index),
      title,
      where: title === where ? null : where,
      snippet: sectionSnippet(first.text) || undefined,
      words: draft.words,
      // Chunk by chunk, as a run counts them: dense chunks get more cards than their length alone would.
      cards: Math.max(1, Math.round(draft.chunks.reduce((sum, chunk) => sum + cardTargetForText(chunk.text, detailLevel), 0))),
    };
  });
}
