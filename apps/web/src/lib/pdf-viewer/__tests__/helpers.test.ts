import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  boxBetween,
  clampZoom,
  cleanSelectedText,
  cropRenderScale,
  pageSourceRef,
  parsePageInput,
  placeMenu,
  stepZoom,
  textInsideBox,
} from "../helpers";

describe("zoom", () => {
  it("steps to the next stop above and below", () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    // A fitted page sits between stops.
    expect(stepZoom(0.83, 1)).toBe(0.9);
    expect(stepZoom(0.83, -1)).toBe(0.75);
  });

  it("stops at the ends", () => {
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
    expect(clampZoom(40)).toBe(MAX_ZOOM);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
  });
});

describe("parsePageInput", () => {
  it("takes a page of the document", () => {
    expect(parsePageInput(" 12 ", 48)).toBe(12);
    expect(parsePageInput("48", 48)).toBe(48);
  });

  it("refuses anything else", () => {
    expect(parsePageInput("0", 48)).toBeNull();
    expect(parsePageInput("49", 48)).toBeNull();
    expect(parsePageInput("3.5", 48)).toBeNull();
    expect(parsePageInput("twelve", 48)).toBeNull();
    expect(parsePageInput("", 48)).toBeNull();
  });
});

describe("cleanSelectedText", () => {
  it("joins lines into one run of text", () => {
    expect(cleanSelectedText("The citric acid cycle\nruns in the   mitochondrial\n matrix. ")).toBe(
      "The citric acid cycle runs in the mitochondrial matrix.",
    );
  });

  it("joins a word split over two lines", () => {
    expect(cleanSelectedText("oxalo-\nacetate and phospho­enolpyruvate")).toBe("oxaloacetate and phosphoenolpyruvate");
  });

  it("keeps a hyphen that isn't a line break, and one before a capital", () => {
    expect(cleanSelectedText("alpha-ketoglutarate")).toBe("alpha-ketoglutarate");
    expect(cleanSelectedText("Acetyl-\nCoA")).toBe("Acetyl-CoA");
  });
});

describe("pageSourceRef", () => {
  it("names the page the way generated cards do", () => {
    expect(pageSourceRef("pdf", 3)).toBe("PDF::Page3");
    expect(pageSourceRef("pptx", 12)).toBe("Slides::Page12");
    expect(pageSourceRef("docx", 1)).toBe("Document::Page1");
  });
});

describe("boxBetween", () => {
  const page = { left: 100, top: 200, width: 600, height: 800 };

  it("spans two corners whichever way the drag went", () => {
    expect(boxBetween({ x: 400, y: 500 }, { x: 150, y: 260 }, page)).toEqual({ left: 150, top: 260, width: 250, height: 240 });
  });

  it("stays on the page", () => {
    expect(boxBetween({ x: 650, y: 900 }, { x: 900, y: 1200 }, page)).toEqual({ left: 650, top: 900, width: 50, height: 100 });
    expect(boxBetween({ x: 0, y: 0 }, { x: 50, y: 50 }, page)).toEqual({ left: 100, top: 200, width: 0, height: 0 });
  });
});

describe("textInsideBox", () => {
  const piece = (text: string, left: number, top: number, width = 80) => ({ text, box: { left, top, width, height: 12 } });
  const pieces = [
    piece("Figure 4.", 100, 100),
    piece("The cycle", 190, 100),
    piece("turns twice", 100, 116),
    piece("per glucose.", 190, 116),
    piece("Unrelated footer", 100, 700, 160),
  ];

  it("reads the pieces whose middle is inside, line by line", () => {
    expect(textInsideBox(pieces, { left: 90, top: 90, width: 300, height: 50 })).toBe(
      "Figure 4. The cycle turns twice per glucose.",
    );
  });

  it("leaves out what the drag only brushed", () => {
    // The right edge stops before the middle of the second column.
    expect(textInsideBox(pieces, { left: 90, top: 90, width: 120, height: 50 })).toBe("Figure 4. turns twice");
    expect(textInsideBox(pieces, { left: 400, top: 300, width: 100, height: 100 })).toBe("");
  });
});

describe("cropRenderScale", () => {
  const page = { width: 595, height: 842 };

  it("enlarges a small figure more than a large one", () => {
    expect(cropRenderScale(page, { width: 200, height: 150 })).toBe(4);
    expect(cropRenderScale(page, { width: 500, height: 700 })).toBeCloseTo(1600 / 700, 5);
  });

  it("never draws a page too large for a canvas", () => {
    const poster = { width: 5000, height: 4000 };
    const scale = cropRenderScale(poster, { width: 300, height: 300 });
    expect(scale * scale * poster.width * poster.height).toBeLessThanOrEqual(16_000_000 + 1);
  });
});

describe("placeMenu", () => {
  const frame = { left: 0, top: 1000, width: 500, height: 600 };
  const menu = { width: 200, height: 36 };

  it("sits above, centred on the passage", () => {
    expect(placeMenu({ left: 200, top: 1200, width: 100, height: 14 }, menu, frame)).toEqual({ left: 150, top: 1156, above: true });
  });

  it("goes below when there is no room above", () => {
    expect(placeMenu({ left: 200, top: 1010, width: 100, height: 14 }, menu, frame)).toEqual({ left: 150, top: 1032, above: false });
  });

  it("stays inside the pane at either side", () => {
    expect(placeMenu({ left: 0, top: 1200, width: 20, height: 14 }, menu, frame).left).toBe(8);
    expect(placeMenu({ left: 480, top: 1200, width: 20, height: 14 }, menu, frame).left).toBe(292);
  });
});
