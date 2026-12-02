import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Color } from "@tiptap/extension-color";
import TextStyle from "@tiptap/extension-text-style";
import Underline from "@tiptap/extension-underline";
import StarterKit from "@tiptap/starter-kit";
import type { Extensions } from "@tiptap/core";
import { safeLinkHref } from "@deephaus/shared";
import { AudioClip } from "./audio-clip.js";
import { CardCode } from "./card-code.js";
import { ClozeMark } from "./cloze.js";
import { LatexBlock, LatexInline } from "./latex.js";
import { ResizableImage } from "./resizable-image.js";

export type CardEditorExtensionOptions = {
  placeholder?: string;
  clozeEnabled?: boolean;
};

export function getCardEditorExtensions(options: CardEditorExtensionOptions = {}): Extensions {
  return [
    StarterKit.configure({
      heading: { levels: [2, 3] },
      history: {
        depth: 100,
        newGroupDelay: 500,
      },
      // Replaced by CardCode below, which lets a cloze sit inside code.
      code: false,
    }),
    CardCode,
    Underline,
    Superscript,
    Subscript,
    TextStyle,
    Color,
    Link.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      defaultProtocol: "https",
      // Only web pages and email addresses: a `javascript:`/`data:` href is
      // dropped when parsed, never autolinked, and rendered with no href.
      isAllowedUri: (url) => safeLinkHref(url) != null,
      HTMLAttributes: {
        target: "_blank",
        rel: "noopener noreferrer",
        class: null,
      },
    }),
    ResizableImage.configure({
      inline: false,
      allowBase64: false,
    }),
    AudioClip,
    Placeholder.configure({
      placeholder: options.placeholder ?? "Write card content…",
    }),
    ClozeMark.configure({
      enabled: options.clozeEnabled ?? true,
    }),
    LatexInline,
    LatexBlock,
  ];
}

export { AudioClip, DEFAULT_AUDIO_CLIP_TITLE, type AudioClipAttributes } from "./audio-clip.js";
export { ClozeMark } from "./cloze.js";
export { LatexBlock, LatexInline } from "./latex.js";
export {
  ResizableImage,
  clampImageDisplayWidth,
  normalizeImageAspectRatio,
  MIN_IMAGE_DISPLAY_WIDTH,
  MAX_IMAGE_DISPLAY_WIDTH,
  type ResizableImageAction,
  type ResizableImageAttributes,
} from "./resizable-image.js";
