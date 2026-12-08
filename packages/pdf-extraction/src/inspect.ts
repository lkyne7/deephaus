import { loadPdfjsRuntime } from "./runtime.js";
import type { PdfPageInspection } from "./types.js";

export type PageTextItem = {
  str: string;
  transform: number[];
  width?: number;
  height?: number;
  fontName?: string;
  fontFamily?: string;
};

export type PageInspectionInput = {
  pageNumber: number;
  width: number;
  height: number;
  items: PageTextItem[];
  imageOps: number;
  vectorOps: number;
};

type Line = { y: number; xs: number[]; text: string };

function pageLines(items: PageTextItem[]): Line[] {
  const lines: Line[] = [];
  for (const item of items) {
    const text = item.str.trim();
    if (!text) continue;
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    let line = lines.find((candidate) => Math.abs(candidate.y - y) <= 3);
    if (!line) {
      line = { y, xs: [], text: "" };
      lines.push(line);
    }
    line.xs.push(x);
    line.text += `${line.text ? " " : ""}${text}`;
  }
  return lines;
}

function detectColumns(items: PageTextItem[], width: number): number {
  if (items.length < 8 || width <= 0) return 1;
  const left = items.filter((item) => (item.transform[4] ?? 0) < width * 0.42);
  const right = items.filter((item) => (item.transform[4] ?? 0) > width * 0.48);
  if (left.length < 4 || right.length < 4) return 1;
  const overlappingRows = right.filter((rightItem) =>
    left.some(
      (leftItem) =>
        Math.abs((leftItem.transform[5] ?? 0) - (rightItem.transform[5] ?? 0)) < 8,
    ),
  ).length;
  return overlappingRows >= Math.min(4, Math.floor(right.length / 2)) ? 2 : 1;
}

function countTableSignals(lines: Line[]): number {
  const aligned = lines.filter((line) => {
    const sorted = [...line.xs].sort((a, b) => a - b);
    let largeGaps = 0;
    for (let i = 1; i < sorted.length; i += 1) {
      if (sorted[i]! - sorted[i - 1]! > 32) largeGaps += 1;
    }
    return largeGaps >= 2;
  });
  return aligned.length;
}

/**
 * Lots of vector drawing alone doesn't make a prose page's text unreliable:
 * textbook pages with rules and shaded boxes extract perfectly, and sending
 * them to paid OCR cost credits and time for no better text (680 of one
 * 1,713-page textbook's pages). A page that is mostly a drawn diagram, with
 * little text for its drawing, still goes to OCR.
 */
const PROSE_MIN_CHARS = 600;
const PROSE_MAX_VECTOR_OPS_PER_CHAR = 5;

/** A page with enough text for its drawing that the drawing is rules and shading, not a figure. */
export function isProseDespiteVectors(textChars: number, vectorOps: number): boolean {
  return textChars >= PROSE_MIN_CHARS && vectorOps <= textChars * PROSE_MAX_VECTOR_OPS_PER_CHAR;
}

function vectorOnlyProse(reasons: string[], textChars: number, vectorOps: number): boolean {
  return (
    reasons.length === 1 &&
    reasons[0] === "dense-vector-content" &&
    isProseDespiteVectors(textChars, vectorOps)
  );
}

export function inspectPageSignals(input: PageInspectionInput): PdfPageInspection {
  const lines = pageLines(input.items);
  const text = input.items.map((item) => item.str).join(" ");
  const textChars = text.replace(/\s/g, "").length;
  const replacementRate = textChars
    ? (text.match(/\uFFFD/g)?.length ?? 0) / textChars
    : 1;
  const columnCount = detectColumns(input.items, input.width);
  const symbolMathSignals =
    text.match(
      /[∑∏∫√≈≠≤≥∞∂∇∈∉⊂⊆⊃⊇±×÷·⊙→←↔⇒⇔α-ωΑ-Ω]|\b(?:sin|cos|tan|lim|softmax)\s*\(/gu,
    )?.length ?? 0;
  // TeX PDFs often map Computer Modern / Symbol glyphs to ordinary or private
  // Unicode characters. Font metadata catches equations the text regex cannot.
  const mathFontSignals = input.items.filter((item) =>
    /(?:CMMI|CMSY|CMEX|MSBM|STIX|Symbol|Mathematical|MathJax|TeX)/i.test(
      `${item.fontName ?? ""} ${item.fontFamily ?? ""}`,
    ),
  ).length;
  const mathSignals = symbolMathSignals + (mathFontSignals > 0 ? 1 : 0);
  // Simple inline operators (9×9, length × width, ≥) can be faithfully
  // represented as ordinary text. Require LaTeX only for structural math.
  const requiresMathStructure = mathFontSignals > 0 ||
    /[∑∏∫√∂∇]|\b(?:sin|cos|tan|lim|softmax)\s*\(/u.test(text);
  const tableSignals = countTableSignals(lines);
  const reasons: string[] = [];
  let qualityScore = 1;

  if (textChars < 40) {
    reasons.push("low-text-coverage");
    qualityScore -= 0.55;
  }
  if (replacementRate > 0.01) {
    reasons.push("malformed-characters");
    qualityScore -= Math.min(0.45, replacementRate * 4);
  }
  if (columnCount > 1) {
    reasons.push("multi-column-layout");
    qualityScore -= 0.25;
  }
  if (input.imageOps > 0) {
    reasons.push("embedded-images");
    qualityScore -= 0.25;
  }
  if (input.vectorOps > 1600) {
    reasons.push("dense-vector-content");
    qualityScore -= 0.2;
  }
  // A single equation is enough to require math-aware OCR. pdf.js preserves
  // characters but cannot reliably reconstruct fractions, scripts, matrices,
  // or reading order from positioned glyphs.
  if (mathSignals >= 1) {
    reasons.push("math-heavy");
    qualityScore -= 0.25;
  }
  if (requiresMathStructure) reasons.push("math-structure-required");
  if (tableSignals >= 3) {
    reasons.push("table-like-layout");
    qualityScore -= 0.25;
  }

  qualityScore = Math.max(0, Math.min(1, qualityScore));
  return {
    pageNumber: input.pageNumber,
    route:
      qualityScore >= 0.75 && (reasons.length === 0 || vectorOnlyProse(reasons, textChars, input.vectorOps))
        ? "local"
        : "ocr",
    qualityScore,
    reasons,
    textChars,
    replacementRate,
    columnCount,
    imageOps: input.imageOps,
    vectorOps: input.vectorOps,
    mathSignals,
    tableSignals,
  };
}

export async function inspectPdf(data: Uint8Array): Promise<PdfPageInspection[]> {
  const { pdfjs, documentOptions } = await loadPdfjsRuntime();
  const { getDocument, OPS } = pdfjs;
  // pdfjs transfers (and detaches) the input buffer to its worker.
  const loadingTask = getDocument({
    ...documentOptions,
    data: data.slice(),
    useSystemFonts: true,
  });
  const document = await loadingTask.promise;
  const inspections: PdfPageInspection[] = [];
  const op = OPS as unknown as Record<string, number>;
  const imageCodes = new Set(
    [
      op.paintImageXObject,
      op.paintInlineImageXObject,
      op.paintImageMaskXObject,
      op.paintSolidColorImageMask,
    ].filter((value): value is number => typeof value === "number"),
  );

  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const [content, operators] = await Promise.all([
        page.getTextContent(),
        page.getOperatorList(),
      ]);
      const viewport = page.getViewport({ scale: 1 });
      const items: PageTextItem[] = content.items.flatMap((item) =>
        "str" in item && "transform" in item && Array.isArray(item.transform)
          ? [
              {
                str: item.str,
                transform: item.transform,
                width: item.width,
                height: item.height,
                fontName: item.fontName,
                fontFamily: content.styles[item.fontName]?.fontFamily,
              },
            ]
          : [],
      );
      inspections.push(
        inspectPageSignals({
          pageNumber,
          width: viewport.width,
          height: viewport.height,
          items,
          imageOps: operators.fnArray.filter((code) => imageCodes.has(code)).length,
          vectorOps: operators.fnArray.length,
        }),
      );
      page.cleanup();
    }
  } finally {
    await loadingTask.destroy();
  }
  return inspections;
}
