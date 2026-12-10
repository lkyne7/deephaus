// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { markdownToRichTextJson } from "@deephaus/rich-text";
import { quizletCardText } from "@/lib/import/quizlet-card-text";

type Node = { type?: string; text?: string; marks?: unknown[]; content?: Node[]; attrs?: Record<string, unknown> };

/** What the card shows, with a "!" wherever the text was read as formatting. */
function shown(node: Node): string {
  if (node.type === "hardBreak") return "\n";
  if (node.type === "latexInline") return `[${String(node.attrs?.formula)}]`;
  const inner = (node.text ?? "") + (node.content ?? []).map(shown).join("");
  const plain = !node.marks?.length && ["doc", "paragraph", "text"].includes(node.type ?? "");
  return plain ? inner : `!${inner}!`;
}

describe("quizletCardText", () => {
  it.each([
    "2*3*4",
    "__init__",
    "# of cells",
    "a<b and c>d",
    "<b>Term</b> & more",
    "costs $5 and $10",
    "1914. War began",
    "- minus",
    "5' cap \"quoted\" &amp;",
    "Line one\nLine two",
    "# one\n# two\n- three",
    "`code` ~~gone~~ [link](x)",
  ])("shows %j as it was written in Quizlet", (text) => {
    expect(shown(markdownToRichTextJson(quizletCardText(text)) as Node)).toBe(text);
  });

  it("keeps a formula a formula", () => {
    expect(shown(markdownToRichTextJson(quizletCardText("slope $x_1$")) as Node)).toBe("slope [x_1]");
  });

  it("is quick enough for the largest import", () => {
    const start = performance.now();
    for (let i = 0; i < 4000; i += 1) quizletCardText(`What is ${i}*2*3 in base_${i} # of cells?`);
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
