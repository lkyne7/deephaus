import { describe, expect, it } from "vitest";
import { diagramsLeftNote, placeFigures, sourceDocumentFigures, spreadEvenly } from "../document-figures";

const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const image = (src: string, alt?: string) => ({ type: "image", attrs: { src, alt: alt ?? "Extracted figure" } });
const pageHeading = (page: number) => ({
  type: "heading",
  attrs: { level: 2, sourcePage: page },
  content: [{ type: "text", text: `Page ${page}` }],
});
const heading = (value: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: value }] });
const caption = (value: string) => ({
  type: "paragraph",
  attrs: { class: "source-figure-caption" },
  content: [{ type: "text", text: value }],
});

describe("pictures in a source document", () => {
  it("gives each picture its page and a title from its caption, description or heading", () => {
    const figures = sourceDocumentFigures({
      type: "doc",
      content: [
        pageHeading(3),
        heading("Brachial plexus"),
        text("The plexus is formed by the ventral rami of C5 to T1."),
        image("https://x.test/a.png"),
        caption("Figure 3.1 Roots, trunks and cords of the brachial plexus. Adapted from an atlas of anatomy."),
        image("https://x.test/b.png", "Cross-section of the arm"),
        pageHeading(4),
        image("https://x.test/c.png", "Figure on page 4"),
        image("https://x.test/a.png"),
      ],
    });
    expect(figures.map((figure) => [figure.imageUrl, figure.page, figure.header])).toEqual([
      ["https://x.test/a.png", 3, "Figure 3.1 Roots, trunks and cords of the brachial plexus. Adapted from an atlas of anatomy."],
      ["https://x.test/b.png", 3, "Cross-section of the arm"],
      ["https://x.test/c.png", 4, "Brachial plexus"],
    ]);
    expect(figures[0]?.context).toContain("ventral rami of c5 to t1");
  });

  it("cuts a long caption to its first sentence", () => {
    const [figure] = sourceDocumentFigures({
      type: "doc",
      content: [
        image("https://x.test/a.png"),
        caption(
          "Figure 2 The nephron and its segments. " +
            "The proximal tubule reabsorbs most of the filtered sodium, glucose and amino acids, while the loop of Henle sets up the medullary gradient.",
        ),
      ],
    });
    expect(figure?.header).toBe("Figure 2 The nephron and its segments.");
  });

  it("keeps the maths in a caption", () => {
    const [figure] = sourceDocumentFigures({
      type: "doc",
      content: [
        image("https://x.test/a.png"),
        {
          type: "paragraph",
          attrs: { class: "source-figure-caption" },
          content: [
            { type: "text", text: "Fig. 1.30 Mechanisms for increasing intracellular " },
            { type: "latexInline", attrs: { formula: "[Ca^{2+}]" } },
            { type: "text", text: " in smooth muscle." },
          ],
        },
      ],
    });
    expect(figure?.header).toBe("Fig. 1.30 Mechanisms for increasing intracellular $[Ca^{2+}]$ in smooth muscle.");
  });

  it("finds pictures inside paragraphs and lists", () => {
    const figures = sourceDocumentFigures({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "See " }, image("https://x.test/inline.png")] },
        { type: "bulletList", content: [{ type: "listItem", content: [image("https://x.test/listed.png")] }] },
      ],
    });
    expect(figures.map((figure) => figure.imageUrl)).toEqual(["https://x.test/inline.png", "https://x.test/listed.png"]);
  });
});

describe("placing pictures in a run's sections", () => {
  const figure = (imageUrl: string, page: number | null, context = "") => ({ imageUrl, page, header: "", context });

  it("places by page and leaves out pages the run does not cover", () => {
    const placed = placeFigures(
      [figure("a", 2), figure("b", 5), figure("c", 9)],
      [
        { pages: { start: 1, end: 3 }, text: "" },
        { pages: { start: 4, end: 6 }, text: "" },
      ],
      true,
    );
    expect(placed.map(({ figure: item, position }) => [item.imageUrl, position])).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
  });

  it("places a picture in a document without pages by the words before it", () => {
    const sections = [
      { pages: null, text: "Introduction to the cell cycle and its phases." },
      { pages: null, text: "Mitosis has four stages:\nprophase, metaphase, anaphase and telophase." },
    ];
    const context = "mitosis has four stages: prophase, metaphase";
    expect(placeFigures([figure("a", null, context)], sections, true)[0]?.position).toBe(1);
  });

  it("puts an unplaced picture last in a whole-source run and drops it from a partial one", () => {
    const sections = [
      { pages: null, text: "one" },
      { pages: null, text: "two" },
    ];
    expect(placeFigures([figure("a", null)], sections, false)).toEqual([{ figure: figure("a", null), position: 1 }]);
    expect(placeFigures([figure("a", null)], sections, true)).toEqual([]);
  });
});

describe("spreadEvenly", () => {
  const book = Array.from({ length: 258 }, (_, index) => index);

  it("keeps a short list as it is", () => {
    expect(spreadEvenly([1, 2, 3], 40)).toEqual([1, 2, 3]);
  });

  it("takes a long list's first, last and evenly spaced items, in order", () => {
    const picked = spreadEvenly(book, 40);
    expect(picked).toHaveLength(40);
    expect(picked[0]).toBe(0);
    expect(picked[39]).toBe(257);
    expect([...picked].sort((a, b) => a - b)).toEqual(picked);
    const gaps = picked.slice(1).map((value, index) => value - picked[index]!);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
  });

  it("handles a cap of one or none", () => {
    expect(spreadEvenly(book, 1)).toEqual([0]);
    expect(spreadEvenly(book, 0)).toEqual([]);
  });
});

describe("diagramsLeftNote", () => {
  it("says how many diagrams became cards when some were left", () => {
    expect(diagramsLeftNote(40, 258)).toContain("40 of 258 labelled diagrams");
  });

  it("says nothing when every diagram was used or none was made", () => {
    expect(diagramsLeftNote(12, 12)).toBeNull();
    expect(diagramsLeftNote(0, 258)).toBeNull();
  });
});
