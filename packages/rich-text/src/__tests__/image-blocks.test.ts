import { describe, expect, it } from "vitest";
import { markdownToRichText } from "../serialize/from-markdown";

const I = "![n](https://x.y/a.png)";
const blocks = (text: string) =>
  (markdownToRichText(text).json.content ?? []).map((node) =>
    node.type === "paragraph" && !node.content?.length ? "EMPTY" : node.type,
  );

describe("pictures in a card field", () => {
  it.each([
    [I, ["image"]],
    [`A\n\n${I}`, ["paragraph", "image"]],
    [`A\n${I}`, ["paragraph", "image"]],
    [`${I}\nA`, ["image", "paragraph"]],
    [`A ${I} B`, ["paragraph", "image", "paragraph"]],
    [`${I}\n${I}`, ["image", "image"]],
    [`**A** {{c1::x::y}}\n${I}\n*B*`, ["paragraph", "image", "paragraph"]],
  ])("open without a blank line of their own: %j", (text, expected) => {
    expect(blocks(text)).toEqual(expected);
    // Saving what was opened, and opening that, changes nothing more.
    const saved = markdownToRichText(text).markdown;
    expect(markdownToRichText(saved).markdown).toBe(saved);
  });

  it("keeps a linked picture's link and text", () => {
    const { markdown } = markdownToRichText(`Before [see ${I} here](https://x.y) after`);
    expect(markdown).toContain("https://x.y/a.png");
    expect(markdown).toMatch(/^Before[\s\S]*after$/);
  });
});
