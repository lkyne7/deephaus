import { richTextToMarkdown } from "@deephaus/rich-text";

/**
 * A Quizlet field as card text. Quizlet exports plain text, so it is stored as
 * the editor stores the same characters typed: without that, `2*3*4` reads as
 * Markdown and shows as 234. Formulas stay formulas: `$x_1$` is how Dekki's
 * own Quizlet export writes one.
 */
export function quizletCardText(value: string): string {
  const content = value
    .split(/\r\n|\r|\n/)
    .flatMap((line, index) => [
      ...(index > 0 ? [{ type: "hardBreak" }] : []),
      ...(line ? [{ type: "text", text: line }] : []),
    ]);
  return richTextToMarkdown({ type: "doc", content: [{ type: "paragraph", content }] }).replace(/\\\$/g, "$");
}
