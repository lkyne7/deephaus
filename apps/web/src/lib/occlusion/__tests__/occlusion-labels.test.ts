import { describe, expect, it } from "vitest";
import { labelsFromPicks, occlusionRectsFromLabels, resolveOcclusionModel } from "@deephaus/llm";

const words = [
  { id: "w1", text: "Superior", line: 1, box: { x0: 100, y0: 50, x1: 180, y1: 70 } },
  { id: "w2", text: "vena", line: 1, box: { x0: 186, y0: 52, x1: 230, y1: 70 } },
  { id: "w3", text: "cava", line: 1, box: { x0: 236, y0: 52, x1: 280, y1: 70 } },
  { id: "w4", text: "column", line: 2, box: { x0: 400, y0: 200, x1: 460, y1: 215 } },
];
const image = { width: 1000, height: 800 };

describe("labelsFromPicks", () => {
  it("uses the exact OCR union when the named words spell the whole label", () => {
    const [label] = labelsFromPicks(
      { labels: [{ text: "Superior vena cava", word_ids: ["w1", "w2", "w3"], x0: 90, y0: 40, x1: 300, y1: 80 }] },
      words,
      image,
    );
    expect(label).toEqual({ text: "Superior vena cava", box: { x0: 100, y0: 50, x1: 280, y1: 70 }, source: "ocr" });
  });

  it("falls back to the model's box, widened to its OCR words, when OCR read only part of the label", () => {
    const [label] = labelsFromPicks(
      { labels: [{ text: "Vertebral column", word_ids: ["w4"], x0: 300, y0: 198, x1: 455, y1: 216 }] },
      words,
      image,
    );
    expect(label).toEqual({ text: "Vertebral column", box: { x0: 300, y0: 198, x1: 460, y1: 216 }, source: "model" });
  });

  it("keeps labels OCR missed, ignores unknown or reused ids and degenerate boxes", () => {
    const labels = labelsFromPicks(
      {
        labels: [
          { text: "Aorta", word_ids: [], x0: 600, y0: 100, x1: 650, y1: 120 },
          { text: "Ghost", word_ids: ["w99"], x0: 1, y0: 1, x1: 2, y1: 2 },
          { text: "Superior", word_ids: ["w1"], x0: 0, y0: 0, x1: 0, y1: 0 },
          { text: "Superior again", word_ids: ["w1"], x0: 0, y0: 0, x1: 0, y1: 0 },
        ],
      },
      words,
      image,
    );
    expect(labels.map((l) => l.text)).toEqual(["Aorta", "Superior"]);
  });

  it("pads boxes into normalised rects inside the image", () => {
    const [rect] = occlusionRectsFromLabels([{ text: "Edge", box: { x0: 0, y0: 790, x1: 100, y1: 800 }, source: "ocr" }], image);
    expect(rect!.x).toBe(0);
    expect(rect!.y + rect!.height).toBeCloseTo(1);
    expect(rect!.label).toBe("Edge");
  });
});

describe("resolveOcclusionModel", () => {
  it("defaults to Claude Sonnet 5.5 and falls back across providers", () => {
    expect(resolveOcclusionModel({ anthropicApiKey: "a" }, {})).toMatchObject({ provider: "anthropic", model: "claude-sonnet-5-5" });
    expect(resolveOcclusionModel({ openaiApiKey: "o" }, {})).toMatchObject({ provider: "openai" });
    expect(resolveOcclusionModel({}, {})).toBeNull();
    expect(resolveOcclusionModel({ anthropicApiKey: "a" }, { OCCLUSION_MODEL: "anthropic:claude-opus-5-5@low" })).toMatchObject({ model: "claude-opus-5-5" });
  });
});
