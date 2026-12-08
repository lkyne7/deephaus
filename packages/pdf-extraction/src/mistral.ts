import type {
  ExtractedBlock,
  ExtractedBlockKind,
  ExtractedPage,
  PdfPageInspection,
} from "./types.js";

// Pin OCR 4.1 for stable block labels and LaTeX equation extraction. Deployments
// can override this through MISTRAL_OCR_MODEL after validating a newer model.
const DEFAULT_MODEL = "mistral-ocr-4-1";
class NonRetryableOcrError extends Error {}
/**
 * One OCR request's time limit. A batch normally takes 5-10 s; without a
 * limit a stalled connection waited on Node's 5-minute default for every try,
 * holding a long book's extraction for tens of minutes.
 */
const OCR_REQUEST_TIMEOUT_MS = 120_000;
/** The longest a Retry-After header may hold one batch before its next try. */
const MAX_RETRY_AFTER_SECONDS = 60;

/** "fetch failed" plus the network error underneath it, for logs. */
function describeFetchError(error: unknown): string {
  if (!(error instanceof Error)) return "Mistral OCR request failed";
  if (error.name === "TimeoutError") return `Mistral OCR timed out after ${OCR_REQUEST_TIMEOUT_MS / 1000}s`;
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  const detail = cause?.code ?? cause?.message;
  return detail ? `${error.message} (${detail})` : error.message;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === "object" ? (value as JsonObject) : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Block types for a page's running head, foot and page number. */
const RUNNING_HEAD_BLOCK = /^(?:page[-_ ]?)?(?:header|footer|number)$/i;

function blockKind(type: string): ExtractedBlockKind {
  if (/title|heading/i.test(type)) return "heading";
  if (/formula|equation|math/i.test(type)) return "equation";
  if (/table/i.test(type)) return "table";
  if (/image|figure/i.test(type)) return "image";
  if (/caption/i.test(type)) return "caption";
  if (/list/i.test(type)) return "list";
  if (/code/i.test(type)) return "code";
  return "paragraph";
}

/** A heading's level from its markdown ("## Title" is 2), capped at 3; undefined without a marker. */
function markdownHeadingLevel(value: string): 1 | 2 | 3 | undefined {
  const marker = /^\s*(#{1,6})\s+\S/.exec(value);
  return marker ? (Math.min(3, marker[1]!.length) as 1 | 2 | 3) : undefined;
}

/**
 * Lines the OCR model writes about a page instead of reading it ("The image
 * is too blurry to recognize any text content."). They are not in the book.
 */
const OCR_COMMENTARY =
  /^the (?:image|page|picture) (?:is too blurry to recogni[sz]e any text(?: content)?|contains no (?:readable |visible )?text|does not contain any (?:readable |visible )?text)\b[^\n]*$/i;

export function isOcrCommentary(text: string): boolean {
  return OCR_COMMENTARY.test(text.trim());
}

const INLINE_MATH_OPEN = "\\(";
/** Backslash-parenthesis maths on one line, with no dollar sign inside. */
const INLINE_MATH = /\\\(\s*([^$\n]+?)\s*\\\)/g;

/**
 * Inline maths as the rest of the app writes it. The service writes it between
 * backslash-parentheses; documents and cards read dollar signs, so without
 * this the backslashes showed as text in headings, captions and cards.
 */
export function inlineMathDollars(value: string): string {
  if (!value.includes(INLINE_MATH_OPEN)) return value;
  return value.replace(INLINE_MATH, (_match, formula: string) => `$${formula}$`);
}

function displayLatex(value: string): string | undefined {
  const dollars = /^\s*\$\$([\s\S]*?)\$\$\s*(?:\(([^)\n]+)\))?\s*$/.exec(value);
  const brackets = /^\s*\\\[([\s\S]*?)\\\]\s*(?:\(([^)\n]+)\))?\s*$/.exec(value);
  const match = dollars ?? brackets;
  if (!match) return undefined;
  const formula = match[1]!.trim();
  const equationNumber = match[2]?.trim();
  return equationNumber && !/\\tag\{/.test(formula)
    ? `${formula} \\tag{${equationNumber}}`
    : formula;
}

function cleanLatex(value: string): string {
  const display = displayLatex(value);
  if (display != null) return display;
  const inline = /^\s*\$([^$\n]+)\$\s*$/.exec(value);
  return (inline?.[1] ?? value).trim();
}

function tableShape(html: string): { rowCount: number; columnCount: number } {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  return {
    rowCount: rows.length,
    columnCount: rows.reduce(
      (max, row) =>
        Math.max(max, [...row[1]!.matchAll(/<(?:td|th)\b/gi)].length),
      0,
    ),
  };
}

function blocksFromMarkdown(markdown: string, pageNumber: number): ExtractedBlock[] {
  return markdown
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, order) => {
      const id = `p${pageNumber}-ocr-${order}`;
      const heading = /^(#{1,3})\s+(.+)/s.exec(part);
      if (heading) {
        return {
          id,
          kind: "heading" as const,
          order,
          text: heading[2]!.trim(),
          markdown: part,
          level: heading[1]!.length as 1 | 2 | 3,
        };
      }
      const latex = displayLatex(part);
      if (latex != null) {
        return {
          id,
          kind: "equation" as const,
          order,
          latex,
          markdown: part,
        };
      }
      if (/^<table[\s>]/i.test(part)) {
        return { id, kind: "table" as const, order, html: part, markdown: part };
      }
      const listLines = part.split("\n");
      if (listLines.every((line) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(line))) {
        const items = listLines.map((line) =>
          line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim(),
        );
        return { id, kind: "list" as const, order, items, text: items.join("\n"), markdown: part };
      }
      return { id, kind: "paragraph" as const, order, text: part, markdown: part };
    });
}

/**
 * A page's blocks read from its markdown, with each picture where the markdown
 * refers to it ("![img-0.jpeg](img-0.jpeg)"). Pictures the markdown never
 * mentions go last.
 */
function blocksInMarkdownOrder(
  markdown: string,
  imageBlocks: ExtractedBlock[],
  pageNumber: number,
): ExtractedBlock[] {
  const unplaced = new Set(imageBlocks);
  const ordered: ExtractedBlock[] = [];
  let text: string[] = [];
  const flushText = () => {
    if (!text.length) return;
    ordered.push(...blocksFromMarkdown(text.join("\n\n"), pageNumber));
    text = [];
  };
  for (const part of markdown.split(/\n{2,}/).map((value) => value.trim()).filter(Boolean)) {
    const reference = /^!\[[^\]]*\]\(([^)\s]+)\)$/.exec(part);
    if (!reference) {
      text.push(part);
      continue;
    }
    const target = reference[1]!.replace(/^\.\//, "");
    const image = [...unplaced].find((block) => block.image?.id === target);
    if (!image) continue;
    flushText();
    unplaced.delete(image);
    ordered.push(image);
  }
  flushText();
  ordered.push(...unplaced);
  return ordered.map((block, order) => ({ ...block, id: `p${pageNumber}-ocr-${order}`, order }));
}

/** A picture's box as fractions of its page, from the corner pixels the service reports. */
function imageRegion(
  image: Record<string, unknown>,
  pageWidth: number | undefined,
  pageHeight: number | undefined,
): { x: number; y: number; width: number; height: number } | undefined {
  const left = number(image.top_left_x);
  const top = number(image.top_left_y);
  const right = number(image.bottom_right_x);
  const bottom = number(image.bottom_right_y);
  if (left == null || top == null || right == null || bottom == null || !pageWidth || !pageHeight) return undefined;
  const x = Math.max(0, Math.min(1, left / pageWidth));
  const y = Math.max(0, Math.min(1, top / pageHeight));
  const width = Math.min(1 - x, (right - left) / pageWidth);
  const height = Math.min(1 - y, (bottom - top) / pageHeight);
  return width > 0.01 && height > 0.01 ? { x, y, width, height } : undefined;
}

function parseMistralPage(
  value: unknown,
  inspections: Map<number, PdfPageInspection>,
  pageNumberForIndex?: (index: number) => number | undefined,
): ExtractedPage {
  const page = object(value);
  const index = number(page.index) ?? number(page.page_number) ?? 0;
  const pageNumber = pageNumberForIndex?.(index) ?? index + 1;
  const markdown = inlineMathDollars(string(page.markdown) ?? "");
  const dimensions = object(page.dimensions);
  // Running heads, feet and page numbers repeat on every page and are not the
  // book's text; the service already leaves them out of the page's markdown.
  const rawBlocks = (Array.isArray(page.blocks) ? page.blocks : []).filter(
    (raw) => !RUNNING_HEAD_BLOCK.test(string(object(raw).type) ?? ""),
  );
  const blocks: ExtractedBlock[] = rawBlocks.map((raw, order) => {
    const block = object(raw);
    const kind = blockKind(string(block.type) ?? "paragraph");
    const rawContent =
      string(block.markdown) ??
      string(block.content) ??
      string(block.text) ??
      string(object(block.content).text) ??
      "";
    const content = kind === "equation" || kind === "code" ? rawContent : inlineMathDollars(rawContent);
    const bboxValue = object(block.bbox ?? block.bounding_box);
    const listItems = Array.isArray(block.items)
      ? block.items
          .map((item) => string(item) ?? string(object(item).text) ?? string(object(item).content) ?? "")
          .filter(Boolean)
          .map(inlineMathDollars)
      : [];
    const bbox =
      Object.keys(bboxValue).length > 0
        ? {
            x: number(bboxValue.x) ?? number(bboxValue.left) ?? 0,
            y: number(bboxValue.y) ?? number(bboxValue.top) ?? 0,
            width:
              number(bboxValue.width) ??
              Math.max(0, (number(bboxValue.right) ?? 0) - (number(bboxValue.left) ?? 0)),
            height:
              number(bboxValue.height) ??
              Math.max(0, (number(bboxValue.bottom) ?? 0) - (number(bboxValue.top) ?? 0)),
          }
        : undefined;
    return {
      id: string(block.id) ?? `p${pageNumber}-ocr-${order}`,
      kind,
      order,
      text: ["paragraph", "heading", "caption", "code"].includes(kind)
        ? content
        : undefined,
      items: kind === "list"
        ? (listItems.length ? listItems : content.split("\n")
            .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
            .filter(Boolean))
        : undefined,
      markdown: content,
      html: kind === "table" ? content : undefined,
      table: kind === "table" ? tableShape(content) : undefined,
      latex: kind === "equation" ? cleanLatex(content) : undefined,
      // The block carries no level of its own; its markdown does ("# Chapter",
      // "## Section"). Without this every heading in a book came out the same size.
      level:
        kind === "heading"
          ? number(block.level) != null
            ? (Math.max(1, Math.min(3, number(block.level)!)) as 1 | 2 | 3)
            : (markdownHeadingLevel(content) ?? 2)
          : undefined,
      bbox,
      confidence:
        number(block.confidence) ??
        number(object(block.confidence).score) ??
        number(page.confidence),
    };
  });

  const images = Array.isArray(page.images) ? page.images : [];
  for (const rawImage of images) {
    const image = object(rawImage);
    const id = string(image.id) ?? string(image.image_id) ?? `image-${blocks.length}`;
    const base64 = string(image.image_base64) ?? string(image.base64);
    if (!base64) continue;
    const mime = string(image.mime_type) ?? "image/png";
    const extractedImage = {
      id,
      mime,
      dataUrl: base64.startsWith("data:") ? base64 : `data:${mime};base64,${base64}`,
      alt: string(image.alt_text) ?? string(image.caption) ?? `Figure on page ${pageNumber}`,
      width: number(image.width),
      height: number(image.height),
      region: imageRegion(image, number(dimensions.width), number(dimensions.height)),
    };
    const existing = blocks.find(
      (block) =>
        block.kind === "image" &&
        (block.id === id || block.id.endsWith(`-${id}`) || block.markdown?.includes(id)),
    );
    if (existing) {
      existing.image = extractedImage;
      existing.markdown = `![${extractedImage.alt}](${id})`;
    } else {
      blocks.push({
        id: `p${pageNumber}-${id}`,
        kind: "image",
        order: blocks.length,
        image: extractedImage,
        markdown: `![${extractedImage.alt}](${id})`,
      });
    }
  }

  const tables = Array.isArray(page.tables) ? page.tables : [];
  for (const rawTable of tables) {
    const table = object(rawTable);
    const id = string(table.id) ?? `table-${blocks.length}`;
    const rawHtml = string(table.html) ?? string(table.content);
    if (!rawHtml) continue;
    // Maths in a cell reads like maths anywhere else on the page.
    const html = inlineMathDollars(rawHtml);
    // OCR 4.1 may provide the same HTML in both blocks and tables, using
    // different IDs. Keep one copy in the editor and generation source.
    if (blocks.some((block) => block.kind === "table" &&
      (block.id === id || block.html?.trim() === html.trim()))) continue;
    blocks.push({
      id,
      kind: "table",
      order: blocks.length,
      html,
      table: tableShape(html),
      markdown: html,
      confidence: number(table.confidence),
    });
  }

  // Pictures alone are not the page's blocks: with no text blocks from the
  // service, the text is read from its markdown and the pictures follow it.
  const hasTextBlocks = blocks.some((block) => block.kind !== "image");
  const parsedBlocks = hasTextBlocks ? blocks : blocksInMarkdownOrder(markdown, blocks, pageNumber);
  const resolvedBlocks = parsedBlocks.filter(
    (block) =>
      !(["paragraph", "caption"].includes(block.kind) && isOcrCommentary(block.text ?? block.markdown ?? "")),
  );
  const inspection = inspections.get(pageNumber);
  return {
    pageNumber,
    width: number(dimensions.width) ?? number(page.width) ?? 0,
    height: number(dimensions.height) ?? number(page.height) ?? 0,
    provider: "mistral-ocr",
    qualityScore:
      number(page.confidence) ??
      number(object(page.confidence).score) ??
      Math.max(0.75, inspection?.qualityScore ?? 0.75),
    blocks: resolvedBlocks,
    markdown:
      (markdown
        ? markdown
            .split(/\n{2,}/)
            .filter((part) => !isOcrCommentary(part))
            .join("\n\n")
        : "") || resolvedBlocks.map((block) => block.markdown ?? block.text ?? "").join("\n\n"),
    inspection,
  };
}

async function requestWithRetry(
  url: string,
  init: RequestInit,
  retries: number,
): Promise<Response> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(OCR_REQUEST_TIMEOUT_MS) });
      if (response.ok) return response;
      const body = await response.text();
      if (response.status !== 429 && response.status < 500) {
        throw new NonRetryableOcrError(
          `Mistral OCR failed (${response.status}): ${body.slice(0, 300)}`,
        );
      }
      lastError = new Error(`Mistral OCR unavailable (${response.status})`);
      if (attempt < retries) {
        // A missing Retry-After reads as null, and Number(null) is 0: every
        // retry of a rate-limited batch used to go out at once.
        const header = response.headers.get("retry-after");
        const retryAfter = header ? Number(header) : Number.NaN;
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter, MAX_RETRY_AFTER_SECONDS) * 1000
              : 750 * 2 ** attempt,
          ),
        );
      }
    } catch (error) {
      if (error instanceof NonRetryableOcrError) throw error;
      lastError = new Error(describeFetchError(error));
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, 750 * 2 ** attempt));
      }
    }
  }
  throw lastError ?? new Error("Mistral OCR request failed");
}

export async function extractMistralPages(input: {
  documentUrl: string;
  pageNumbers: number[];
  inspections: PdfPageInspection[];
  apiKey: string;
  model?: string;
  retries?: number;
  /**
   * A data URL of a PDF holding exactly `pageNumbers`, in order (see
   * pdfSubsetDataUrl). When given, it is sent instead of `documentUrl`, and
   * its page indexes are mapped back to the original page numbers.
   */
  subsetDocument?: string;
}): Promise<ExtractedPage[]> {
  if (!input.pageNumbers.length) return [];
  const response = await requestWithRetry(
    "https://api.mistral.ai/v1/ocr",
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: input.model ?? DEFAULT_MODEL,
        document: { type: "document_url", document_url: input.subsetDocument ?? input.documentUrl },
        pages: input.subsetDocument
          ? input.pageNumbers.map((_, index) => index)
          : input.pageNumbers.map((page) => page - 1),
        include_blocks: true,
        confidence_scores_granularity: "block",
        include_image_base64: true,
        table_format: "html",
        extract_header: true,
        extract_footer: true,
      }),
    },
    input.retries ?? 3,
  );
  const payload = object(await response.json());
  const pages = Array.isArray(payload.pages) ? payload.pages : [];
  const inspections = new Map(input.inspections.map((item) => [item.pageNumber, item]));
  const pageNumberForIndex = input.subsetDocument
    ? (index: number) => input.pageNumbers[index]
    : undefined;
  return pages.map((page) => parseMistralPage(page, inspections, pageNumberForIndex));
}
