import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { getSourceDocumentExtensions, setFigureBadges } from "../index.js";

const DIAGRAM = "https://cdn.example.com/heart.png";
const PHOTO = "https://cdn.example.com/photo.jpg";

function sourceEditor(imageActions: ("occlusion" | "crop" | "download")[]) {
  return new Editor({
    extensions: getSourceDocumentExtensions({ imageActions }),
    content: {
      type: "doc",
      content: [
        { type: "image", attrs: { src: DIAGRAM } },
        { type: "paragraph", content: [{ type: "text", text: "Between the pictures" }] },
        { type: "image", attrs: { src: PHOTO } },
      ],
    },
  });
}

function badgeFor(editor: Editor, src: string): HTMLButtonElement | null | undefined {
  const frames = Array.from(editor.view.dom.querySelectorAll("[data-resizable-image]")) as HTMLElement[];
  const frame = frames.find((element) => element.querySelector("img")?.getAttribute("src") === src);
  return frame?.querySelector("[data-figure-badge]") as HTMLButtonElement | null | undefined;
}

describe("FigureBadges", () => {
  it("shows a badge only on pictures the page marks, and clears it", () => {
    const editor = sourceEditor(["occlusion", "crop", "download"]);
    expect(badgeFor(editor, DIAGRAM)?.style.display).toBe("none");

    setFigureBadges(editor, new Map([[DIAGRAM, { labels: 12, sample: ["Aorta", "Left atrium"] }]]));
    const badge = badgeFor(editor, DIAGRAM)!;
    expect(badge.style.display).toBe("inline-flex");
    expect(badge.textContent).toBe("Image occlusion · 12 labels");
    expect(badge.title).toContain("Aorta, Left atrium");
    expect(badgeFor(editor, PHOTO)?.style.display).toBe("none");

    // Typing elsewhere keeps the badge on its picture.
    editor.commands.insertContentAt(editor.state.doc.content.size - 1, { type: "paragraph" });
    expect(badgeFor(editor, DIAGRAM)?.style.display).toBe("inline-flex");

    setFigureBadges(editor, new Map());
    expect(badgeFor(editor, DIAGRAM)?.style.display).toBe("none");
    editor.destroy();
  });

  it("asks the page for occlusion cards when clicked", () => {
    const editor = sourceEditor(["occlusion"]);
    setFigureBadges(editor, new Map([[DIAGRAM, { labels: 3 }]]));
    const events: { action: string; src: string; pos: number }[] = [];
    editor.view.dom.addEventListener("deephaus:image-action", (event) => {
      events.push((event as CustomEvent).detail);
    });
    badgeFor(editor, DIAGRAM)!.click();
    expect(events).toEqual([{ action: "occlusion", src: DIAGRAM, pos: 0 }]);
    editor.destroy();
  });

  it("is absent where the editor can't make occlusion cards", () => {
    const editor = sourceEditor(["crop", "download"]);
    setFigureBadges(editor, new Map([[DIAGRAM, { labels: 12 }]]));
    expect(badgeFor(editor, DIAGRAM)).toBeNull();
    editor.destroy();
  });
});
