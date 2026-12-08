import { isProseDespiteVectors } from "./inspect.js";
import { loadCanvasRuntime, loadPdfjsRuntime } from "./runtime.js";
import type {
  ExtractedBlock,
  ExtractedPage,
  ExtractionProvider,
  PdfPageInspection,
} from "./types.js";

type PositionedText = {
  text: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  bold: boolean;
  italic: boolean;
};

export type TextLine = {
  text: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  /** Every word on the line is bold. */
  bold?: boolean;
  runs: Array<{ text: string; bold?: boolean; italic?: boolean }>;
};

function median(values: number[]): number {
  if (!values.length) return 12;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 12;
}

function buildLines(items: PositionedText[]): TextLine[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: PositionedText[][] = [];
  for (const item of sorted) {
    const line = lines.find((candidate) => Math.abs(candidate[0]!.y - item.y) <= 3);
    if (line) line.push(item);
    else lines.push([item]);
  }
  return lines.map((line) => {
    line.sort((a, b) => a.x - b.x);
    const runs = line.map((item, index) => {
      if (!index) {
        return {
          text: item.text,
          ...(item.bold ? { bold: true } : {}),
          ...(item.italic ? { italic: true } : {}),
        };
      }
      const previous = line[index - 1]!;
      const gap = item.x - (previous.x + previous.width);
      return {
        text: `${gap > Math.max(2, item.fontSize * 0.15) ? " " : ""}${item.text}`,
        ...(item.bold ? { bold: true } : {}),
        ...(item.italic ? { italic: true } : {}),
      };
    });
    const text = runs.map((run) => run.text).join("").trim();
    const worded = line.filter((item) => item.text.trim());
    return {
      text,
      x: line[0]!.x,
      y: line[0]!.y,
      width: Math.max(...line.map((item) => item.x + item.width)) - line[0]!.x,
      fontSize: median(line.map((item) => item.fontSize)),
      bold: worded.length > 0 && worded.every((item) => item.bold),
      runs,
    };
  });
}

const LIST_ITEM = /^(?:[-•▪◦]|\d+[.)])\s+/;
/** A bold line longer than this is emphasised prose, not a heading. */
const MAX_HEADING_CHARS = 120;

function percentile(values: number[], share: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!;
}

/**
 * Lines grouped into paragraphs. A wide gap starts a new one, and so do the
 * signs a tightly set book gives instead of a gap: a change of size, a bold
 * heading line above body text, a line that moves in or out after the first
 * (a first-line or hanging indent), and a line that follows one ending its
 * sentence well short of the right edge. Without those, a page set with no
 * space between paragraphs came out as one block with its headings inside.
 */
export function lineGroups(lines: TextLine[]): TextLine[][] {
  const worded = lines.filter((line) => line.text);
  const left = percentile(worded.map((line) => line.x), 0.1);
  const right = percentile(worded.map((line) => line.x + line.width), 0.9);
  const textWidth = Math.max(1, right - left);
  const groups: TextLine[][] = [];
  for (const line of worded) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    if (!group || !previous) {
      groups.push([line]);
      continue;
    }
    const size = Math.max(previous.fontSize, line.fontSize);
    const gap = previous.y - line.y;
    const wideGap = gap > size * 1.7;
    const list = LIST_ITEM.test(line.text) || LIST_ITEM.test(previous.text);
    const sizeChanged = Math.abs(previous.fontSize - line.fontSize) > size * 0.12;
    const headingLine =
      Boolean(previous.bold) !== Boolean(line.bold) &&
      (previous.bold ? previous.text.length : line.text.length) <= MAX_HEADING_CHARS;
    // The second line may sit left or right of the first; from the third on,
    // a line that moves is the first line of the next paragraph.
    // Lines of one paragraph start at exactly the same place, so even a
    // third-of-an-em indent is a real one.
    const indented = group.length >= 2 && Math.abs(line.x - previous.x) > Math.max(2.5, size * 0.25);
    const afterShortLine =
      previous.x + previous.width < right - textWidth * 0.18 &&
      /[.!?:]["”’)\]]?$/.test(previous.text) &&
      /^["“‘(\[]?[\p{Lu}\d]/u.test(line.text);
    if (wideGap || list || sizeChanged || headingLine || indented || afterShortLine) {
      groups.push([line]);
    } else {
      group.push(line);
    }
  }
  return groups;
}

/**
 * A paragraph's lines as one string. A word broken across a line end
 * ("inflam-" / "mation") is rejoined; nothing else is touched. Removing every
 * hyphen followed by a space also ate the ones inside a line: "7.35 - 7.45"
 * became "7.35 7.45" and "pre- and post-" became "preand post-".
 */
export function joinParagraphLines(lines: string[]): string {
  let text = "";
  for (const line of lines) {
    if (!text) text = line;
    else if (/\p{L}-$/u.test(text) && /^\p{Ll}/u.test(line)) text = `${text.slice(0, -1)}${line}`;
    else text += ` ${line}`;
  }
  return text;
}

function blocksFromLines(
  lines: TextLine[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
): ExtractedBlock[] {
  const bodySize = median(lines.map((line) => line.fontSize));
  return lineGroups(lines).map((group, order) => {
    const first = group[0]!;
    const text = joinParagraphLines(group.map((line) => line.text));
    const runs = group.flatMap((line, index) => [
      ...(index ? [{ text: " " }] : []),
      ...line.runs,
    ]);
    const bbox = {
      x: Math.max(0, first.x),
      y: Math.max(0, pageHeight - first.y - first.fontSize),
      width: Math.min(pageWidth, Math.max(...group.map((line) => line.width))),
      height: Math.max(first.fontSize, first.y - group.at(-1)!.y + first.fontSize),
    };
    if (group.every((line) => LIST_ITEM.test(line.text))) {
      const items = group.map((line) => line.text.replace(LIST_ITEM, "").trim());
      return {
        id: `p${pageNumber}-b${order}`,
        kind: "list" as const,
        order,
        text: items.join("\n"),
        items,
        markdown: items.map((item) => `- ${item}`).join("\n"),
        bbox,
        confidence: 0.92,
      };
    }
    // A heading is set larger than the body, or is a short bold line of its
    // own that doesn't read as a sentence ("EPIDEMIOLOGY", "Table 10-5 ...").
    const boldHeading =
      group.length <= 2 &&
      group.every((line) => line.bold) &&
      text.length <= MAX_HEADING_CHARS &&
      /\p{L}{2}/u.test(text) &&
      !/[.!?,;]$/.test(text);
    if ((first.fontSize >= bodySize * 1.24 && text.length <= 180) || boldHeading) {
      const level = first.fontSize >= bodySize * 1.75 ? 1 : first.fontSize >= bodySize * 1.45 ? 2 : 3;
      return {
        id: `p${pageNumber}-b${order}`,
        kind: "heading" as const,
        order,
        text,
        level: level as 1 | 2 | 3,
        markdown: `${"#".repeat(level)} ${text}`,
        bbox,
        confidence: 0.9,
        runs,
      };
    }
    return {
      id: `p${pageNumber}-b${order}`,
      kind: "paragraph" as const,
      order,
      text,
      markdown: text,
      bbox,
      confidence: 0.9,
      runs,
    };
  });
}

type Matrix = [number, number, number, number, number, number];
type PdfImageObject = {
  width?: number;
  height?: number;
  kind?: number;
  data?: Uint8Array | Uint8ClampedArray;
};
type PdfPage = {
  view: number[];
  getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
  objs: { get(name: string, callback?: (value: unknown) => void): unknown };
  commonObjs: { get(name: string, callback?: (value: unknown) => void): unknown };
  getViewport(options: { scale: number; offsetX?: number; offsetY?: number }): { width: number; height: number };
  render(options: Record<string, unknown>): { promise: Promise<void> };
};

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const MIN_IMAGE_PIXELS = 110;
const MIN_DISPLAY_PT = 50;
const MAX_IMAGE_AREA = 16_000_000;
const MAX_PAGE_COVERAGE = 0.85;
const PAGE_RENDER_MAX_WIDTH = 1400;

function concat(outer: Matrix, inner: Matrix): Matrix {
  return [
    outer[0] * inner[0] + outer[2] * inner[1],
    outer[1] * inner[0] + outer[3] * inner[1],
    outer[0] * inner[2] + outer[2] * inner[3],
    outer[1] * inner[2] + outer[3] * inner[3],
    outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
    outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
  ];
}

function applyMatrix(matrix: Matrix, x: number, y: number): [number, number] {
  return [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ];
}

function imageRegion(
  matrix: Matrix,
  page: { left: number; top: number; width: number; height: number },
) {
  const corners = [
    applyMatrix(matrix, 0, 0),
    applyMatrix(matrix, 1, 0),
    applyMatrix(matrix, 0, 1),
    applyMatrix(matrix, 1, 1),
  ];
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: minX - page.left,
    y: page.top - maxY,
    width: maxX - minX,
    height: maxY - minY,
  };
}

function getPdfObject(page: PdfPage, name: string): Promise<unknown> {
  const store = name.startsWith("g_") ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 3000);
    try {
      store.get(name, (value: unknown) => {
        clearTimeout(timer);
        resolve(value);
      });
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

type OperatorList = { fnArray: number[]; argsArray: unknown[][] };

function imagePaintRefs(
  operators: OperatorList,
  ops: Record<string, number>,
): Array<{ object: string | PdfImageObject; matrix: Matrix }> {
  const refs: Array<{ object: string | PdfImageObject; matrix: Matrix }> = [];
  const stack: Matrix[] = [];
  let matrix: Matrix = [...IDENTITY];
  for (let index = 0; index < operators.fnArray.length; index += 1) {
    const fn = operators.fnArray[index];
    const args = operators.argsArray[index] ?? [];
    if (fn === ops.save) {
      stack.push([...matrix]);
    } else if (fn === ops.restore) {
      matrix = stack.pop() ?? [...IDENTITY];
    } else if (fn === ops.transform) {
      matrix = concat(matrix, args as unknown as Matrix);
    } else if (fn === ops.paintImageXObject && typeof args[0] === "string") {
      refs.push({ object: args[0], matrix: [...matrix] });
    } else if (fn === ops.paintInlineImageXObject && args[0]) {
      refs.push({ object: args[0] as PdfImageObject, matrix: [...matrix] });
    }
  }
  return refs;
}

async function imageDataUrl(image: PdfImageObject): Promise<string | null> {
  const width = image.width ?? 0;
  const height = image.height ?? 0;
  const data = image.data;
  if (!width || !height || !data || width * height > MAX_IMAGE_AREA) return null;

  const kind =
    image.kind ??
    (data.length >= width * height * 4
      ? 3
      : data.length >= width * height * 3
        ? 2
        : data.length >= Math.ceil(width / 8) * height
          ? 1
          : 0);
  const rgba = new Uint8ClampedArray(width * height * 4);
  if (kind === 3 && data.length >= width * height * 4) {
    rgba.set(data.subarray(0, width * height * 4));
  } else if (kind === 2 && data.length >= width * height * 3) {
    for (let pixel = 0, source = 0; pixel < width * height; pixel += 1, source += 3) {
      const destination = pixel * 4;
      rgba[destination] = data[source]!;
      rgba[destination + 1] = data[source + 1]!;
      rgba[destination + 2] = data[source + 2]!;
      rgba[destination + 3] = 255;
    }
  } else if (kind === 1) {
    const rowBytes = Math.ceil(width / 8);
    if (data.length < rowBytes * height) return null;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = (data[y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1 ? 255 : 0;
        const destination = (y * width + x) * 4;
        rgba[destination] = value;
        rgba[destination + 1] = value;
        rgba[destination + 2] = value;
        rgba[destination + 3] = 255;
      }
    }
  } else {
    return null;
  }

  const { createCanvas } = await loadCanvasRuntime();
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  const canvasImage = context.createImageData(width, height);
  canvasImage.data.set(rgba);
  context.putImageData(canvasImage, 0, 0);
  return `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`;
}

/** Share of sampled pixels that must differ from white for a rendered page to count as having something on it. */
const BLANK_PAGE_INK = 0.004;

function isBlankCanvas(context: { getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } }, width: number, height: number): boolean {
  const { data } = context.getImageData(0, 0, width, height);
  let sampled = 0;
  let ink = 0;
  // Every 4th pixel of every 4th row is plenty to tell an empty page.
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 4) {
      const i = (y * width + x) * 4;
      sampled += 1;
      if (765 - data[i]! - data[i + 1]! - data[i + 2]! > 90) ink += 1;
    }
  }
  return sampled === 0 || ink / sampled < BLANK_PAGE_INK;
}

async function renderPageImage(
  page: PdfPage,
  pageNumber: number,
  options: { skipBlank?: boolean } = {},
): Promise<ExtractedBlock | null> {
  const { createCanvas } = await loadCanvasRuntime();
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, PAGE_RENDER_MAX_WIDTH / base.width);
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: context,
    viewport,
  }).promise;
  if (options.skipBlank && isBlankCanvas(context, canvas.width, canvas.height)) return null;
  const id = `p${pageNumber}-render`;
  return {
    id,
    kind: "image",
    order: 0,
    image: {
      id,
      mime: "image/png",
      dataUrl: `data:image/png;base64,${canvas.toBuffer("image/png").toString("base64")}`,
      alt: `Page ${pageNumber} image`,
      width: canvas.width,
      height: canvas.height,
    },
    bbox: { x: 0, y: 0, width: base.width, height: base.height },
    markdown: `![Page ${pageNumber} image](${id})`,
  };
}

async function extractPageImages(
  page: PdfPage,
  pageNumber: number,
  inspection: PdfPageInspection | undefined,
  ops: Record<string, number>,
  operators: OperatorList,
): Promise<ExtractedBlock[]> {
  const [x0, y0, x1, y1] = page.view;
  const pageSize = {
    left: x0 ?? 0,
    top: y1 ?? 792,
    width: (x1 ?? 612) - (x0 ?? 0),
    height: (y1 ?? 792) - (y0 ?? 0),
  };
  const pageArea = Math.max(1, pageSize.width * pageSize.height);
  const blocks: ExtractedBlock[] = [];
  let sawPageImage = false;
  const refs = imagePaintRefs(operators, ops);

  for (const ref of refs) {
    const region = imageRegion(ref.matrix, pageSize);
    if (region.width < MIN_DISPLAY_PT || region.height < MIN_DISPLAY_PT) continue;
    if ((region.width * region.height) / pageArea >= MAX_PAGE_COVERAGE) {
      sawPageImage = true;
      continue;
    }
    const image =
      typeof ref.object === "string"
        ? ((await getPdfObject(page, ref.object)) as PdfImageObject | null)
        : ref.object;
    if (!image || Math.max(image.width ?? 0, image.height ?? 0) < MIN_IMAGE_PIXELS) continue;
    const dataUrl = await imageDataUrl(image);
    if (!dataUrl) continue;
    const id = `p${pageNumber}-image-${blocks.length + 1}`;
    const alt = `Figure on page ${pageNumber}`;
    blocks.push({
      id,
      kind: "image",
      order: 0,
      image: {
        id,
        mime: "image/png",
        dataUrl,
        alt,
        width: image.width,
        height: image.height,
      },
      bbox: region,
      markdown: `![${alt}](${id})`,
    });
  }

  // A page with no picture of its own is kept as a picture of the whole page
  // only when that picture says something its text doesn't: a scan, a page
  // that is nearly all drawing. A page of prose with rules and shaded boxes
  // used to get one too, which put a screenshot of the same words above them
  // on 688 pages of one textbook.
  const textChars = inspection?.textChars ?? 0;
  const vectorOps = inspection?.vectorOps ?? 0;
  const shouldRenderFallback =
    blocks.length === 0 &&
    (sawPageImage ||
      textChars < 100 ||
      (vectorOps > 1600 && !isProseDespiteVectors(textChars, vectorOps)));
  if (shouldRenderFallback) {
    const render = await renderPageImage(page, pageNumber, { skipBlank: true });
    if (render) blocks.push(render);
  }
  return blocks;
}

/**
 * Each of these pages as one picture, keyed by page number. For pages the OCR
 * service read badly as pictures: an ECG it cut into hundreds of tiles, a
 * full-page figure it returned nothing for. Blank pages are left out.
 */
export async function renderPagesAsImages(
  data: Uint8Array,
  pageNumbers: number[],
): Promise<Map<number, ExtractedBlock>> {
  const rendered = new Map<number, ExtractedBlock>();
  if (!pageNumbers.length) return rendered;
  const { pdfjs, documentOptions } = await loadPdfjsRuntime();
  const loadingTask = pdfjs.getDocument({ ...documentOptions, data: data.slice(), useSystemFonts: true });
  const document = await loadingTask.promise;
  try {
    for (const pageNumber of pageNumbers) {
      const page = await document.getPage(pageNumber);
      const block = await renderPageImage(page as unknown as PdfPage, pageNumber, { skipBlank: true });
      if (block) rendered.set(pageNumber, block);
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
  return rendered;
}

/** Longest edge of a re-cut figure, in pixels: sharp on a wide screen, still a small file. */
const FIGURE_MAX_EDGE = 1200;
/** Never enlarge past this (288 dpi); a tiny figure doesn't become a huge one. */
const FIGURE_MAX_SCALE = 4;
/** Room left around the reported box, in points, so a label on its edge isn't clipped. */
const FIGURE_PADDING = 2;

export type FigureRegion = {
  pageNumber: number;
  id: string;
  /** The picture's box as fractions of its page (0–1). */
  region: { x: number; y: number; width: number; height: number };
};

/** The key a re-cut figure is returned under. */
export function figureRegionKey(pageNumber: number, id: string): string {
  return `${pageNumber}:${id}`;
}

type RenderedFigure = { dataUrl: string; mime: string; width: number; height: number };

/**
 * Cuts figures out of the PDF itself, far sharper than the small crops an OCR
 * service hands back (about 94 dpi). Each region is drawn on a canvas of its
 * own size, so only that part of the page is painted. The document is opened
 * once, on first use. Regions that come out blank, or fail, are left out: the
 * caller keeps the crop it had.
 */
export function openFigureRenderer(data: Uint8Array): {
  render(figures: FigureRegion[]): Promise<Map<string, RenderedFigure>>;
  close(): Promise<void>;
} {
  type Opened = {
    document: { getPage(pageNumber: number): Promise<{ cleanup(): void }> };
    destroy(): Promise<void>;
    createCanvas: Awaited<ReturnType<typeof loadCanvasRuntime>>["createCanvas"];
  };
  let opened: Promise<Opened> | null = null;
  const open = () =>
    (opened ??= (async () => {
      const [{ pdfjs, documentOptions }, { createCanvas }] = await Promise.all([
        loadPdfjsRuntime(),
        loadCanvasRuntime(),
      ]);
      const loadingTask = pdfjs.getDocument({ ...documentOptions, data: data.slice(), useSystemFonts: true });
      const document = await loadingTask.promise;
      return { document, destroy: async () => void (await loadingTask.destroy()), createCanvas };
    })());

  return {
    async render(figures) {
      const rendered = new Map<string, RenderedFigure>();
      if (!figures.length) return rendered;
      const byPage = new Map<number, FigureRegion[]>();
      for (const figure of figures) {
        byPage.set(figure.pageNumber, [...(byPage.get(figure.pageNumber) ?? []), figure]);
      }
      const { document, createCanvas } = await open();
      for (const [pageNumber, pageFigures] of byPage) {
        try {
          const loaded = await document.getPage(pageNumber);
          const page = loaded as unknown as PdfPage;
          const base = page.getViewport({ scale: 1 });
          for (const figure of pageFigures) {
            const left = Math.max(0, figure.region.x * base.width - FIGURE_PADDING);
            const top = Math.max(0, figure.region.y * base.height - FIGURE_PADDING);
            const width = Math.min(base.width - left, figure.region.width * base.width + FIGURE_PADDING * 2);
            const height = Math.min(base.height - top, figure.region.height * base.height + FIGURE_PADDING * 2);
            if (width < 8 || height < 8) continue;
            const scale = Math.min(FIGURE_MAX_SCALE, FIGURE_MAX_EDGE / Math.max(width, height));
            const canvas = createCanvas(Math.ceil(width * scale), Math.ceil(height * scale));
            const context = canvas.getContext("2d");
            context.fillStyle = "#ffffff";
            context.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({
              canvas,
              canvasContext: context,
              viewport: page.getViewport({ scale, offsetX: -left * scale, offsetY: -top * scale }),
            }).promise;
            if (isBlankCanvas(context, canvas.width, canvas.height)) continue;
            rendered.set(figureRegionKey(pageNumber, figure.id), {
              dataUrl: `data:image/jpeg;base64,${canvas.toBuffer("image/jpeg", 86).toString("base64")}`,
              mime: "image/jpeg",
              width: canvas.width,
              height: canvas.height,
            });
          }
          loaded.cleanup();
        } catch {
          // This page's figures keep the crops they came with.
        }
      }
      return rendered;
    },
    async close() {
      if (!opened) return;
      const current = opened;
      opened = null;
      await current.then((value) => value.destroy()).catch(() => undefined);
    },
  };
}

/** Whether a font is bold or italic, from its real name ("Times-BoldItalic"), not pdf.js's internal id. */
function fontStyle(
  page: PdfPage,
  fontName: string,
  family: string | undefined,
  cache: Map<string, { bold: boolean; italic: boolean }>,
): { bold: boolean; italic: boolean } {
  const cached = cache.get(fontName);
  if (cached) return cached;
  let realName = "";
  try {
    // Throws while the font is still loading; the page's operator list has been read by now.
    realName = (page.commonObjs.get(fontName) as { name?: string } | null)?.name ?? "";
  } catch {
    realName = "";
  }
  const label = `${realName} ${fontName} ${family ?? ""}`;
  const style = {
    bold: /bold|black|heavy|semibold|demi/i.test(label),
    italic: /italic|oblique/i.test(label),
  };
  // An unresolved font isn't remembered, so a later item can still find its name.
  if (realName) cache.set(fontName, style);
  return style;
}

export async function extractLocalPages(
  data: Uint8Array,
  inspections: PdfPageInspection[],
  pageNumbers: number[],
  options: {
    concurrency?: number;
    provider?: ExtractionProvider;
    includeImages?: boolean;
  } = {},
): Promise<ExtractedPage[]> {
  const { pdfjs, documentOptions } = await loadPdfjsRuntime();
  const { getDocument, OPS } = pdfjs;
  // Keep the caller's buffer reusable across inspection, local extraction, and
  // fallback passes; pdfjs detaches the Uint8Array it receives.
  const loadingTask = getDocument({
    ...documentOptions,
    data: data.slice(),
    useSystemFonts: true,
  });
  const document = await loadingTask.promise;
  const inspectionByPage = new Map(inspections.map((item) => [item.pageNumber, item]));
  const results = new Map<number, ExtractedPage>();
  const queue = [...pageNumbers];
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 3, 6));

  async function worker() {
    for (;;) {
      const pageNumber = queue.shift();
      if (pageNumber == null) return;
      const page = await document.getPage(pageNumber);
      // The operator list is read first: it loads the page's fonts, whose real
      // names say which text is bold, and it is what the pictures are found in.
      const [content, operators] = await Promise.all([
        page.getTextContent(),
        page.getOperatorList() as Promise<OperatorList>,
      ]);
      const viewport = page.getViewport({ scale: 1 });
      const fontStyles = new Map<string, { bold: boolean; italic: boolean }>();
      const items: PositionedText[] = content.items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const transform = item.transform;
        const style = fontStyle(
          page as unknown as PdfPage,
          item.fontName,
          content.styles[item.fontName]?.fontFamily,
          fontStyles,
        );
        return [
          {
            text: item.str,
            x: transform[4] ?? 0,
            y: transform[5] ?? 0,
            width: item.width ?? 0,
            fontSize: Math.max(
              1,
              Math.abs(transform[0] ?? 0),
              Math.abs(transform[3] ?? 0),
            ),
            bold: style.bold,
            italic: style.italic,
          },
        ];
      });
      const blocks = blocksFromLines(
        buildLines(items),
        pageNumber,
        viewport.width,
        viewport.height,
      );
      const inspection = inspectionByPage.get(pageNumber);
      if (options.includeImages) {
        const imageBlocks = await extractPageImages(
          page as unknown as PdfPage,
          pageNumber,
          inspection,
          OPS as unknown as Record<string, number>,
          operators,
        );
        blocks.push(...imageBlocks);
        blocks.sort(
          (left, right) =>
            (left.bbox?.y ?? Number.POSITIVE_INFINITY) -
            (right.bbox?.y ?? Number.POSITIVE_INFINITY),
        );
        blocks.forEach((block, order) => {
          block.order = order;
        });
      }
      results.set(pageNumber, {
        pageNumber,
        width: viewport.width,
        height: viewport.height,
        provider: options.provider ?? "local-pdfjs",
        qualityScore: inspection?.qualityScore ?? 0.7,
        blocks,
        markdown: blocks.map((block) => block.markdown ?? block.text ?? "").join("\n\n"),
        inspection,
      });
      page.cleanup();
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  } finally {
    await loadingTask.destroy();
  }
  return pageNumbers
    .map((pageNumber) => results.get(pageNumber))
    .filter((page): page is ExtractedPage => Boolean(page));
}
