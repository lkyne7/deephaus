"use client";
import { CardAudioPlayer } from "@/components/card-audio-player";
import { ManagedCardImage } from "@/components/managed-card-image";

import {
  countClozeSteps,
  markdownToRichText,
  normalizeEditorValue,
  richTextToHtmlWithClozeMode,
  type CardRichTextContent,
  type ClozeRenderMode,
} from "@deephaus/rich-text";
import {
  cardMediaDisplayUrlSized,
  parseCardContent,
  type CardMediaDisplaySize,
} from "@deephaus/shared";
import { memo, useMemo, type CSSProperties, type MouseEvent } from "react";
import "./rich-text.css";

type RenderPart =
  | { type: "html"; html: string }
  | { type: "audio"; src: string; title: string }
  | {
      type: "image";
      src: string;
      original: string;
      alt: string;
      displayWidth: number;
      aspectRatio?: number;
    };

export type CardContentRendererProps = {
  content: string | CardRichTextContent | null | undefined;
  /** hidden = cloze blanks, revealed = show cloze text, none = ignore clozes */
  clozeMode?: ClozeRenderMode;
  /** When set in hidden mode, only this cloze ordinal (c1 → 1) is blanked. */
  activeClozeOrd?: number | null;
  /**
   * One-by-one cards, in hidden mode with an asked ordinal: how many of the asked
   * blanks are shown so far, in reading order. The next one is marked.
   */
  clozeRevealed?: number;
  /** Study/review view: hide c1/c2 badges, show colored blanks only. */
  studyView?: boolean;
  /** Resize card-media images via Supabase transforms (Pro). */
  mediaSize?: CardMediaDisplaySize;
  className?: string;
  style?: CSSProperties;
};

/**
 * A click on a card link opens the link (in a new tab; the desktop app sends
 * that to the system browser) and does nothing else: a row it sits in is not
 * selected, and a study card is not revealed or graded.
 */
function keepLinkClickToItself(event: MouseEvent<HTMLDivElement>) {
  const target = event.target as Element | null;
  if (target?.closest?.("a[href]")) event.stopPropagation();
}

/**
 * Read-only card renderer.
 * HTML is generated from structured JSON and sanitized in @deephaus/rich-text
 * before insertion. Only sanitized output is passed to dangerouslySetInnerHTML.
 */
export const CardContentRenderer = memo(function CardContentRenderer({
  content,
  clozeMode = "none",
  activeClozeOrd,
  clozeRevealed,
  studyView = false,
  mediaSize = studyView ? "study" : "preview",
  className,
  style,
}: CardContentRendererProps) {
  const parts = useMemo<RenderPart[]>(() => {
    if (!content) return [];
    const ord = activeClozeOrd != null && activeClozeOrd > 0 ? activeClozeOrd : undefined;
    const stepping = clozeMode === "hidden" && ord != null && clozeRevealed != null;
    // Asked deletions in the text parts already rendered.
    let offset = 0;

    // Object content comes from the editor (no image nodes yet) — render as one block.
    if (typeof content !== "string") {
      const html = richTextToHtmlWithClozeMode(
        normalizeEditorValue(content).json,
        clozeMode,
        ord,
        stepping ? { revealed: clozeRevealed } : undefined,
      );
      return html ? [{ type: "html", html }] : [];
    }

    // String content may embed image markdown (`![](url)`) or <ManagedCardImage> tags that the
    // Tiptap pipeline strips. Split those out so images render alongside rich text.
    return parseCardContent(content).flatMap<RenderPart>((segment) => {
      if (segment.type === "audio") {
        return [{ type: "audio", src: segment.src, title: segment.title }];
      }
      if (segment.type === "image") {
        return [
          {
            type: "image",
            original: segment.src,
            src: cardMediaDisplayUrlSized(segment.src, mediaSize),
            alt: segment.alt,
            displayWidth: segment.displayWidth,
            aspectRatio: segment.aspectRatio,
          },
        ];
      }
      const json = markdownToRichText(segment.value).json;
      const html = richTextToHtmlWithClozeMode(
        json,
        clozeMode,
        ord,
        stepping ? { revealed: clozeRevealed, offset } : undefined,
      );
      if (stepping) offset += countClozeSteps(json, ord);
      return html ? [{ type: "html", html }] : [];
    });
  }, [content, clozeMode, activeClozeOrd, clozeRevealed, mediaSize]);

  if (parts.length === 0) return null;

  return (
    <div
      onClick={keepLinkClickToItself}
      onAuxClick={keepLinkClickToItself}
      className={`dh-card-content-renderer${clozeMode === "hidden" ? " is-hidden" : ""}${clozeMode === "hidden" && clozeRevealed != null ? " is-stepping" : ""}${clozeMode === "revealed" ? " is-revealed" : ""}${studyView ? " is-study" : ""}${className ? ` ${className}` : ""}`}
      style={style}
    >
      {parts.map((part, index) =>
        part.type === "audio" ? (
          <CardAudioPlayer key={index} original={part.src} title={part.title} />
        ) : part.type === "image" ? (
          // Card images are user-uploaded URLs from our storage bucket.
          <ManagedCardImage
            key={index}
            original={part.original}
            src={part.src}
            alt={part.alt}
            className="dh-card-content-renderer__image"
            // The reviewer preloads upcoming images; lazy loading would defer them again.
            loading={studyView ? "eager" : "lazy"}
            style={{
              width: `${part.displayWidth}%`,
              ...(part.aspectRatio ? { aspectRatio: part.aspectRatio } : {}),
            }}
          />
        ) : (
          <div
            key={index}
            className="dh-card-content-renderer__html"
            // Safe: HTML is generated from our Tiptap schema then allowlist-sanitized.
            dangerouslySetInnerHTML={{ __html: part.html }}
          />
        ),
      )}
    </div>
  );
});
