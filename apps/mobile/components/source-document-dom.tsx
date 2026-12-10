"use dom";

import { sourceDocToHtml } from "@deephaus/rich-text";
import type { JSONContent } from "@tiptap/core";
import type { DOMProps } from "expo/dom";
import { useEffect, useMemo, type MouseEvent } from "react";
import { addKatexFonts } from "@/components/katex-fonts";
import "katex/dist/katex.min.css";
import "./source-document.css";

export type SourceDocumentTheme = {
  scheme: "light" | "dark";
  text: string;
  muted: string;
  link: string;
  border: string;
  codeBg: string;
  surface: string;
};

type Props = {
  /** A source document as GET /api/sources/:id/document returns it. */
  doc: JSONContent;
  theme: SourceDocumentTheme;
  /** Taps on links go to the app, which opens http(s) links in the in-app browser. */
  onOpenLink: (href: string) => void | Promise<void>;
  dom?: DOMProps;
};

/**
 * A source's extracted text, read-only: the web's source document rendered by the
 * shared Tiptap schema inside a web view, so headings, lists, tables, figures and
 * formulas look as they do on the web. The web view scrolls itself, which keeps a
 * whole textbook off the native layout.
 */
export default function SourceDocumentView({ doc, theme, onOpenLink }: Props) {
  const html = useMemo(() => {
    try {
      return sourceDocToHtml(doc);
    } catch {
      return "<p>This source couldn’t be shown.</p>";
    }
  }, [doc]);

  useEffect(addKatexFonts, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.colorScheme = theme.scheme;
    root.style.setProperty("--dh-text", theme.text);
    root.style.setProperty("--dh-muted", theme.muted);
    root.style.setProperty("--dh-link", theme.link);
    root.style.setProperty("--dh-border", theme.border);
    root.style.setProperty("--dh-code-bg", theme.codeBg);
    root.style.setProperty("--dh-surface", theme.surface);
  }, [theme]);

  function handleClick(event: MouseEvent<HTMLElement>) {
    const anchor = (event.target as HTMLElement).closest("a");
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) void onOpenLink(href);
  }

  return (
    <article className="dh-source" onClick={handleClick} dangerouslySetInnerHTML={{ __html: html }} />
  );
}
