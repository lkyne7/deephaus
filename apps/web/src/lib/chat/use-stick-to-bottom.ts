"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Within this distance of the end counts as reading the latest message. */
const NEAR_BOTTOM_PX = 48;

/**
 * Chat scrolling the way Claude does it: the column follows new content (a
 * reply arriving, a progress row growing) while the reader is at the bottom,
 * stops following as soon as they scroll up, and reports when to offer a jump
 * back down.
 */
export function useStickToBottom(scrollRef: RefObject<HTMLElement | null>) {
  const pinnedRef = useRef(true);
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
      pinnedRef.current = near;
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
    el.scrollTop = el.scrollHeight;
    measure();

    return () => {
      resize?.disconnect();
      mutations.disconnect();
      el.removeEventListener("scroll", measure);
      el.removeEventListener("wheel", takeOver);
      el.removeEventListener("touchstart", takeOver);
      el.removeEventListener("keydown", takeOver);
    };
  }, [scrollRef]);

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

  return { atBottom, scrollToBottom };
}
