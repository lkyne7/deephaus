import { describe, expect, it } from "vitest";
import { joinParagraphLines } from "../local.js";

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
