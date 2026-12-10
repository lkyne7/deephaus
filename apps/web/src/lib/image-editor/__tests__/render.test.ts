// @vitest-environment jsdom
import { getCardEditorExtensions } from "@deephaus/rich-text";
import { Editor } from "@tiptap/core";
import { expect, it } from "vitest";
import { encodingsFor } from "../render";
import { replaceEditedImage } from "../replace-image";

const image = (src: string) => ({ type: "image", attrs: { src, displayWidth: 60, aspectRatio: 1.5 } });

function editorWith(...content: object[]) {
  return new Editor({ extensions: getCardEditorExtensions(), content: { type: "doc", content } });
}

it("keeps a photo a JPEG and a drawing an exact PNG first", () => {
  expect(encodingsFor("image/jpeg").every(({ type }) => type === "image/jpeg")).toBe(true);
  expect(encodingsFor("image/png")[0]).toEqual({ type: "image/png" });
  expect(encodingsFor("image/gif")[0]).toEqual({ type: "image/png" });
  expect(encodingsFor("image/webp")[0]?.type).toBe("image/webp");
});

it("replaces the picture that was opened, even after the text around it moved", () => {
  const editor = editorWith(image("https://x.test/other.png"), image("https://x.test/heart.png"));
  // Opened at position 0; another picture has since been put in front of it.
  replaceEditedImage(editor, { src: "https://x.test/heart.png", pos: 0 }, "https://x.test/edited.png");
  const [first, second] = editor.getJSON().content!;
  expect(first?.attrs?.src).toBe("https://x.test/other.png");
  expect(second?.attrs).toMatchObject({ src: "https://x.test/edited.png", displayWidth: 60, aspectRatio: null });
  editor.destroy();
});

it("says so when the picture has been deleted", () => {
  const editor = editorWith({ type: "paragraph" });
  expect(() => replaceEditedImage(editor, { src: "https://x.test/heart.png", pos: 40 }, "https://x.test/e.png")).toThrow(/no longer/);
  editor.destroy();
});
