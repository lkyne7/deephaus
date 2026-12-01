"use client";

import type { Editor } from "@tiptap/react";
import { useEffect } from "react";

/** Documents with more top-level blocks than this get the window below. */
export const BLOCK_WINDOW_MIN_BLOCKS = 1_000;
/** Blocks kept "auto" on each side of the ones on screen. */
const MARGIN = 400;
/**
 * Move the window once the screen comes this close to either edge of it. Each
 * move restyles every block (15-30 ms on a textbook), so it moves in big steps.
 */
const SLACK = 200;
/** How long after the last scroll the text takes the pointer again. */
const SCROLL_IDLE_MS = 150;

/** First top-level block whose bottom edge is at or below `y` (viewport px). */
function blockAt(blocks: HTMLCollection, y: number): number {
  let low = 0;
  let high = blocks.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (blocks[mid]!.getBoundingClientRect().bottom < y) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Keeps a long source (a whole textbook is 11,000+ blocks) light to scroll.
 *
 * Every block has `content-visibility: auto` so off-screen blocks skip layout
 * and paint, but Chrome then re-checks every one of them against the viewport
 * on each frame that scrolls or changes layout: about 40% of the main thread
 * while scrolling a textbook. Here only the blocks near the screen stay
 * `auto`; the rest are `hidden`, which Chrome doesn't check, and keep their
 * remembered sizes. One stylesheet rule (an nth-child range) marks the
 * window, so ProseMirror's DOM is never touched, and it is rewritten only when
 * the screen nears its edge.
 *
 * While scrolling, a transparent shield sits over the text (`data-scrolling`
 * shows it), so the pointer lands on the shield: Chrome stops there instead of
 * hit-testing the whole book and firing hover events at every scroll step.
 * The shield is inside the scroller, so the wheel still scrolls it.
 */
export function useBlockWindow(container: HTMLElement | null, editor: Editor | null): void {
  useEffect(() => {
    if (!container || !editor || editor.isDestroyed) return;
    const root = editor.view.dom;
    const style = document.createElement("style");
    style.dataset.blockWindow = "";
    document.head.appendChild(style);

    let range: [number, number] | null = null;
    let frame = 0;
    let idleTimer: number | null = null;
    let scrolling = false;

    const update = () => {
      frame = 0;
      const blocks = root.children;
      const count = blocks.length;
      if (count < BLOCK_WINDOW_MIN_BLOCKS) {
        if (range) {
          range = null;
          style.textContent = "";
          delete container.dataset.blockWindow;
        }
        return;
      }
      const box = container.getBoundingClientRect();
      const first = blockAt(blocks, box.top);
      const last = blockAt(blocks, box.bottom);
      if (range && first - range[0] >= SLACK && range[1] - last >= SLACK) return;
      const start = Math.max(0, first - MARGIN);
      const end = Math.min(count - 1, last + MARGIN);
      if (range && range[0] === start && range[1] === end) return;
      range = [start, end];
      style.textContent = `.dh-source-doc__content[data-block-window] .ProseMirror > :nth-child(n+${start + 1}):nth-child(-n+${end + 1}) { content-visibility: auto; }`;
      container.dataset.blockWindow = "";
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    const onScroll = () => {
      schedule();
      if (!scrolling) {
        scrolling = true;
        container.dataset.scrolling = "";
      }
      if (idleTimer != null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        idleTimer = null;
        scrolling = false;
        delete container.dataset.scrolling;
      }, SCROLL_IDLE_MS);
    };

    const sizeShield = () => container.style.setProperty("--dh-scroll-shield-height", `${container.clientHeight}px`);
    sizeShield();
    update();
    container.addEventListener("scroll", onScroll, { passive: true });
    // Edits add and remove blocks; the window shifts with them.
    editor.on("update", schedule);
    const resize = new ResizeObserver(() => {
      sizeShield();
      schedule();
    });
    resize.observe(container);

    return () => {
      container.removeEventListener("scroll", onScroll);
      editor.off("update", schedule);
      resize.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (idleTimer != null) window.clearTimeout(idleTimer);
      style.remove();
      delete container.dataset.blockWindow;
      delete container.dataset.scrolling;
      container.style.removeProperty("--dh-scroll-shield-height");
    };
  }, [container, editor]);
}
