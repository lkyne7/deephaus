"use client";

import type { Editor } from "@tiptap/core";
import { setFigureBadges, type FigureBadge } from "@deephaus/rich-text";
import { useEffect } from "react";

type SourceFiguresResponse = {
  figures: { imageUrl: string; labels: number; sample: string[] }[];
  total: number;
  scanned: number;
  done: boolean;
};

/** Wait after a failed scan before trying again, then give up for this visit. */
const RETRY_DELAY_MS = 15_000;
const MAX_FAILURES = 3;
const MAX_PREFER = 50;

/** Pictures in the editor that are on screen (or nearly), in document order. */
function visibleImageUrls(editor: Editor): string[] {
  const root = editor.view.dom;
  let scroller: HTMLElement | null = root.parentElement;
  while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
  const margin = (view.bottom - view.top) * 1.5;
  const urls: string[] = [];
  for (const image of root.querySelectorAll<HTMLImageElement>("img")) {
    const rect = image.getBoundingClientRect();
    if (rect.bottom < view.top - margin || rect.top > view.bottom + margin) continue;
    const src = image.getAttribute("src");
    if (src && !urls.includes(src)) urls.push(src);
    if (urls.length >= MAX_PREFER) break;
  }
  return urls;
}

function applyBadges(editor: Editor, result: SourceFiguresResponse) {
  const badges = new Map<string, FigureBadge>();
  for (const figure of result.figures) badges.set(figure.imageUrl, { labels: figure.labels, sample: figure.sample });
  setFigureBadges(editor, badges);
}

async function call(sourceId: string, init?: RequestInit): Promise<SourceFiguresResponse | null> {
  const response = await fetch(`/api/sources/${sourceId}/figures`, { credentials: "include", ...init });
  if (!response.ok) return null;
  return (await response.json()) as SourceFiguresResponse;
}

/**
 * Badges labelled diagrams in an open source document. Shows what the figure
 * finder already knows, then, while the document stays open, asks it to read
 * the pictures it hasn't seen yet, on-screen pictures first. Free for the
 * person: the finder runs OCR only, never a model.
 */
export function useSourceFigures(editor: Editor | null, sourceId: string, enabled: boolean): void {
  useEffect(() => {
    if (!enabled || !editor || editor.isDestroyed) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      });

    void (async () => {
      let result = await call(sourceId, { signal: controller.signal }).catch(() => null);
      if (cancelled || editor.isDestroyed) return;
      if (result) applyBadges(editor, result);
      // A document without pictures, or one already read, needs nothing more.
      if (result && (result.total === 0 || result.done)) return;

      let failures = 0;
      while (!cancelled && !editor.isDestroyed) {
        result = await call(sourceId, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ prefer: visibleImageUrls(editor) }),
          signal: controller.signal,
        }).catch(() => null);
        if (cancelled || editor.isDestroyed) return;
        if (!result) {
          failures += 1;
          if (failures >= MAX_FAILURES) return;
          await sleep(RETRY_DELAY_MS);
          continue;
        }
        failures = 0;
        applyBadges(editor, result);
        if (result.done) return;
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [editor, enabled, sourceId]);
}
