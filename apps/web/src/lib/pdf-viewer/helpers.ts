import type { SourceType } from "@deephaus/shared";

/**
 * The parts of the source viewer that are plain arithmetic and text handling,
 * kept apart from the page so they can be tested without a browser.
 */

export type Box = { left: number; top: number; width: number; height: number };

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
const ZOOM_STOPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

/** The next zoom stop above or below `scale`, for the plus and minus buttons. */
export function stepZoom(scale: number, direction: 1 | -1): number {
  const current = Math.round(scale * 100) / 100;
  if (direction > 0) return ZOOM_STOPS.find((stop) => stop > current + 0.005) ?? MAX_ZOOM;
  return [...ZOOM_STOPS].reverse().find((stop) => stop < current - 0.005) ?? MIN_ZOOM;
}

export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
}

/** The page a typed number means, or null when it isn't a page of this document. */
export function parsePageInput(text: string, pages: number): number | null {
  const match = text.trim().match(/^\d{1,6}$/);
  if (!match) return null;
  const page = Number(match[0]);
  return page >= 1 && page <= pages ? page : null;
}

/**
 * Text taken off a page, tidied for a prompt: a word split over two lines with
 * a hyphen is joined again, and line breaks and runs of spaces become one space.
 */
export function cleanSelectedText(raw: string): string {
  return raw
    .replace(/­/g, "")
    .replace(/(\p{L})[-‐]\s*\n\s*(\p{Ll})/gu, "$1$2")
    // Before a capital the hyphen is part of the name ("Acetyl-CoA"), so it stays.
    .replace(/(\p{L})([-‐])\s*\n\s*(\p{Lu})/gu, "$1$2$3")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The reference a card made from this page carries, written the way generated
 * cards write theirs ("PDF::Page3", "Slides::Page3"), so the two can be matched.
 */
export function pageSourceRef(sourceType: SourceType, page: number): string {
  const prefix = sourceType === "pptx" ? "Slides" : sourceType === "docx" ? "Document" : "PDF";
  return `${prefix}::Page${page}`;
}

/** The box two corners span, kept inside `bounds`. */
export function boxBetween(
  a: { x: number; y: number },
  b: { x: number; y: number },
  bounds: Box,
): Box {
  const clampX = (x: number) => Math.min(bounds.left + bounds.width, Math.max(bounds.left, x));
  const clampY = (y: number) => Math.min(bounds.top + bounds.height, Math.max(bounds.top, y));
  const x1 = clampX(Math.min(a.x, b.x));
  const x2 = clampX(Math.max(a.x, b.x));
  const y1 = clampY(Math.min(a.y, b.y));
  const y2 = clampY(Math.max(a.y, b.y));
  return { left: x1, top: y1, width: x2 - x1, height: y2 - y1 };
}

/**
 * The text whose pieces sit inside `area`, in reading order as the page gives
 * it. A piece counts when its middle is inside the area, so a line the drag
 * only brushed is left out. Pieces on a new line are joined with a line break.
 */
export function textInsideBox(pieces: readonly { text: string; box: Box }[], area: Box): string {
  const lines: string[] = [];
  let lineMiddle: number | null = null;
  for (const piece of pieces) {
    if (!piece.text.trim()) continue;
    const middleX = piece.box.left + piece.box.width / 2;
    const middleY = piece.box.top + piece.box.height / 2;
    if (middleX < area.left || middleX > area.left + area.width) continue;
    if (middleY < area.top || middleY > area.top + area.height) continue;
    const sameLine = lineMiddle !== null && Math.abs(middleY - lineMiddle) < Math.max(2, piece.box.height / 2);
    if (sameLine) lines[lines.length - 1] += ` ${piece.text}`;
    else lines.push(piece.text);
    lineMiddle = middleY;
  }
  return cleanSelectedText(lines.join("\n"));
}

/**
 * How much to enlarge a page when cutting a figure out of it: enough that the
 * longest side of the cut-out is about `target` pixels, without drawing a page
 * so large the browser refuses the canvas.
 */
export function cropRenderScale(
  page: { width: number; height: number },
  crop: { width: number; height: number },
  target = 1600,
  maxPagePixels = 16_000_000,
): number {
  const longest = Math.max(crop.width, crop.height, 1);
  const wanted = Math.min(4, Math.max(1.5, target / longest));
  const ceiling = Math.sqrt(maxPagePixels / Math.max(1, page.width * page.height));
  return Math.max(0.5, Math.min(wanted, ceiling));
}

/** Where a floating menu goes: centred on `anchor`, above it when there is room, kept inside `frame`. */
export function placeMenu(
  anchor: Box,
  menu: { width: number; height: number },
  frame: Box,
  gap = 8,
): { left: number; top: number; above: boolean } {
  const centred = anchor.left + anchor.width / 2 - menu.width / 2;
  const left = Math.max(frame.left + gap, Math.min(centred, frame.left + frame.width - menu.width - gap));
  const above = anchor.top - menu.height - gap >= frame.top;
  const top = above ? anchor.top - menu.height - gap : anchor.top + anchor.height + gap;
  return { left, top, above };
}
