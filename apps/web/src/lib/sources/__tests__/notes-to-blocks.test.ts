import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { getSourceDocumentExtensions, sourceDocToPlainText } from "@deephaus/rich-text";
import { getSchema } from "@tiptap/core";
import { notesToBlocks } from "@/lib/sources/source-document";

/** Each block's type and text, once the editor's own schema has accepted it. */
function read(text: string): string[] {
  const content = notesToBlocks(text);
  getSchema(getSourceDocumentExtensions()).nodeFromJSON({ type: "doc", content }).check();
  return content.map((block) => `${block.type}: ${sourceDocToPlainText({ type: "doc", content: [block] })}`);
}

describe("notesToBlocks", () => {
  it("reads the headings, lists and tables a photo's notes are written in", () => {
    const blocks = read(
      "## Structure of a Neuron\n\nDiagram: a neuron.\n- Dendrite\n- Myelin sheath\n\n1. First\n2. Second\n\nDrug\tUse\nAspirin\tPain",
    );
    expect(blocks.map((block) => block.split(":")[0])).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "orderedList",
      "table",
    ]);
    expect(notesToBlocks("## Structure of a Neuron")[0]?.content?.[0]?.text).toBe("Structure of a Neuron");
    expect(blocks[2]).toMatch(/Dendrite[\s\S]*Myelin sheath/);
    expect(blocks[4]).toBe("table: Drug\tUse\nAspirin\tPain");
  });

  it("keeps short lines apart and joins wrapped ones", () => {
    expect(read("Photosynthesis\nLight reactions: thylakoid\nCalvin cycle: stroma")).toHaveLength(3);
    const wrapped = "The sinoatrial node fires impulses that travel through the atria,\nmaking them contract.";
    expect(read(wrapped)).toEqual([`paragraph: ${wrapped.replace("\n", " ")}`]);
  });

  it("keeps one list across blank lines and a wrapped item in one piece", () => {
    const blocks = read("- one\n  and more\n\n- two\n\n3. three\n4. four");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatch(/one and more[\s\S]*two/);
  });

  it("leaves ordinary text alone", () => {
    expect(read("1914. War began")).toEqual(["paragraph: 1914. War began"]);
    expect(read("-70 mV is the resting potential")).toEqual(["paragraph: -70 mV is the resting potential"]);
    expect(read("")).toHaveLength(1);
  });
});
