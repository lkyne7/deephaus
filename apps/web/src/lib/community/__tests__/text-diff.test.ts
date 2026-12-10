import { describe, expect, it } from "vitest";
import { diffWords, plainText } from "@/lib/community/text-diff";

describe("plainText", () => {
  it("reads card HTML as text", () => {
    expect(plainText("<p>Beta&nbsp;blocker <b>first</b></p><p>Nitro &amp; rest</p>")).toBe(
      "Beta blocker first Nitro & rest",
    );
    expect(plainText('<img src="x.png">Heart')).toBe("[image] Heart");
    expect(plainText(null)).toBe("");
    expect(plainText("2\\*3 is &#61;&#61; \\[six\\]")).toBe("2*3 is == [six]");
  });
});

describe("diffWords", () => {
  it("marks only the words that changed", () => {
    expect(diffWords("Tricuspid regurgitation.", "Mitral regurgitation.")).toEqual([
      { text: "Tricuspid ", kind: "del" },
      { text: "Mitral ", kind: "ins" },
      { text: "regurgitation.", kind: "same" },
    ]);
  });

  it("shows added words at the end", () => {
    expect(diffWords("Adenosine", "Adenosine, as a rapid push")).toEqual([
      { text: "Adenosine", kind: "del" },
      { text: "Adenosine, as a rapid push", kind: "ins" },
    ]);
    expect(diffWords("HOCM. ", "HOCM. The click moves earlier.")).toEqual([
      { text: "HOCM. ", kind: "same" },
      { text: "The click moves earlier.", kind: "ins" },
    ]);
  });

  it("handles empty text on either side", () => {
    expect(diffWords("", "New")).toEqual([{ text: "New", kind: "ins" }]);
    expect(diffWords("Old", "")).toEqual([{ text: "Old", kind: "del" }]);
    expect(diffWords("", "")).toEqual([]);
  });
});
