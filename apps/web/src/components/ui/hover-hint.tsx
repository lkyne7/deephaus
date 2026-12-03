"use client";

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import "./hover-hint.css";

export type HintPlacement = "above" | "below";
export type HintPoint = { top: number; left: number; placement: HintPlacement };

/**
 * The small dark label that shows over a button while it is hovered or
 * focused from the keyboard, naming what it does and its keyboard shortcut.
 * The editor's formatting buttons, Make cards, Ask and the Create top bar all
 * use it, so the shortcut lives here and not on the button.
 */
export function useHoverHint<T extends HTMLElement>(
  options: {
    placement?: HintPlacement;
    /** Measure the first child instead (for a `display: contents` wrapper, which has no box). */
    measureChild?: boolean;
  } = {},
): {
  ref: RefObject<T | null>;
  bind: {
    onMouseEnter: () => void;
    onMouseLeave: () => void;
    onFocus: (event: React.FocusEvent) => void;
    onBlur: () => void;
    onMouseDown: () => void;
  };
  at: HintPoint | null;
} {
  const { placement = "above", measureChild = false } = options;
  const ref = useRef<T>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<HintPoint | null>(null);

  useLayoutEffect(() => {
    if (!open || !ref.current) {
      setAt(null);
      return;
    }
    const update = () => {
      const el = measureChild ? ref.current?.firstElementChild : ref.current;
      const rect = el?.getBoundingClientRect();
      if (!rect) return;
      setAt({
        top: placement === "below" ? rect.bottom + 6 : rect.top - 6,
        left: rect.left + rect.width / 2,
        placement,
      });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [open, placement, measureChild]);

  return {
    ref,
    bind: {
      onMouseEnter: () => setOpen(true),
      onMouseLeave: () => setOpen(false),
      // Only keyboard focus: focus that comes back after a menu closes, or from a click, shows nothing.
      onFocus: (event) => {
        if ((event.target as Element).matches?.(":focus-visible")) setOpen(true);
      },
      onBlur: () => setOpen(false),
      // A click opens a menu or does the thing; the label would only sit in the way.
      onMouseDown: () => setOpen(false),
    },
    at,
  };
}

export function HoverHint({
  at,
  label,
  shortcut,
}: {
  at: HintPoint | { top: number; left: number } | null;
  label: string;
  shortcut?: string;
}) {
  if (!at || typeof document === "undefined") return null;
  const below = "placement" in at && at.placement === "below";
  return createPortal(
    <span
      className={`dh-rt-btn-hover-label is-visible${below ? " is-below" : ""}`}
      role="tooltip"
      style={{ top: at.top, left: at.left }}
    >
      <span>{label}</span>
      {shortcut ? <span className="dh-rt-btn-hover-shortcut">{shortcut}</span> : null}
    </span>,
    document.body,
  );
}

/**
 * Puts a hover label on whatever it wraps (a button, a menu's trigger)
 * without changing its layout: the wrapper is `display: contents`.
 */
export function Hint({
  label,
  shortcut,
  placement = "below",
  children,
}: {
  label: string;
  shortcut?: string;
  placement?: HintPlacement;
  children: ReactNode;
}) {
  const hint = useHoverHint<HTMLSpanElement>({ placement, measureChild: true });
  return (
    <span ref={hint.ref} className="dh-hint" {...hint.bind}>
      {children}
      <HoverHint at={hint.at} label={label} shortcut={shortcut} />
    </span>
  );
}
