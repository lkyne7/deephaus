import {
  MAX_IMAGE_DISPLAY_WIDTH,
  MIN_IMAGE_DISPLAY_WIDTH,
  clampImageDisplayWidth,
  normalizeImageAspectRatio,
} from "@deephaus/shared";
import { mergeAttributes, type NodeViewRendererProps } from "@tiptap/core";
import Image, { type ImageOptions } from "@tiptap/extension-image";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import { FIGURE_BADGE_SPEC, type FigureBadge } from "./figure-badges.js";

export {
  MAX_IMAGE_DISPLAY_WIDTH,
  MIN_IMAGE_DISPLAY_WIDTH,
  clampImageDisplayWidth,
  normalizeImageAspectRatio,
};

export type ResizableImageAttributes = {
  src: string;
  alt?: string | null;
  title?: string | null;
  displayWidth: number;
  aspectRatio?: number | null;
};

export type ResizableImageAction = "occlusion" | "crop" | "download";

export type ResizableImageOptions = ImageOptions & {
  imageActions: ResizableImageAction[];
};

function imageStyle(displayWidth: unknown, aspectRatio: unknown): string {
  const width = clampImageDisplayWidth(displayWidth);
  const ratio = normalizeImageAspectRatio(aspectRatio);
  return [
    `width: ${width}%`,
    "max-width: 100%",
    "height: auto",
    ratio == null ? null : `aspect-ratio: ${ratio}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function serializedImageAttributes(attributes: Record<string, unknown>): Record<string, string> {
  const displayWidth = clampImageDisplayWidth(attributes.displayWidth);
  const aspectRatio = normalizeImageAspectRatio(attributes.aspectRatio);
  return {
    "data-display-width": String(displayWidth),
    ...(aspectRatio == null ? {} : { "data-aspect-ratio": String(aspectRatio) }),
    style: imageStyle(displayWidth, aspectRatio),
  };
}

function updateImageElement(image: HTMLImageElement, node: ProseMirrorNode): void {
  const src = String(node.attrs.src ?? "");
  const alt = node.attrs.alt == null ? "" : String(node.attrs.alt);
  const title = node.attrs.title == null ? "" : String(node.attrs.title);

  if (image.getAttribute("src") !== src) image.setAttribute("src", src);
  image.alt = alt;
  if (title) image.title = title;
  else image.removeAttribute("title");
}

function applyNodeViewSize(
  frame: HTMLElement,
  image: HTMLImageElement,
  node: ProseMirrorNode,
): void {
  const displayWidth = clampImageDisplayWidth(node.attrs.displayWidth);
  const aspectRatio = normalizeImageAspectRatio(node.attrs.aspectRatio);
  frame.style.width = `${displayWidth}%`;
  frame.style.maxWidth = "100%";
  image.style.width = "100%";
  image.style.maxWidth = "100%";
  image.style.height = "auto";
  image.style.aspectRatio = aspectRatio == null ? "" : String(aspectRatio);
  frame.dataset.displayWidth = String(displayWidth);
  if (aspectRatio == null) delete frame.dataset.aspectRatio;
  else frame.dataset.aspectRatio = String(aspectRatio);
}

// Colours come from the app's tokens, so dark mode follows; the fallbacks are
// for a host page without them.
const ACCENT = "var(--accent, #2c7a7b)";
const SURFACE = "var(--bg-surface, #ffffff)";
const LINE = "var(--border-secondary, #e7e3d8)";
const TEXT = "var(--fg-primary, #1f1e1b)";
const FONT = "var(--font-sans, system-ui, sans-serif)";

function styleHandle(handle: HTMLButtonElement, side: "left" | "right"): void {
  handle.type = "button";
  handle.tabIndex = -1;
  handle.dataset.resizeHandle = side;
  handle.setAttribute("aria-label", `Resize image from ${side}`);
  handle.title = "Drag to resize. Double-click the picture for full width.";
  Object.assign(handle.style, {
    position: "absolute",
    top: "50%",
    [side]: "-6px",
    boxSizing: "border-box",
    width: "10px",
    height: "32px",
    padding: "0",
    border: `1.5px solid ${ACCENT}`,
    borderRadius: "999px",
    background: SURFACE,
    cursor: "ew-resize",
    transform: "translateY(-50%)",
    touchAction: "none",
    display: "none",
    zIndex: "2",
  });
}

const ACTIONS: Record<ResizableImageAction, { label: string; text?: string; icon: string }> = {
  occlusion: { label: "Make image occlusion cards", text: "Image occlusion", icon: "ri-image-edit-line" },
  crop: { label: "Crop, turn or flip this image", text: "Edit", icon: "ri-crop-line" },
  download: { label: "Download image", icon: "ri-download-line" },
};

/** Below this width (px) the menu on a picture shows icons only. */
const COMPACT_MENU_WIDTH = 270;
/** Below this width the labelled-diagram badge makes way for the menu, which has the same action. */
const BADGE_AND_MENU_WIDTH = 470;

/** A button in the menu on a selected picture, like the source viewer's selection menu. */
function createActionButton(action: ResizableImageAction): HTMLButtonElement {
  const { label, text, icon: iconClass } = ACTIONS[action];
  const brand = action === "occlusion";
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.imageAction = action;
  button.setAttribute("aria-label", label);
  button.title = label;
  Object.assign(button.style, {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "6px",
    height: "28px",
    minWidth: "28px",
    padding: text ? "0 9px" : "0",
    border: "0",
    borderRadius: "8px",
    background: "transparent",
    color: brand ? "var(--brand-700, #1f6768)" : TEXT,
    font: `${brand ? 500 : 400} 13px/20px ${FONT}`,
    cursor: "pointer",
    whiteSpace: "nowrap",
  });
  const icon = document.createElement("i");
  icon.className = iconClass;
  icon.setAttribute("aria-hidden", "true");
  icon.style.fontSize = "15px";
  if (!brand) icon.style.color = "var(--fg-tertiary, currentColor)";
  button.append(icon);
  if (text) {
    const span = document.createElement("span");
    span.textContent = text;
    button.append(span);
  }
  const hover = brand ? "var(--brand-25, #eef6f4)" : "var(--hover, #f3f1ea)";
  button.addEventListener("mouseenter", () => {
    button.style.background = hover;
  });
  button.addEventListener("mouseleave", () => {
    button.style.background = "transparent";
  });
  return button;
}

/** The picture's width while it is being resized. */
function createSizeLabel(): HTMLSpanElement {
  const label = document.createElement("span");
  label.dataset.imageSize = "";
  label.setAttribute("aria-hidden", "true");
  Object.assign(label.style, {
    position: "absolute",
    bottom: "8px",
    left: "50%",
    display: "none",
    padding: "4px 10px",
    borderRadius: "999px",
    background: TEXT,
    color: SURFACE,
    font: `400 12.5px/18px ${FONT}`,
    fontVariantNumeric: "tabular-nums",
    transform: "translateX(-50%)",
    pointerEvents: "none",
    zIndex: "3",
  });
  return label;
}

function badgeFrom(decorations: readonly { spec?: Record<string, unknown> }[] | undefined): FigureBadge | null {
  for (const decoration of decorations ?? []) {
    const badge = decoration.spec?.[FIGURE_BADGE_SPEC] as FigureBadge | undefined;
    if (badge) return badge;
  }
  return null;
}

/** The pill on a picture the figure finder thinks is a labelled diagram. */
function createFigureBadge(): HTMLButtonElement {
  const badge = document.createElement("button");
  badge.type = "button";
  badge.dataset.figureBadge = "";
  Object.assign(badge.style, {
    position: "absolute",
    top: "8px",
    left: "8px",
    display: "none",
    alignItems: "center",
    gap: "5px",
    height: "26px",
    padding: "0 10px 0 8px",
    border: "1px solid var(--line, #e4e7ec)",
    borderRadius: "999px",
    background: "var(--bg-surface, #ffffff)",
    boxShadow: "var(--shadow-sm, 0 1px 3px rgba(16, 24, 40, 0.12))",
    color: "var(--fg-primary, #1f1e1b)",
    font: `500 12px/1 ${FONT}`,
    cursor: "pointer",
    whiteSpace: "nowrap",
    zIndex: "2",
  });
  const icon = document.createElement("i");
  icon.className = "ri-image-edit-line";
  icon.setAttribute("aria-hidden", "true");
  icon.style.color = "var(--accent, #2c7a7b)";
  icon.style.fontSize = "14px";
  const text = document.createElement("span");
  badge.append(icon, text);
  return badge;
}

function updateFigureBadge(element: HTMLButtonElement, badge: FigureBadge | null): void {
  if (!badge) {
    element.style.display = "none";
    return;
  }
  const count = `${badge.labels} label${badge.labels === 1 ? "" : "s"}`;
  (element.lastChild as HTMLElement).textContent = `Image occlusion · ${count}`;
  const sample = (badge.sample ?? []).filter(Boolean);
  element.title = `Looks like a labelled diagram${sample.length ? ` (${sample.join(", ")}…)` : ""}. Make image occlusion cards from it.`;
  element.setAttribute("aria-label", `Make image occlusion cards from this labelled diagram, ${count}`);
  element.style.display = "inline-flex";
}

function createResizableImageNodeView({
  node: initialNode,
  view,
  getPos,
  editor,
  decorations: initialDecorations,
}: NodeViewRendererProps, actions: ResizableImageAction[]): NodeView {
  let node = initialNode;
  let selected = false;
  let removeDragListeners: (() => void) | null = null;

  const dom = document.createElement("div");
  dom.className = "dh-resizable-image";
  dom.dataset.resizableImage = "";
  dom.style.width = "100%";
  dom.style.maxWidth = "100%";
  dom.style.lineHeight = "0";
  dom.style.userSelect = "none";

  const frame = document.createElement("div");
  frame.style.position = "relative";
  frame.style.display = "inline-block";
  frame.style.lineHeight = "0";
  frame.style.verticalAlign = "top";

  const image = document.createElement("img");
  image.draggable = false;
  image.style.display = "block";
  // A long source holds hundreds of figures; fetch and decode them only as
  // they come near the viewport, off the main thread.
  image.loading = "lazy";
  image.decoding = "async";

  const leftHandle = document.createElement("button");
  const rightHandle = document.createElement("button");
  styleHandle(leftHandle, "left");
  styleHandle(rightHandle, "right");
  const toolbar = document.createElement("div");
  toolbar.dataset.imageActions = "";
  Object.assign(toolbar.style, {
    position: "absolute",
    top: "8px",
    right: "8px",
    display: "none",
    alignItems: "center",
    gap: "2px",
    padding: "4px",
    border: `1px solid ${LINE}`,
    borderRadius: "12px",
    background: SURFACE,
    boxShadow: "var(--shadow-lg, 0 6px 16px rgba(46, 40, 28, 0.14))",
    lineHeight: "1",
    zIndex: "3",
  });
  const dispatchAction = (action: ResizableImageAction) =>
    dom.dispatchEvent(
      new CustomEvent("deephaus:image-action", {
        bubbles: true,
        detail: { action, src: String(node.attrs.src ?? ""), pos: getPos() },
      }),
    );
  for (const action of actions) {
    const button = createActionButton(action);
    button.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dispatchAction(action);
    });
    toolbar.append(button);
  }
  let badge = badgeFrom(initialDecorations);
  // Badges only where the editor can make occlusion cards.
  const figureBadge = actions.includes("occlusion") ? createFigureBadge() : null;
  if (figureBadge) {
    figureBadge.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    figureBadge.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dispatchAction("occlusion");
    });
  }
  const sizeLabel = createSizeLabel();
  frame.append(image, leftHandle, rightHandle, toolbar, sizeLabel, ...(figureBadge ? [figureBadge] : []));
  dom.append(frame);

  const fitToolbar = (width: number) => {
    const compact = width > 0 && width < COMPACT_MENU_WIDTH;
    for (const text of Array.from(toolbar.querySelectorAll("span"))) {
      text.style.display = compact ? "none" : "";
      text.parentElement!.style.padding = compact ? "0" : "0 9px";
    }
  };

  const updateSelectionUi = () => {
    const showHandles = selected && editor.isEditable;
    leftHandle.style.display = showHandles ? "block" : "none";
    rightHandle.style.display = showHandles ? "block" : "none";
    const showMenu = showHandles && actions.length > 0;
    // A long document clips each block to its own box (content-visibility),
    // which would cut off the outline and half of each handle.
    dom.style.setProperty("content-visibility", showHandles ? "visible" : "");
    toolbar.style.display = showMenu ? "inline-flex" : "none";
    image.style.outline = showHandles ? `2px solid ${ACCENT}` : "";
    image.style.outlineOffset = showHandles ? "2px" : "";
    const width = showMenu ? frame.getBoundingClientRect().width : 0;
    if (showMenu) fitToolbar(width);
    if (figureBadge) updateFigureBadge(figureBadge, width > 0 && width < BADGE_AND_MENU_WIDTH ? null : badge);
  };

  const updateAttributes = (attributes: Record<string, unknown>) => {
    const position = getPos();
    if (!Number.isInteger(position)) return;
    view.dispatch(
      view.state.tr
        .setNodeMarkup(
          position,
          undefined,
          { ...node.attrs, ...attributes },
          node.marks,
        )
        .setMeta("resizableImage", true),
    );
  };

  const resetSize = (event: MouseEvent) => {
    if (!editor.isEditable) return;
    event.preventDefault();
    event.stopPropagation();
    updateAttributes({ displayWidth: 100 });
  };

  const beginResize = (side: "left" | "right", event: PointerEvent) => {
    if (!editor.isEditable || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    removeDragListeners?.();
    const startX = event.clientX;
    const startWidth = clampImageDisplayWidth(node.attrs.displayWidth);
    const containerWidth = Math.max(dom.getBoundingClientRect().width, 1);
    const intrinsicRatio =
      image.naturalWidth > 0 && image.naturalHeight > 0
        ? normalizeImageAspectRatio(image.naturalWidth / image.naturalHeight)
        : null;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const direction = side === "right" ? 1 : -1;
      const deltaPercent = ((moveEvent.clientX - startX) / containerWidth) * 100 * direction;
      const displayWidth = clampImageDisplayWidth(startWidth + deltaPercent);
      updateAttributes({
        displayWidth,
        ...(node.attrs.aspectRatio == null && intrinsicRatio != null
          ? { aspectRatio: intrinsicRatio }
          : {}),
      });
      sizeLabel.textContent = `${Math.round(displayWidth)}% width`;
      sizeLabel.style.display = "block";
    };

    const finish = () => {
      sizeLabel.style.display = "none";
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      removeDragListeners = null;
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    removeDragListeners = finish;
  };

  leftHandle.addEventListener("pointerdown", (event) => beginResize("left", event));
  rightHandle.addEventListener("pointerdown", (event) => beginResize("right", event));
  image.addEventListener("dblclick", resetSize);

  updateImageElement(image, node);
  applyNodeViewSize(frame, image, node);
  updateSelectionUi();

  return {
    dom,
    selectNode() {
      selected = true;
      updateSelectionUi();
      // A card field is locked while a picture uploads, and the new picture is
      // selected meanwhile. Unlocking sends an update, not a new selection.
      editor.off("update", updateSelectionUi);
      editor.on("update", updateSelectionUi);
    },
    deselectNode() {
      selected = false;
      editor.off("update", updateSelectionUi);
      updateSelectionUi();
    },
    update(updatedNode, decorations) {
      if (updatedNode.type !== node.type) return false;
      node = updatedNode;
      updateImageElement(image, node);
      applyNodeViewSize(frame, image, node);
      badge = badgeFrom(decorations);
      updateSelectionUi();
      return true;
    },
    stopEvent(event) {
      return (
        event.target === leftHandle ||
        event.target === rightHandle ||
        toolbar.contains(event.target as Node) ||
        (figureBadge?.contains(event.target as Node) ?? false) ||
        event.type === "dblclick"
      );
    },
    ignoreMutation() {
      return true;
    },
    destroy() {
      editor.off("update", updateSelectionUi);
      removeDragListeners?.();
      image.removeEventListener("dblclick", resetSize);
    },
  };
}

/**
 * Shared image node for card and source-document editors. Serialized output is
 * always responsive; resized images retain controlled percentage/ratio attrs.
 */
export const ResizableImage = Image.extend<ResizableImageOptions>({
  addOptions() {
    return {
      ...this.parent?.(),
      imageActions: ["crop", "download"],
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      displayWidth: {
        default: 100,
        parseHTML: (element) =>
          clampImageDisplayWidth(element.getAttribute("data-display-width")),
        rendered: false,
      },
      aspectRatio: {
        default: null,
        parseHTML: (element) =>
          normalizeImageAspectRatio(element.getAttribute("data-aspect-ratio")),
        rendered: false,
      },
    };
  },

  renderHTML({ HTMLAttributes, node }) {
    return [
      "img",
      mergeAttributes(
        // Lazy here too, not just in the node view: the editor first draws every
        // node from this template before node views attach, and a textbook's
        // 1,300 images all started downloading at once.
        { loading: "lazy", decoding: "async" },
        this.options.HTMLAttributes,
        HTMLAttributes,
        serializedImageAttributes(node.attrs),
      ),
    ];
  },

  addNodeView() {
    const actions = this.options.imageActions;
    return (props) => createResizableImageNodeView(props, actions);
  },
});
