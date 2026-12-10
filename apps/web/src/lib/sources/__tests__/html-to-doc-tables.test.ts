import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getSourceDocumentExtensions, sourceDocToPlainText } from "@deephaus/rich-text";
import { getSchema } from "@tiptap/core";
import { htmlToSourceDoc } from "@/lib/sources/html-to-doc";

/** The text a doc gives, once the editor's own schema has accepted it. */
function read(html: string): string {
  const doc = htmlToSourceDoc(html);
  getSchema(getSourceDocumentExtensions()).nodeFromJSON(doc).check();
  return sourceDocToPlainText(doc);
}

describe("tables in imported documents", () => {
  it("keeps a Word table's cells apart", () => {
    expect(
      read(
        "<p>Before</p><table><tr><td><p>Drug</p></td><td><p>Use</p></td></tr><tr><td><p>Aspirin</p></td><td><p>Pain</p></td></tr></table><p>After</p>",
      ),
    ).toBe("Before\n\nDrug\tUse\nAspirin\tPain\n\nAfter");
  });

  it("reads headers, captions, spans and lists in a web page's table", () => {
    const html =
      '<table><caption>Table 1. Nerves</caption><thead><tr><th colspan="2">Nerve</th></tr></thead><tbody><tr><td>Vagus</td><td><ul><li>motor</li><li>sensory</li></ul></td></tr></tbody></table>';
    expect(read(html)).toContain("Table 1. Nerves");
    const table = htmlToSourceDoc(html).content?.find((node) => node.type === "table");
    expect(table?.content?.map((row) => row.content?.map((cell) => [cell.type, cell.attrs?.colspan]))).toEqual([
      [["tableHeader", 2]],
      [["tableCell", 1], ["tableCell", 1]],
    ]);
    expect(JSON.stringify(table)).toContain("bulletList");
  });

  it("gives an empty cell, an empty table and a nested table a valid shape", () => {
    expect(read("<table><tr><td></td><td>b</td></tr></table>")).toContain("b");
    expect(read("<p>x</p><table></table>")).toBe("x");
    expect(read("<table><tr><td>out<table><tr><td>in</td></tr></table></td></tr></table>")).toMatch(/out[\s\S]*in/);
  });
});

describe("blocks inside one line of a document", () => {
  it("keeps them on lines of their own", () => {
    expect(read("<ul><li><p>First</p><p>Second</p></li></ul>")).toMatch(/First\s+Second/);
    expect(read("<figure>\n<div>Pic</div>\n<figcaption>A neuron</figcaption>\n</figure>")).toMatch(/^Pic\s+A neuron$/);
    expect(read("<p>One <b>bold</b> word</p>")).toBe("One bold word");
  });
});

it("writes only marks the editor allows together", () => {
  expect(read('<p><i><a href="https://x.y"><i>incisura</i></a></i> <a href="https://x.y"><code>f()</code></a></p>')).toBe(
    "incisura f()",
  );
});
