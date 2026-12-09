"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** Arrow-key step when resizing a pane from the keyboard. */
const KEY_STEP_PX = 24;

export type PaneWidth = {
  width: number;
  /** `persist: false` skips saving it, for the moves in the middle of a drag. */
  setWidth: (next: number, persist?: boolean) => void;
  reset: () => void;
};

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

/** A pane width in px, kept between `min` and `max` and remembered in this browser. */
export function usePaneWidth(storageKey: string, initial: number, min: number, max: number): PaneWidth {
  const [width, setWidthState] = useState(initial);

  // Read the stored width after mount, so the first render matches the server's,
  // but before paint, so the columns don't visibly jump.
  useLayoutEffect(() => {
    try {
      const stored = Number(window.localStorage.getItem(storageKey));
      if (Number.isFinite(stored) && stored > 0) setWidthState(clamp(stored, min, max));
    } catch {
      // Storage can be blocked (private mode); the default width still works.
    }
  }, [storageKey, min, max]);

  const setWidth = useCallback(
    (next: number, persist = true) => {
      const value = clamp(next, min, max);
      setWidthState(value);
      if (!persist) return;
      try {
        window.localStorage.setItem(storageKey, String(value));
      } catch {
        // Ignore storage access issues.
      }
    },
    [storageKey, min, max],
  );

  const reset = useCallback(() => {
    setWidthState(initial);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage access issues.
    }
  }, [storageKey, initial]);

  return { width, setWidth, reset };
}

type Props = {
  pane: PaneWidth;
  min: number;
  max: number;
  /**
   * Which pane this handle sizes: "before" grows as the handle moves right
   * (a left-hand column), "after" grows as it moves left (a right-hand column).
   */
  side: "before" | "after";
  label: string;
  className?: string;
};

/** The hairline between two Create columns; drag, arrow keys, or double-click to reset. */
export function PaneSplitter({ pane, min, max, side, label, className }: Props) {
  const startRef = useRef<{ x: number; width: number } | null>(null);
  // Pointer moves arrive faster than frames; apply at most one width per frame,
  // since each one re-renders and re-lays out the whole Create page.
  const pendingRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = side === "before" ? 1 : -1;
  const setWidth = pane.setWidth;

  const end = useCallback(() => {
    if (frameRef.current != null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
    // Save the final width once, rather than on every move.
    if (startRef.current && pendingRef.current != null) setWidth(pendingRef.current);
    pendingRef.current = null;
    startRef.current = null;
    setDragging(false);
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
  }, [setWidth]);

  useEffect(() => end, [end]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={pane.width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      className={`dhc-workspace__splitter${className ? ` ${className}` : ""}`}
      data-dragging={dragging}
      onPointerDown={(e) => {
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Capture is best-effort; move/up still arrive without it.
        }
        startRef.current = { x: e.clientX, width: pane.width };
        setDragging(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(e) => {
        const start = startRef.current;
        if (!start) return;
        pendingRef.current = start.width + (e.clientX - start.x) * direction;
        if (frameRef.current != null) return;
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null;
          if (pendingRef.current != null) setWidth(pendingRef.current, false);
        });
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={pane.reset}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const towardRight = e.key === "ArrowRight" ? 1 : -1;
          pane.setWidth(pane.width + towardRight * direction * KEY_STEP_PX);
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          pane.setWidth(e.key === "Home" ? min : max);
        }
      }}
    >
      <span />
    </div>
  );
}
