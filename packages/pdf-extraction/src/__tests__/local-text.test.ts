import { describe, expect, it } from "vitest";
import { joinParagraphLines, lineGroups, type TextLine } from "../local.js";

describe("joining a paragraph's lines", () => {
  it("rejoins a word hyphenated across a line end", () => {
    expect(joinParagraphLines(["Chronic inflam-", "mation of the bowel"])).toBe("Chronic inflammation of the bowel");
  });

  it("leaves hyphens inside a line alone", () => {
    expect(joinParagraphLines(["Arterial pH 7.35 - 7.45; pre- and post-synaptic;", "5 - 3 = 2"])).toBe(
      "Arterial pH 7.35 - 7.45; pre- and post-synaptic; 5 - 3 = 2",
    );
  });

  it("keeps a line-end hyphen that is not a broken word", () => {
    expect(joinParagraphLines(["Range 10 -", "20 mg"])).toBe("Range 10 - 20 mg");
    expect(joinParagraphLines(["non-", "Hodgkin lymphoma"])).toBe("non- Hodgkin lymphoma");
  });
});

describe("grouping a page's lines into blocks", () => {
  /** A 10pt line; lines sit 12pt apart unless a test says otherwise. */
  const line = (text: string, y: number, overrides: Partial<TextLine> = {}): TextLine => ({
    text,
    x: 72,
    y,
    width: 400,
    fontSize: 10,
    runs: [{ text }],
    ...overrides,
  });
  const texts = (groups: TextLine[][]) => groups.map((group) => group.map((item) => item.text));

  it("keeps the wrapped lines of one paragraph together", () => {
    const groups = lineGroups([
      line("Sepsis is a dysregulated host response to", 700),
      line("infection that causes organ dysfunction and", 688),
      line("carries a high mortality.", 676, { width: 150 }),
    ]);
    expect(groups).toHaveLength(1);
  });

  it("starts a new block where a bold heading meets body text", () => {
    const groups = lineGroups([
      line("Clinical Features", 700, { bold: true, width: 110 }),
      line("Fever, tachycardia and hypotension are common", 688),
      line("at presentation.", 676, { width: 90 }),
    ]);
    expect(texts(groups)).toEqual([
      ["Clinical Features"],
      ["Fever, tachycardia and hypotension are common", "at presentation."],
    ]);
  });

  it("starts a new paragraph at an indented first line", () => {
    const groups = lineGroups([
      line("The first paragraph runs the full width of the", 700),
      line("column and ends here with a full last line too.", 688),
      line("A second paragraph begins with an indent and", 676, { x: 84, width: 388 }),
      line("continues at the margin.", 664, { width: 150 }),
    ]);
    expect(groups).toHaveLength(2);
    expect(groups[1]?.[0]?.text).toMatch(/^A second paragraph/);
  });

  it("starts a new paragraph after a short last line", () => {
    const groups = lineGroups([
      line("Treat the underlying cause and give fluids early", 700),
      line("in the course.", 688, { width: 80 }),
      line("Vasopressors are added when fluids alone do not", 676),
      line("restore the blood pressure of the patient at all.", 664),
    ]);
    expect(groups).toHaveLength(2);
  });

  it("separates lines set in a different size", () => {
    const groups = lineGroups([
      line("Chapter 4", 700, { fontSize: 18, width: 120 }),
      line("Shock is inadequate tissue perfusion.", 676),
    ]);
    expect(groups).toHaveLength(2);
  });
});
