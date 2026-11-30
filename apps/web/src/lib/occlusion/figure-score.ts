import { createCanvas, loadImage } from "@napi-rs/canvas";
import { PSM } from "tesseract.js";
import { heuristicRects, qualifyWord, type OcrRun, type OcrSession } from "@/lib/occlusion/ocr";

/**
 * How labelled a picture looks, from one free OCR pass and a pixel count.
 * A labelled diagram has several short callouts spread over a drawing. A photo
 * has little or no text; a scanned page, table, index or title page has its
 * words in long lines or has nothing drawn outside its text.
 */
export type FigureScore = {
  /** Label-like regions the OCR heuristic found (short phrases of 1–4 words). */
  labels: number;
  /** Readable words in all. */
  words: number;
  /** Words sitting in lines of PROSE_LINE_WORDS or more (sentences, tables). */
  proseWords: number;
  /** Share of the picture that is drawn (not background) outside its text, 0–1. */
  drawing: number;
  /** A few label texts, for the badge's tooltip. */
  sample: string[];
  isDiagram: boolean;
};

/** Fewer labels than this is a photo with a stray word or a titled chart. */
export const MIN_DIAGRAM_LABELS = 3;
/** A line this long reads as a sentence or a table row, not a callout. */
const PROSE_LINE_WORDS = 6;
/** Share of words in long lines above which the picture is text, not a diagram. */
const MAX_PROSE_SHARE = 0.4;
/** Below this much drawing outside the text, the picture is text alone (an index, a title page). */
const MIN_DRAWING = 0.012;
/** Pictures are read at most this big: labels stay legible and a read stays well under a second. */
const SCORE_MAX_SIDE = 1600;
/** The pixel count runs on a small copy. */
const PIXEL_SIDE = 400;
/** Sum of RGB differences from the background that counts as ink. */
const INK_DISTANCE = 60;
/** Words this unsure are still text to mask out of the drawing count. */
const MASK_MIN_CONFIDENCE = 20;
const SAMPLE_LABELS = 4;

type Box = { x0: number; y0: number; x1: number; y1: number };

function wordBoxes(run: OcrRun): Box[] {
  const boxes: Box[] = [];
  for (const block of run.pages[0]?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) {
          if (word.bbox && (word.confidence ?? 0) >= MASK_MIN_CONFIDENCE) boxes.push(word.bbox);
        }
      }
    }
  }
  return boxes;
}

/**
 * Share of the picture that is ink outside the OCR word boxes. The background
 * is the most common colour along the border, so dark-background figures work.
 * Fully transparent pixels are background.
 */
export async function drawingShare(image: Buffer, run: OcrRun): Promise<number> {
  const picture = await loadImage(image);
  const ratio = PIXEL_SIDE / Math.max(picture.width, picture.height, 1);
  const width = Math.max(1, Math.round(picture.width * Math.min(ratio, 1)));
  const height = Math.max(1, Math.round(picture.height * Math.min(ratio, 1)));
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  context.drawImage(picture, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;

  const at = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!] as const;
  };
  // Background: the most common colour (quantised) on the border.
  const counts = new Map<number, { n: number; rgb: readonly [number, number, number] }>();
  const tally = (x: number, y: number) => {
    const rgb = at(x, y);
    const key = ((rgb[0] >> 4) << 8) | ((rgb[1] >> 4) << 4) | (rgb[2] >> 4);
    const entry = counts.get(key);
    if (entry) entry.n += 1;
    else counts.set(key, { n: 1, rgb });
  };
  for (let x = 0; x < width; x += 1) {
    tally(x, 0);
    tally(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    tally(0, y);
    tally(width - 1, y);
  }
  let background: readonly [number, number, number] = [255, 255, 255];
  let best = 0;
  for (const entry of counts.values()) {
    if (entry.n > best) {
      best = entry.n;
      background = entry.rgb;
    }
  }

  // Mask the text, slightly padded, in the small copy's pixels.
  const mask = new Uint8Array(width * height);
  const sx = width / run.width;
  const sy = height / run.height;
  for (const box of wordBoxes(run)) {
    const x0 = Math.max(0, Math.floor(box.x0 * sx) - 1);
    const y0 = Math.max(0, Math.floor(box.y0 * sy) - 1);
    const x1 = Math.min(width - 1, Math.ceil(box.x1 * sx) + 1);
    const y1 = Math.min(height - 1, Math.ceil(box.y1 * sy) + 1);
    for (let y = y0; y <= y1; y += 1) mask.fill(1, y * width + x0, y * width + x1 + 1);
  }

  let ink = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (mask[y * width + x]) continue;
      const [r, g, b] = at(x, y);
      if (Math.abs(r - background[0]) + Math.abs(g - background[1]) + Math.abs(b - background[2]) > INK_DISTANCE) ink += 1;
    }
  }
  return ink / (width * height);
}

export function scoreOcrRun(run: OcrRun, drawing: number): FigureScore {
  let words = 0;
  let proseWords = 0;
  for (const block of run.pages[0]?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        const count = (line.words ?? []).filter((word) => qualifyWord(word) !== null).length;
        words += count;
        if (count >= PROSE_LINE_WORDS) proseWords += count;
      }
    }
  }
  const rects = heuristicRects(run);
  const labels = rects.length;
  const isDiagram =
    labels >= MIN_DIAGRAM_LABELS && proseWords <= words * MAX_PROSE_SHARE && drawing >= MIN_DRAWING;
  const sample = [...new Set(rects.map((rect) => rect.label?.trim()).filter((label): label is string => Boolean(label)))]
    .slice(0, SAMPLE_LABELS);
  return { labels, words, proseWords, drawing: Math.round(drawing * 1000) / 1000, sample, isDiagram };
}

/** Score one picture with a shared OCR session. Returns null for an unreadable image. */
export async function scoreFigure(session: OcrSession, image: Buffer): Promise<FigureScore | null> {
  const run = await session.run(image, [PSM.SPARSE_TEXT], SCORE_MAX_SIDE);
  if (!run) return null;
  // Text-free pictures skip the pixel count: they can't be diagrams anyway.
  const drawing = heuristicRects(run).length >= MIN_DIAGRAM_LABELS ? await drawingShare(image, run) : 0;
  return scoreOcrRun(run, drawing);
}
