import { describe, expect, it } from "vitest";
import { locateQuote, mergeLineBoxes, placeCards, refPages, squash } from "../quotes";

describe("squash", () => {
  it("keeps letters and digits, lower-cased", () => {
    expect(squash("The Krebs cycle: 2 ATP, 6 NADH!").text).toBe("thekrebscycle2atp6nadh");
  });

  it("opens ligatures and drops accents", () => {
    expect(squash("ﬁrst café").text).toBe("firstcafe");
  });

  it("remembers where each character came from", () => {
    const { text, at } = squash("a - b\nC");
    expect(text).toBe("abc");
    expect(at).toEqual([0, 4, 6]);
  });

  it("points both letters of a ligature at the ligature", () => {
    expect(squash("xﬁ").at).toEqual([0, 1, 1]);
  });
});

describe("locateQuote", () => {
  const page = squash(
    "Figure 3. The citric acid cycle takes place in the mitochon-\ndrial matrix. Each turn of the cycle produces three NADH, one FADH2 and one GTP.",
  ).text;

  it("finds a quote whatever its spacing, hyphens and markdown marks", () => {
    const quote = squash("The **citric acid cycle** takes place in the mitochondrial matrix.").text;
    const found = locateQuote(page, quote);
    expect(found).not.toBeNull();
    expect(page.slice(found!.start, found!.end)).toBe(quote);
  });

  it("finds a long quote by its ends when the middle differs", () => {
    const original = squash(
      "Each turn of the cycle produces three NADH, one FADH2 and one GTP, which the electron transport chain then uses to make most of the cell's ATP.",
    ).text;
    const longPage = squash(
      "Each turn of the cycle produces three NADH, one FADH2 [12] and one GTP, which the electron transport chain then uses to make most of the cell's ATP. More follows.",
    ).text;
    const found = locateQuote(longPage, original);
    expect(found).toEqual({ start: 0, end: longPage.indexOf("morefollows") });
  });

  it("refuses a quote that is too short to place, or isn't there", () => {
    expect(locateQuote(page, squash("the cycle").text)).toBeNull();
    expect(locateQuote(page, squash("Glycolysis happens in the cytosol of the cell.").text)).toBeNull();
  });

  it("doesn't join a matching start to a far-away end", () => {
    const head = "a".repeat(40);
    const tail = "z".repeat(40);
    const quote = head + "m".repeat(20) + tail;
    expect(locateQuote(head + "x".repeat(600) + tail, quote)).toBeNull();
  });
});

describe("refPages", () => {
  it("reads one page or a run of pages", () => {
    expect(refPages("PDF::Page3", 10)).toEqual({ from: 3, to: 3 });
    expect(refPages("Slides::Page28-54", 85)).toEqual({ from: 28, to: 54 });
  });

  it("keeps to the pages the document has", () => {
    expect(refPages("PDF::Page8-20", 10)).toEqual({ from: 8, to: 10 });
    expect(refPages("PDF::Page40", 10)).toBeNull();
  });

  it("names no pages for other references", () => {
    expect(refPages("Document::Introduction", 10)).toBeNull();
    expect(refPages(null, 10)).toBeNull();
  });
});

describe("mergeLineBoxes", () => {
  it("joins the pieces of one line and keeps lines apart", () => {
    const lines = mergeLineBoxes([
      { x: 0.1, y: 0.2, width: 0.2, height: 0.02 },
      { x: 0.31, y: 0.201, width: 0.3, height: 0.02 },
      { x: 0.1, y: 0.23, width: 0.4, height: 0.02 },
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.x).toBeCloseTo(0.1);
    expect(lines[0]!.width).toBeCloseTo(0.51);
    expect(lines[1]).toEqual({ x: 0.1, y: 0.23, width: 0.4, height: 0.02 });
  });

  it("keeps two columns on the same line apart, and drops empty pieces", () => {
    const lines = mergeLineBoxes([
      { x: 0.1, y: 0.2, width: 0.2, height: 0.02 },
      { x: 0.6, y: 0.2, width: 0.2, height: 0.02 },
      { x: 0.6, y: 0.2, width: 0, height: 0.02 },
    ]);
    expect(lines).toHaveLength(2);
  });
});

describe("placeCards", () => {
  const pages = [
    "Glycolysis happens in the cytosol and yields two pyruvate.",
    "The citric acid cycle takes place in the mitochondrial matrix.",
    "Oxidative phosphorylation makes most of the cell's ATP.",
  ].map((text) => squash(text).text);
  const read: number[] = [];
  const pageText = async (page: number) => {
    read.push(page);
    return pages[page - 1] ?? "";
  };

  it("finds each card on the pages its reference names", async () => {
    read.length = 0;
    const placed = await placeCards(
      [
        { cardId: "a", quote: "The citric acid cycle takes place in the mitochondrial matrix.", ref: "PDF::Page2" },
        { cardId: "b", quote: "makes most of the cell's ATP", ref: "PDF::Page1-3" },
      ],
      3,
      pageText,
    );
    expect(placed.get("a")).toEqual({ page: 2, found: true });
    expect(placed.get("b")).toEqual({ page: 3, found: true });
    expect(read).toEqual([2, 1, 2, 3]);
  });

  it("looks through every page for a card that names none", async () => {
    const placed = await placeCards([{ cardId: "a", quote: "yields two pyruvate", ref: "Document::Intro" }], 3, pageText);
    expect(placed.get("a")).toEqual({ page: 1, found: true });
  });

  it("puts a card it can't find on the page it names, and leaves it out of a long run", async () => {
    const placed = await placeCards(
      [
        { cardId: "near", quote: "A sentence that is on none of these pages.", ref: "PDF::Page2" },
        { cardId: "far", quote: "A sentence that is on none of these pages.", ref: "PDF::Page1-3" },
        { cardId: "nowhere", quote: "A sentence that is on none of these pages.", ref: null },
      ],
      3,
      pageText,
    );
    expect(placed.get("near")).toEqual({ page: 2, found: false });
    expect(placed.has("far")).toBe(false);
    expect(placed.has("nowhere")).toBe(false);
  });

  it("stops when it is cancelled", async () => {
    let calls = 0;
    const placed = await placeCards(
      [{ cardId: "a", quote: "makes most of the cell's ATP", ref: null }],
      3,
      async (page) => {
        calls += 1;
        return pages[page - 1]!;
      },
      { cancelled: () => calls >= 1 },
    );
    expect(placed.size).toBe(0);
    expect(calls).toBe(1);
  });
});
