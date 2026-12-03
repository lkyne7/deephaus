import {
  chunkPdfPageEntries,
  chunkPdfPages,
  chunkText,
  type SourceType,
  type TextChunk,
} from "@deephaus/shared";

export type SourceChunkPreview = {
  index: number;
  sourceRef: string;
  preview: string;
  charCount: number;
  /** Human-readable segment label (e.g. "Page 3", "Slide 5"). */
  label?: string;
  /** Data URL thumbnail for document pages/slides. */
  thumbnailUrl?: string;
  pageStart?: number;
  pageEnd?: number;
};

const PREVIEW_CHARS = 160;

/** Cards written from web research keep their page as `Web::<url>`. */
export const WEB_SOURCE_REF_PREFIX = "Web::";

/** The page a web-researched card came from, or null for any other ref. */
export function webSourceUrl(sourceRef: string | null | undefined): string | null {
  if (!sourceRef?.startsWith(WEB_SOURCE_REF_PREFIX)) return null;
  const url = sourceRef.slice(WEB_SOURCE_REF_PREFIX.length).trim();
  return /^https?:\/\//i.test(url) ? url : null;
}

/** Parse `PDF::Page3` or `Slides::Page3-5` style refs from chunkPdfPages. */
export function parseSegmentPageRange(
  sourceRef: string,
): { start: number; end: number } | null {
  const match = sourceRef.match(/::Page(\d+)(?:-(\d+))?$/);
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return { start, end: Math.max(start, end) };
}

export function formatSegmentLabel(
  sourceRef: string,
  sourceType?: SourceType,
): string {
  const web = webSourceUrl(sourceRef);
  if (web) {
    try {
      return new URL(web).hostname.replace(/^www\./, "");
    } catch {
      return web;
    }
  }
  const range = parseSegmentPageRange(sourceRef);
  if (range) {
    const unit =
      sourceRef.startsWith("Slides::") || sourceType === "pptx" ? "Slide" : "Page";
    if (range.start === range.end) return `${unit} ${range.start}`;
    return `${unit}s ${range.start}–${range.end}`;
  }

  const chunkMatch = sourceRef.match(/::Chunk(\d+)$/);
  if (chunkMatch) {
    const prefix = sourceRef.slice(0, sourceRef.indexOf("::"));
    return prefix.startsWith("Sheet ")
      ? `${prefix} · Section ${chunkMatch[1]}`
      : `Section ${chunkMatch[1]}`;
  }

  return sourceRef.replace("::", " · ");
}

export function collectSegmentPageNumbers(chunks: SourceChunkPreview[]): number[] {
  const pages = new Set<number>();
  for (const chunk of chunks) {
    const range = parseSegmentPageRange(chunk.sourceRef);
    if (!range) continue;
    for (let page = range.start; page <= range.end; page += 1) {
      pages.add(page);
      if (pages.size >= 80) break;
    }
  }
  return [...pages].sort((a, b) => a - b);
}

export function enrichChunkPreviews(
  chunks: SourceChunkPreview[],
  thumbnails: Map<number, string>,
  sourceType?: SourceType,
): SourceChunkPreview[] {
  return chunks.map((chunk) => {
    const range = parseSegmentPageRange(chunk.sourceRef);
    const label = formatSegmentLabel(chunk.sourceRef, sourceType);
    const thumbnailUrl =
      range && thumbnails.has(range.start) ? thumbnails.get(range.start) : undefined;
    return {
      ...chunk,
      label,
      thumbnailUrl,
      pageStart: range?.start,
      pageEnd: range?.end,
    };
  });
}

export function buildSourceChunks(
  sourceType: SourceType,
  rawText: string,
): TextChunk[] {
  const text = rawText.trim();
  if (!text) return [];

  if (sourceType === "pdf") {
    const pages = splitMarkedPageSections(text);
    return pages.length > 0
      ? chunkPdfPageEntries(pages, "PDF")
      : chunkText(text, "PDF");
  }

  if (sourceType === "pptx") {
    const slides = splitMarkedSections(text, /--- Slide \d+ ---/);
    return slides.length > 0 ? chunkPdfPages(slides, "Slides") : chunkText(text, "Slides");
  }

  if (sourceType === "xlsx") {
    const sheets = splitNamedSections(text, /--- Sheet: (.+?) ---/g);
    if (sheets.length > 0) {
      return sheets
        .flatMap(({ name, text: sheetText }) => chunkText(sheetText, `Sheet ${name}`))
        .map((chunk, index) => ({ ...chunk, index }));
    }
    return chunkText(text, "Spreadsheet");
  }

  if (sourceType === "video" || sourceType === "youtube") {
    const segments = splitMarkedSections(text, /--- \d+:\d{2}(?::\d{2})? ---/);
    const prefix = sourceType === "youtube" ? "YouTube" : "Video";
    return segments.length > 0 ? chunkPdfPages(segments, prefix) : chunkText(text, prefix);
  }

  const prefix =
    sourceType === "docx"
      ? "Document"
      : sourceType === "notion"
        ? "Notion"
        : sourceType === "website"
          ? "Website"
          : "Notes";
  return chunkText(text, prefix);
}

/** Filter generation input while retaining persisted chunk indices/provenance. */
export function buildGenerationChunks(sourceType: SourceType, rawText: string): TextChunk[] {
  const chunks = buildSourceChunks(sourceType, rawText);
  if (sourceType !== "pdf") return chunks;
  const excluded = new Set(splitMarkedPageSections(rawText)
    .filter((page) => isPdfNavigationPage(page.text)).map((page) => page.pageNumber));
  if (!excluded.size) return chunks;
  return chunks.map((chunk) => {
    const pages = splitMarkedPageSections(chunk.text);
    const text = pages.filter((page) => !excluded.has(page.pageNumber))
      .map((page) => `--- Page ${page.pageNumber} ---\n\n${page.text}`).join("\n\n");
    return { ...chunk, text };
  }).filter((chunk) => chunk.text.trim());
}

/** Exclude publication/navigation metadata, retaining substantive glossaries. */
export function isPdfNavigationPage(text: string): boolean {
  const plain = text.replace(/[*#_]/g, "");
  const lines = plain.split("\n").map((line) => line.trim()).filter(Boolean);
  const header = lines.slice(0, 6);
  const references = header.some((line) => /^(?:\d+\s+)?references(?:\s+\d+)?$/i.test(line));
  const citationDates = plain.match(/\((?:19|20)\d{2}[a-z]?\)/g)?.length ?? 0;
  if (references && citationDates >= 3) return true;
  const index = header.some((line) => /^(?:\d+\s+)?index(?:\s+\d+)?$/i.test(line));
  if (index && lines.filter((line) => /[a-z].*\s+\d+(?:\s*,\s*\d+)*$/i.test(line)).length >= 10) return true;
  // Continuation pages in a contents section may have no "Contents" heading.
  const reviewLinks = plain.match(/\bReview Questions\s+\d+/gi)?.length ?? 0;
  const termLinks = plain.match(/\bKey Terms\s+\d+/gi)?.length ?? 0;
  if (reviewLinks >= 2 && termLinks >= 2) return true;
  if (header.some((line) => /^contents$/i.test(line)) &&
      (plain.match(/\b\d+\.\d+\s+/g)?.length ?? 0) >= 3) return true;
  return false;
}

function splitMarkedSections(rawText: string, marker: RegExp): string[] {
  return rawText
    .split(marker)
    .map((part) => part.trim())
    .filter(Boolean);
}

function splitNamedSections(
  rawText: string,
  marker: RegExp,
): Array<{ name: string; text: string }> {
  const matches = [...rawText.matchAll(marker)];
  return matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = matches[index + 1]?.index ?? rawText.length;
      return {
        name: match[1]?.trim() || String(index + 1),
        text: rawText.slice(start, end).trim(),
      };
    })
    .filter((section) => section.text.length > 0);
}

function splitMarkedPageSections(
  rawText: string,
): Array<{ pageNumber: number; text: string }> {
  const marker = /--- Page (\d+) ---/g;
  const matches = [...rawText.matchAll(marker)];
  return matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = matches[index + 1]?.index ?? rawText.length;
      return {
        pageNumber: Number(match[1]),
        text: rawText.slice(start, end).trim(),
      };
    })
    .filter((page) => Number.isFinite(page.pageNumber) && page.text.length > 0);
}

export function toChunkPreviews(chunks: TextChunk[]): SourceChunkPreview[] {
  return chunks.map((chunk) => ({
    index: chunk.index,
    sourceRef: chunk.sourceRef,
    preview: truncatePreview(chunk.text),
    charCount: chunk.text.length,
    label: formatSegmentLabel(chunk.sourceRef),
  }));
}

export function filterChunksByIndices(
  chunks: TextChunk[],
  indices?: number[],
): TextChunk[] {
  if (!indices?.length) return chunks;
  const allowed = new Set(indices);
  const filtered = chunks.filter((chunk) => allowed.has(chunk.index));
  if (filtered.length === 0) {
    throw new Error("Select at least one segment to generate cards from.");
  }
  return filtered;
}

function truncatePreview(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= PREVIEW_CHARS) return normalized;
  return `${normalized.slice(0, PREVIEW_CHARS - 1)}…`;
}
