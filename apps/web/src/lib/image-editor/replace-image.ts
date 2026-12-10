import type { Editor } from "@tiptap/core";

export type ImageTarget = { src: string; pos: number };

/**
 * Put the edited picture in place of the one that was opened. The document can
 * change while the image editor is open (a sync, an agent edit), so the picture
 * is found again by its address instead of trusting the old position.
 */
export function replaceEditedImage(editor: Editor, target: ImageTarget, url: string): void {
  const { doc, tr } = editor.state;
  const isTarget = (pos: number) => {
    const node = pos <= doc.content.size ? doc.nodeAt(pos) : null;
    return node?.type.name === "image" && node.attrs.src === target.src;
  };
  let position: number | null = isTarget(target.pos) ? target.pos : null;
  if (position === null) {
    doc.descendants((node, pos) => {
      if (position === null && node.type.name === "image" && node.attrs.src === target.src) position = pos;
      return position === null;
    });
  }
  if (position === null) throw new Error("This image is no longer in the text.");
  const node = doc.nodeAt(position)!;
  editor.view.dispatch(
    tr
      .setNodeMarkup(position, undefined, { ...node.attrs, src: url, aspectRatio: null }, node.marks)
      .setMeta("resizableImage", true),
  );
}
