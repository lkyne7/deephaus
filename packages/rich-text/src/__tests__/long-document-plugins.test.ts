import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { getSourceDocumentExtensions } from "../extensions/source-document.js";

const editors: Editor[] = [];
afterEach(() => {
  while (editors.length) editors.pop()!.destroy();
});

function editor(content: object): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  const instance = new Editor({ element, extensions: getSourceDocumentExtensions({ placeholder: "Type here" }), content });
  editors.push(instance);
  return instance;
}

const paragraph = (text: string) => ({ type: "paragraph", content: text ? [{ type: "text", text }] : [] });
const code = (text: string) => ({ type: "codeBlock", attrs: { language: "javascript" }, content: [{ type: "text", text }] });

function highlighted(instance: Editor): number {
  return instance.view.dom.querySelectorAll("pre span[class]").length;
}

describe("code highlighting in long documents", () => {
  it("highlights code blocks on load", () => {
    const instance = editor({ type: "doc", content: [paragraph("Intro"), code("const answer = 42;")] });
    expect(highlighted(instance)).toBeGreaterThan(0);
  });

  it("keeps highlights when typing elsewhere, and re-highlights edited code", () => {
    const instance = editor({ type: "doc", content: [paragraph("Intro"), code("const a = 1;")] });
    const before = highlighted(instance);
    instance.commands.insertContentAt(1, "More ");
    expect(highlighted(instance)).toBe(before);
    const codeStart = instance.state.doc.child(0).nodeSize + 1;
    instance.commands.insertContentAt(codeStart, "let b = 'x'; ");
    expect(highlighted(instance)).toBeGreaterThan(before);
  });

  it("highlights a code block pasted into the middle of the document", () => {
    const instance = editor({ type: "doc", content: [paragraph("One"), paragraph("Two")] });
    expect(highlighted(instance)).toBe(0);
    instance.commands.insertContentAt(instance.state.doc.child(0).nodeSize, code("function f() { return 1; }"));
    expect(highlighted(instance)).toBeGreaterThan(0);
  });
});

describe("placeholder in long documents", () => {
  it("marks only the empty block under the cursor", () => {
    const instance = editor({ type: "doc", content: [paragraph("Text"), paragraph(""), paragraph("")] });
    instance.commands.setTextSelection(instance.state.doc.child(0).nodeSize + 1);
    const empty = Array.from(instance.view.dom.querySelectorAll(".is-empty"));
    expect(empty).toHaveLength(1);
    expect(empty[0]!.getAttribute("data-placeholder")).toBe("Type here");
    expect(instance.view.dom.querySelector(".is-editor-empty")).toBeNull();
  });

  it("marks an empty document as editor-empty", () => {
    const instance = editor({ type: "doc", content: [paragraph("")] });
    instance.commands.setTextSelection(1);
    expect(instance.view.dom.querySelector(".is-empty.is-editor-empty")).not.toBeNull();
  });
});
