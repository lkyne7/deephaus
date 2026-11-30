import os from "node:os";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { imageSize } from "image-size";
import { createWorker, PSM } from "tesseract.js";
import { createOcclusionRectId, type OcclusionRect } from "@deephaus/shared";

/**
 * OCR-based occlusion detection.
 *
 * General vision models (gpt-4o, etc.) recognise label text well but place
 * bounding boxes imprecisely. For image-occlusion the regions ARE text, so an
 * OCR engine — which reports pixel-exact word boxes — gives boxes that land
 * directly on the labels. We detect at the word level using sparse-text page
 * segmentation (best for scattered diagram labels), merge adjacent words on the
 * same line into multi-word labels (e.g. "Left ventricle"), and let the user
 * curate which become study cards in the editor.
 */

// Minimal shape of the Tesseract page tree we traverse (kept local so we don't
// depend on exact tesseract.js type exports across versions).
type OcrBBox = { x0: number; y0: number; x1: number; y1: number };
type OcrWord = { text?: string; confidence?: number; bbox?: OcrBBox };
type OcrLine = { words?: OcrWord[] };
type OcrParagraph = { lines?: OcrLine[] };
type OcrBlock = { paragraphs?: OcrParagraph[] };
type OcrPage = { blocks?: OcrBlock[] | null };

const MIN_CONFIDENCE = 70;
const MIN_LABEL_CHARS = 3;
const MIN_ALPHA_RATIO = 0.6;
const MIN_WIDTH_FRACTION = 0.02;
const MIN_HEIGHT_FRACTION = 0.006;
const MAX_WIDTH_FRACTION = 0.6;
const MAX_HEIGHT_FRACTION = 0.14;
const MAX_REGIONS = 60;
/** Cap merged phrase length so a whole caption sentence never becomes one box. */
const MAX_LABEL_WORDS = 4;

// Common words that are rarely worth turning into a recall card on their own.
const STOPWORDS = new Set([
  "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "her",
  "was", "one", "our", "out", "his", "has", "had", "may", "its", "this", "that",
  "with", "from", "into", "than", "then", "they", "them", "their", "there",
  "which", "when", "what", "your", "also", "such", "these", "those", "been",
  "were", "will", "would", "could", "should", "between", "fig", "figure",
]);

function cleanLabel(raw: string): string {
  // Trim leading/trailing punctuation (parentheses, commas, colons, etc.).
  return raw.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").trim();
}

export type QualifiedWord = { label: string; bbox: OcrBBox };

/** Keep readable, label-like words (confidence, length, mostly alphabetic). */
export function qualifyWord(word: OcrWord): QualifiedWord | null {
  const bbox = word.bbox;
  if (!bbox) return null;
  if ((word.confidence ?? 0) < MIN_CONFIDENCE) return null;

  const raw = (word.text ?? "").replace(/\s+/g, " ").trim();
  if (!raw || raw.includes("@")) return null; // emails / handles

  const label = cleanLabel(raw);
  if (label.length < MIN_LABEL_CHARS) return null;

  const alpha = (label.match(/\p{L}/gu) || []).length;
  if (alpha < label.length * MIN_ALPHA_RATIO) return null;

  return { label, bbox };
}

function unionBBox(a: OcrBBox, b: OcrBBox): OcrBBox {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  };
}

type RegionGroup = { label: string; bbox: OcrBBox; words: number };

/**
 * Merge consecutive qualifying words on one line into label phrases. Words are
 * joined when the horizontal gap between them is small relative to their height
 * (i.e. they read as one phrase), up to MAX_LABEL_WORDS.
 */
function mergeLineWords(words: QualifiedWord[]): RegionGroup[] {
  const groups: RegionGroup[] = [];
  let current: RegionGroup | null = null;

  for (const word of words) {
    const height = word.bbox.y1 - word.bbox.y0;
    const gapLimit = height * 0.9;
    if (
      current &&
      current.words < MAX_LABEL_WORDS &&
      word.bbox.x0 - current.bbox.x1 <= gapLimit
    ) {
      current.bbox = unionBBox(current.bbox, word.bbox);
      current.label = `${current.label} ${word.label}`;
      current.words += 1;
    } else {
      if (current) groups.push(current);
      current = { label: word.label, bbox: { ...word.bbox }, words: 1 };
    }
  }
  if (current) groups.push(current);
  return groups;
}

function groupToRect(
  group: RegionGroup,
  imgWidth: number,
  imgHeight: number,
): OcclusionRect | null {
  // Drop single-word regions that are just a stopword (e.g. a stray "and").
  if (group.words === 1 && STOPWORDS.has(group.label.toLowerCase())) return null;

  const width = (group.bbox.x1 - group.bbox.x0) / imgWidth;
  const height = (group.bbox.y1 - group.bbox.y0) / imgHeight;
  if (width < MIN_WIDTH_FRACTION || height < MIN_HEIGHT_FRACTION) return null;
  if (width > MAX_WIDTH_FRACTION || height > MAX_HEIGHT_FRACTION) return null;

  return {
    id: createOcclusionRectId(),
    x: group.bbox.x0 / imgWidth,
    y: group.bbox.y0 / imgHeight,
    width,
    height,
    label: group.label,
    enabled: true,
  };
}

/** `pages[0]` is the sparse-text pass; later passes catch text it skips, such as words inside boxes. */
export type OcrRun = { pages: OcrPage[]; width: number; height: number; scale: number };

/**
 * One Tesseract worker reused across images. Starting a worker costs more than
 * reading a small diagram, so callers that read many images share one.
 */
export type OcrSession = {
  /** Read an image, enlarging small glyphs first. Boxes come back in `width`×`height` pixels. */
  run(image: Buffer, passes?: PSM[], maxSide?: number): Promise<OcrRun | null>;
  close(): Promise<void>;
};

export async function createOcrSession(): Promise<OcrSession> {
  const worker = await createWorker("eng", undefined, { cachePath: os.tmpdir() });
  return {
    async run(image, passes = [PSM.SPARSE_TEXT], maxSide = 2400) {
      const dims = imageSize(image);
      const imgWidth = dims.width ?? 0;
      const imgHeight = dims.height ?? 0;
      if (!imgWidth || !imgHeight) return null;

      // Enlarge small glyphs before recognition, bounded to limit memory use.
      const scale = Math.min(2, maxSide / Math.max(imgWidth, imgHeight));
      let ocrImage = image;
      let ocrWidth = imgWidth;
      let ocrHeight = imgHeight;
      if (scale > 1) {
        ocrWidth = Math.round(imgWidth * scale);
        ocrHeight = Math.round(imgHeight * scale);
        const canvas = createCanvas(ocrWidth, ocrHeight);
        const context = canvas.getContext("2d");
        context.fillStyle = "white";
        context.fillRect(0, 0, ocrWidth, ocrHeight);
        context.drawImage(await loadImage(image), 0, 0, ocrWidth, ocrHeight);
        ocrImage = canvas.toBuffer("image/png");
      }

      // Sparse-text mode finds scattered labels (e.g. anatomy callouts) without
      // forcing them into full-width column lines.
      const pages: OcrPage[] = [];
      for (const mode of passes) {
        await worker.setParameters({ tessedit_pageseg_mode: mode });
        const { data } = await worker.recognize(ocrImage, {}, { blocks: true });
        pages.push(data as unknown as OcrPage);
      }
      return { pages, width: ocrWidth, height: ocrHeight, scale: Math.max(scale, 1) };
    },
    async close() {
      await worker.terminate();
    },
  };
}

/** Run Tesseract once on an image with a worker of its own. */
async function runOcr(image: Buffer, passes: PSM[] = [PSM.SPARSE_TEXT]): Promise<OcrRun | null> {
  const session = await createOcrSession();
  try {
    return await session.run(image, passes);
  } finally {
    await session.close();
  }
}

export type OcrWordBox = {
  id: string;
  text: string;
  confidence: number;
  /** OCR line number; words on one line share it. */
  line: number;
  /** Box in the original image's pixels. */
  box: { x0: number; y0: number; x1: number; y1: number };
};

export type OcrWordsResult = { width: number; height: number; words: OcrWordBox[] };

/** True when an OCR box (in enlarged pixels) mostly overlaps a word already kept (in original pixels). */
function overlapsMostly(seen: OcrWordBox["box"], bbox: OcrBBox, scale: number): boolean {
  const b = { x0: bbox.x0 / scale, y0: bbox.y0 / scale, x1: bbox.x1 / scale, y1: bbox.y1 / scale };
  const w = Math.min(seen.x1, b.x1) - Math.max(seen.x0, b.x0);
  const h = Math.min(seen.y1, b.y1) - Math.max(seen.y0, b.y0);
  if (w <= 0 || h <= 0) return false;
  const smaller = Math.min((seen.x1 - seen.x0) * (seen.y1 - seen.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
  return (w * h) / Math.max(smaller, 1) > 0.5;
}

/** Below this confidence a "word" is almost always a line, an arrowhead or a smudge. */
const MIN_WORD_CONFIDENCE = 35;
const MAX_WORDS = 400;

/**
 * Every readable word with its pixel box, for the occlusion model to choose
 * labels from. Filtering is light on purpose: the model decides what is a label.
 */
export async function recognizeOcrWords(image: Buffer): Promise<OcrWordsResult | null> {
  // Sparse text finds scattered callouts; automatic layout finds words inside
  // boxes and shapes that sparse mode skips. Each costs about 0.2 s.
  const run = await runOcr(image, [PSM.SPARSE_TEXT, PSM.AUTO]);
  if (!run) return null;
  const words: OcrWordBox[] = [];
  let line = 0;
  for (const page of run.pages) for (const block of page.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const ocrLine of paragraph.lines ?? []) {
        line += 1;
        for (const word of ocrLine.words ?? []) {
          const text = (word.text ?? "").replace(/\s+/g, " ").trim();
          if (!word.bbox || !text || !/[\p{L}\p{N}]/u.test(text)) continue;
          if ((word.confidence ?? 0) < MIN_WORD_CONFIDENCE) continue;
          // A later pass only adds words the earlier ones did not already find.
          if (words.some((seen) => overlapsMostly(seen.box, word.bbox!, run.scale))) continue;
          words.push({
            id: `w${words.length + 1}`,
            text,
            confidence: Math.round(word.confidence ?? 0),
            line,
            box: {
              x0: word.bbox.x0 / run.scale,
              y0: word.bbox.y0 / run.scale,
              x1: word.bbox.x1 / run.scale,
              y1: word.bbox.y1 / run.scale,
            },
          });
          if (words.length >= MAX_WORDS) break;
        }
      }
    }
  }
  return { width: Math.round(run.width / run.scale), height: Math.round(run.height / run.scale), words };
}

/**
 * Label-like text regions from OCR alone, by heuristics. Used when no
 * occlusion model is configured, or when the model call fails.
 */
export async function detectOcclusionRectsByOcr(image: Buffer): Promise<OcclusionRect[]> {
  const run = await runOcr(image);
  return run ? heuristicRects(run) : [];
}

/** Label-like regions in an OCR run's first pass. */
export function heuristicRects(run: OcrRun): OcclusionRect[] {
  const rects: OcclusionRect[] = [];
  for (const block of run.pages[0]?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const qualified = (line.words ?? [])
          .map(qualifyWord)
          .filter((w): w is QualifiedWord => w !== null);
        for (const group of mergeLineWords(qualified)) {
          const rect = groupToRect(group, run.width, run.height);
          if (rect) rects.push(rect);
          if (rects.length >= MAX_REGIONS) return rects;
        }
      }
    }
  }
  return rects;
}
