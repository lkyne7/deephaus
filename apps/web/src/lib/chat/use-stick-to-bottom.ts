"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Within this distance of the end counts as reading the latest message. */
const NEAR_BOTTOM_PX = 48;

/**
 * Chat scrolling the way Claude does it: the column follows new content (a
 * reply arriving, a progress row growing) while the reader is at the bottom,
 * stops following as soon as they scroll up, and reports when to offer a jump
 * back down.
 *
 * `startAtTop` is for a column that opens with something to read from its start
 * (an explanation): it follows only once the reader has gone to the end.
 */
export function useStickToBottom(
  scrollRef: RefObject<HTMLElement | null>,
  { startAtTop = false }: { startAtTop?: boolean } = {},
) {
  const pinnedRef = useRef(!startAtTop);
  /** A smooth scroll we started is still travelling; don't read it as the reader leaving. */
  const travellingRef = useRef(false);
  const [atBottom, setAtBottom] = useState(true);

  const distanceFromEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const measure = () => {
      const near = distanceFromEnd(el) <= NEAR_BOTTOM_PX;
      if (near) travellingRef.current = false;
      if (travellingRef.current) return;
      // With nothing to scroll yet, "at the end" says nothing about the reader.
      pinnedRef.current = near && (!startAtTop || el.scrollHeight > el.clientHeight);
      setAtBottom(near);
    };
    // A wheel, touch or key press is the reader taking over from our scroll.
    const takeOver = () => {
      travellingRef.current = false;
    };
    const follow = () => {
      if (pinnedRef.current) el.scrollTop = el.scrollHeight;
      else measure();
    };

    // Without ResizeObserver (old browsers, tests) it still follows new messages.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    const observeChildren = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(el);
      for (const child of Array.from(el.children)) resize.observe(child);
    };
    const mutations = new MutationObserver(() => {
      observeChildren();
      follow();
    });

    observeChildren();
    mutations.observe(el, { childList: true });
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("wheel", takeOver, { passive: true });
    el.addEventListener("touchstart", takeOver, { passive: true });
    el.addEventListener("keydown", takeOver);
    if (!startAtTop) el.scrollTop = el.scrollHeight;
    measure();

    return () => {
      resize?.disconnect();
      mutations.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", takeOver);
      el.removeEventListener("touchstart", takeOver);
      el.removeEventListener("keydown", takeOver);
    };
  }, [scrollRef, startAtTop]);

  /** Back to the newest message, and keep following from there. */
  const scrollToBottom = useCallback(
    (smooth = true) => {
      const el = scrollRef.current;
      if (!el) return;
      pinnedRef.current = true;
      setAtBottom(true);
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      travellingRef.current = smooth && !reduce && distanceFromEnd(el) > NEAR_BOTTOM_PX;
      el.scrollTo({ top: el.scrollHeight, behavior: travellingRef.current ? "smooth" : "auto" });
    },
    [scrollRef],
  );

  /** New content to read from its start: stop following until the reader reaches the end. */
  const scrollToTop = useCallback(() => {
    pinnedRef.current = false;
    travellingRef.current = false;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [scrollRef]);

  return { atBottom, scrollToBottom, scrollToTop };
}
