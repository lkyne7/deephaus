import { z } from "zod";
import { cardMediaSnippet, extractCardMediaUrls, parseCardContent } from "./card-content.js";
import { MAX_CLOZE_DELETIONS } from "./schemas.js";

export const OCCLUSION_ORD_MIN = 1;
export const OCCLUSION_ORD_MAX = MAX_CLOZE_DELETIONS;

export const occlusionRectSchema = z.object({
  id: z.string().min(1),
  /** Normalized 0–1, relative to image width */
  x: z.number().min(0).max(1),
  /** Normalized 0–1, relative to image height */
  y: z.number().min(0).max(1),
  width: z.number().min(0.01).max(1),
  height: z.number().min(0.01).max(1),
  /**
   * The answer: the text under the mask. Shown on the answer side, searchable
   * and exported to Anki. Never drawn on the mask while asking.
   */
  label: z.string().optional(),
  /** An optional clue, the only text ever drawn on a mask while asking. */
  hint: z.string().optional(),
  /** When false, rect is saved but not included in study queue */
  enabled: z.boolean().optional(),
  /**
   * Cloze group (1–9), like {{c1::}} / {{c2::}}. Regions sharing an ord are one study
   * card; different ords are separate cards in the queue.
   */
  ord: z.number().int().min(OCCLUSION_ORD_MIN).max(OCCLUSION_ORD_MAX).optional(),
});

export type OcclusionRect = z.infer<typeof occlusionRectSchema>;

/**
 * How a card shows the other regions while one is being asked, as in Anki:
 * "hide-all" masks every region and asks one (Anki's "Hide All, Guess One");
 * "hide-one" masks only the asked region and leaves the rest readable.
 */
export const OCCLUSION_MODES = ["hide-all", "hide-one"] as const;
export type OcclusionMode = (typeof OCCLUSION_MODES)[number];

export const imageOcclusionDataSchema = z.object({
  imageUrl: z.string().url(),
  rects: z.array(occlusionRectSchema),
  /** Omitted means "hide-all", Anki's default. */
  mode: z.enum(OCCLUSION_MODES).optional(),
});

export type ImageOcclusionData = z.infer<typeof imageOcclusionDataSchema>;

export function createOcclusionRectId(): string {
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function occlusionRectOrd(rect: OcclusionRect): number {
  const n = rect.ord ?? OCCLUSION_ORD_MIN;
  return Math.min(Math.max(n, OCCLUSION_ORD_MIN), OCCLUSION_ORD_MAX);
}

export function normalizeOcclusionRect(rect: OcclusionRect): OcclusionRect {
  const x = clamp01(rect.x);
  const y = clamp01(rect.y);
  const width = clamp01(Math.min(rect.width, 1 - x));
  const height = clamp01(Math.min(rect.height, 1 - y));
  return {
    ...rect,
    x,
    y,
    width: Math.max(width, 0.01),
    height: Math.max(height, 0.01),
    enabled: rect.enabled !== false,
    ord: occlusionRectOrd(rect),
  };
}

export function occlusionMode(data: Pick<ImageOcclusionData, "mode">): OcclusionMode {
  return data.mode ?? "hide-all";
}

/**
 * Give each detected region its own group (C1–C9) so every label becomes its
 * own study card. An image holds at most 9 groups, so with more than 9 regions
 * neighbours in reading order share a group (26 labels become 9 cards of 2–3
 * labels) instead of any label being dropped.
 */
export function assignOcclusionOrdinals(rects: OcclusionRect[]): OcclusionRect[] {
  const ordered = sortOcclusionRectsForReading(rects);
  const groups = Math.min(ordered.length, OCCLUSION_ORD_MAX);
  return ordered.map((rect, index) =>
    normalizeOcclusionRect({
      ...rect,
      ord: OCCLUSION_ORD_MIN + Math.floor((index * groups) / ordered.length),
      enabled: true,
    }),
  );
}

/**
 * Reading order for regions: top to bottom, then left to right, treating boxes
 * whose vertical centres are within half a box height as one row.
 */
export function sortOcclusionRectsForReading<T extends Pick<OcclusionRect, "x" | "y" | "height">>(rects: T[]): T[] {
  return [...rects].sort((a, b) => {
    const rowTolerance = Math.min(a.height, b.height) / 2;
    const ay = a.y + a.height / 2;
    const by = b.y + b.height / 2;
    if (Math.abs(ay - by) > rowTolerance) return ay - by;
    return a.x - b.x;
  });
}

/** Anki's number format for occlusion shapes: 4 decimals, no leading zero (".2457"). */
function ankiFraction(value: number): string {
  const clamped = Math.min(1, Math.max(0, value));
  if (clamped === 0) return "0";
  if (clamped === 1) return "1";
  return clamped.toFixed(4).replace(/^0+|0+$/g, "").replace(/\.$/, "") || "0";
}

/**
 * The Occlusion field of an Anki Image Occlusion note (Anki 23.10+): one
 * `{{cN::image-occlusion:rect:left=…:top=…:width=…:height=…}}` per enabled
 * region, in fractions of the image, with `oi=1` when every region is masked.
 * Regions sharing a group share one card, like Anki's grouped shapes.
 */
export function occlusionToAnkiCloze(data: ImageOcclusionData): string {
  const hideAll = occlusionMode(data) === "hide-all";
  return enabledOcclusionRects(data)
    .map(normalizeOcclusionRect)
    .map((rect) => {
      const parts = [
        `left=${ankiFraction(rect.x)}`,
        `top=${ankiFraction(rect.y)}`,
        `width=${ankiFraction(rect.width)}`,
        `height=${ankiFraction(rect.height)}`,
      ];
      if (hideAll) parts.push("oi=1");
      return `{{c${occlusionRectOrd(rect)}::image-occlusion:rect:${parts.join(":")}}}<br>`;
    })
    .join("");
}

/**
 * Regions from an Anki Image Occlusion field. Rects, ellipses and polygons
 * become boxes (an ellipse or polygon by its bounding box); text shapes and
 * groups above C9 are skipped. Values may be fractions (Anki 23.10.1+) or
 * percentages (23.10).
 */
export function occlusionFromAnkiCloze(text: string): { rects: OcclusionRect[]; mode: OcclusionMode } {
  const rects: OcclusionRect[] = [];
  let anyHideAll = false;
  let anyShape = false;
  const pattern = /\{\{c(\d+)::image-occlusion:(rect|ellipse|polygon)((?:\\.|[^}])*)\}\}/g;
  for (const match of text.matchAll(pattern)) {
    const ord = Number(match[1]);
    const kind = match[2]!;
    const props = new Map<string, string>();
    for (const part of match[3]!.split(/(?<!\\):/).slice(1)) {
      const eq = part.indexOf("=");
      if (eq > 0) props.set(part.slice(0, eq), part.slice(eq + 1).replace(/\\(.)/g, "$1"));
    }
    anyShape = true;
    if (props.get("oi") === "1") anyHideAll = true;
    if (ord < OCCLUSION_ORD_MIN || ord > OCCLUSION_ORD_MAX) continue;
    const num = (key: string) => Number.parseFloat(props.get(key) ?? "");
    let box: { x: number; y: number; width: number; height: number } | null = null;
    if (kind === "rect") {
      box = { x: num("left"), y: num("top"), width: num("width"), height: num("height") };
    } else if (kind === "ellipse") {
      box = { x: num("left"), y: num("top"), width: num("rx") * 2, height: num("ry") * 2 };
    } else {
      const points = (props.get("points") ?? "")
        .trim()
        .split(/\s+/)
        .map((pair) => pair.split(",").map(Number.parseFloat))
        .filter((pair) => pair.length === 2 && pair.every(Number.isFinite));
      if (points.length >= 3) {
        const xs = points.map((p) => p[0]!);
        const ys = points.map((p) => p[1]!);
        box = { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
      }
    }
    if (!box || ![box.x, box.y, box.width, box.height].every(Number.isFinite)) continue;
    // Anki 23.10 stored percentages; later versions store fractions.
    const scale = Math.max(box.x + box.width, box.y + box.height) > 1.5 ? 100 : 1;
    rects.push(
      normalizeOcclusionRect({
        id: createOcclusionRectId(),
        x: box.x / scale,
        y: box.y / scale,
        width: Math.max(box.width / scale, 0.01),
        height: Math.max(box.height / scale, 0.01),
        ord,
        enabled: true,
      }),
    );
  }
  return { rects, mode: anyShape && !anyHideAll ? "hide-one" : "hide-all" };
}

export function parseImageOcclusionData(raw: unknown): ImageOcclusionData | null {
  if (!raw) return null;
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    const parsed = imageOcclusionDataSchema.safeParse(value);
    if (!parsed.success) return null;
    return {
      ...parsed.data,
      rects: parsed.data.rects.map(normalizeOcclusionRect),
    };
  } catch {
    return null;
  }
}

export function enabledOcclusionRects(data: ImageOcclusionData): OcclusionRect[] {
  return data.rects.filter((rect) => rect.enabled !== false);
}

export type OcclusionCardGroup = { ord: number; rects: OcclusionRect[]; label: string };

/**
 * The study cards an image makes: one per group, in group order, each with its
 * regions in reading order and their answers joined ("Aorta + Apex").
 */
export function occlusionCardGroups(data: Pick<ImageOcclusionData, "rects">): OcclusionCardGroup[] {
  const byOrd = new Map<number, OcclusionRect[]>();
  for (const rect of data.rects) {
    if (rect.enabled === false) continue;
    const ord = occlusionRectOrd(rect);
    byOrd.set(ord, [...(byOrd.get(ord) ?? []), rect]);
  }
  return [...byOrd.entries()]
    .sort(([a], [b]) => a - b)
    .map(([ord, rects]) => {
      const ordered = sortOcclusionRectsForReading(rects);
      const label = ordered.map((rect) => rect.label?.trim()).filter(Boolean).join(" + ");
      return { ord, rects: ordered, label };
    });
}

/** The lowest group number no region uses, or null when all 9 are taken. */
export function nextFreeOcclusionOrd(rects: OcclusionRect[], exceptId?: string): number | null {
  const used = new Set(rects.filter((rect) => rect.id !== exceptId && rect.enabled !== false).map(occlusionRectOrd));
  for (let ord = OCCLUSION_ORD_MIN; ord <= OCCLUSION_ORD_MAX; ord += 1) {
    if (!used.has(ord)) return ord;
  }
  return null;
}

/** Unique cloze ords (1–9) used by enabled regions — drives the study queue. */
export function occlusionOrdinals(data: ImageOcclusionData): number[] {
  const ords = new Set<number>();
  for (const rect of enabledOcclusionRects(data)) {
    ords.add(occlusionRectOrd(rect));
  }
  return [...ords].sort((a, b) => a - b);
}

export function occlusionOrdLabel(ord: number): string {
  return `C${ord}`;
}

/** Extract the first image URL found across any card field strings. */
export function imageUrlFromCardFields(
  ...fields: Array<string | null | undefined>
): string | null {
  const urls = extractCardMediaUrls(...fields);
  return urls[0] ?? null;
}

export type OcclusionConversionSource = {
  type: "basic" | "cloze" | "image-occlusion";
  front?: string | null;
  back?: string | null;
  cloze_text?: string | null;
  extra?: string | null;
  occlusion_data?: unknown;
};

/** Image on the card front field only (basic front or cloze text). */
export function imageUrlOnCardFront(source: OcclusionConversionSource): string | null {
  if (source.type === "cloze") {
    return imageUrlFromCardFields(source.cloze_text);
  }
  if (source.type === "image-occlusion") {
    const parsed = parseImageOcclusionData(source.occlusion_data);
    return parsed?.imageUrl ?? imageUrlFromCardFields(source.front);
  }
  return imageUrlFromCardFields(source.front);
}

/**
 * Find an image to set up occlusion regions on a card (basic front, cloze text,
 * or an existing occlusion image). Used by the auto-detect route.
 */
export function imageUrlForOcclusionSetup(source: OcclusionConversionSource): string | null {
  return imageUrlOnCardFront(source);
}

export function buildOcclusionCardFront(imageUrl: string, header?: string | null): string {
  const image = cardMediaSnippet(imageUrl, "image");
  const text = header?.trim();
  return text ? `${text}\n\n${image}` : image;
}

export function mergeOcclusionIntoCard(
  imageUrl: string,
  data: ImageOcclusionData,
  header?: string | null,
): { front: string; occlusion_data: ImageOcclusionData } {
  return {
    front: buildOcclusionCardFront(imageUrl, header),
    occlusion_data: { ...data, imageUrl },
  };
}

/** The card's title text: its front with the image markdown removed. */
export function occlusionHeaderFromFront(front: string | null | undefined): string {
  return (front ?? "").replace(/!\[[^\]]*\]\([^)]+\)/g, "").trim();
}

/** Strip image markdown for list previews. */
export function occlusionCardPreviewText(
  front: string | null | undefined,
  back: string | null | undefined,
): string {
  const segments = parseCardContent(front ?? "");
  const textParts = segments
    .filter((s) => s.type === "text")
    .map((s) => s.value.trim())
    .filter(Boolean);
  const label = textParts.join(" ") || back?.trim() || "[Image occlusion]";
  return label;
}
