// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import type { Editor } from "@tiptap/react";
import { describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ editor: null as unknown }));
vi.mock("@/components/image-editor/image-editor", () => ({ ImageEditor: () => null }));
vi.mock("@/components/audio-recorder-dialog", () => ({ AudioRecorderDialog: () => null }));
vi.mock("@/components/rich-text/floating-editor-toolbar", () => ({
  FloatingEditorToolbar: ({ editor }: { editor: unknown }) => {
    seen.editor = editor;
    return null;
  },
}));
vi.mock("@/components/rich-text/link-hover-editor", () => ({ LinkHoverEditor: () => null }));
import { InlineCardEditor } from "@/components/rich-text/inline-card-editor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Field({ initial, expose }: { initial: string; expose: (set: (value: string) => void) => void }) {
  const [value, setValue] = useState(initial);
  expose(setValue);
  return <InlineCardEditor value={value} onChange={(content) => setValue(content.markdown)} />;
}

async function mountField(initial: string) {
  const root = createRoot(document.createElement("div"));
  let setValue: (value: string) => void = () => {};
  await act(async () => {
    root.render(<Field initial={initial} expose={(set) => (setValue = set)} />);
  });
  const editor = seen.editor as Editor;
  return {
    editor,
    setValue: (value: string) => act(async () => setValue(value)),
    type: async (text: string) => {
      for (const ch of text) await act(async () => void editor.view.dispatch(editor.state.tr.insertText(ch)));
    },
    unmount: () => act(async () => root.unmount()),
  };
}

describe("typing in a card field", () => {
  // Each of these is read back from Markdown as something else part of the way through.
  it.each(["#1 cause", "# of cells", "+2 oxidation state", "1914. War begins", "a  b", "\\(x\\)"])(
    "keeps %j as it is typed",
    async (text) => {
      const field = await mountField("");
      await field.type(text);
      expect(field.editor.getText()).toBe(text);
      await field.unmount();
    },
  );

  it("keeps the caret in place while an address is typed mid-sentence", async () => {
    const field = await mountField("See for more");
    await act(async () => void field.editor.commands.setTextSelection(5));
    await field.type("http://a.com/x ");
    expect(field.editor.getText()).toBe("See http://a.com/x for more");
    await field.unmount();
  });

  it("still takes a value set from outside", async () => {
    const field = await mountField("One");
    await field.type("!");
    await field.setValue("Two");
    expect(field.editor.getText()).toBe("Two");
    await field.unmount();
  });
});

describe("opening and leaving a card field", () => {
  it.each(["* one\n* two", "a <b>bold</b> word", "Cost: $5  or so"])("doesn't rewrite %j when nothing was typed", async (value) => {
    const onChange = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<InlineCardEditor value={value} onChange={onChange} />));
    const box = host.querySelector(".dh-inline-card-editor")!;
    await act(async () => void box.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    host.remove();
  });
});
