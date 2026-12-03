"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { isEditableTarget } from "@/components/workbench/list-keyboard";

/** Narrowest and widest the right-hand panel can be dragged. The CSS also keeps the list at least 360px wide. */
const MIN_PX = 300;
const MAX_PX = 960;
/** Arrow-key step when resizing from the keyboard. */
const KEY_STEP_PX = 24;
/** How long the panel takes to slide open or shut (matches --motion-panel in globals.css). */
const PANEL_MOTION_MS = 180;

function clamp(value: number): number {
  return Math.round(Math.min(MAX_PX, Math.max(MIN_PX, value)));
}

export type BenchPanel = {
  /** Spread on the `.dh-bench` element: the dragged width and whether the panel is open. */
  benchProps: {
    style: CSSProperties | undefined;
    "data-panel": "open" | "closed";
    "data-panel-moving": true | undefined;
  };
  width: number | null;
  setWidth: (next: number, persist?: boolean) => void;
  reset: () => void;
  open: boolean;
  /** Bring the panel back, as when a row is opened. */
  show: () => void;
  close: () => void;
};

const BenchPanelContext = createContext<BenchPanel | null>(null);
export const BenchPanelProvider = BenchPanelContext.Provider;

/** A side panel's dragged width, remembered in this browser under `storageKey`. */
export type PanelWidth = {
  width: number | null;
  setWidth: (next: number, persist?: boolean) => void;
  reset: () => void;
};

export function usePanelWidth(storageKey: string): PanelWidth {
  const [width, setWidthState] = useState<number | null>(null);

  // Read the stored width after mount, so the first render matches the server's,
  // but before paint, so the panel doesn't visibly jump.
  useLayoutEffect(() => {
    try {
      const stored = Number(window.localStorage.getItem(storageKey));
      if (Number.isFinite(stored) && stored > 0) setWidthState(clamp(stored));
    } catch {
      // Storage can be blocked (private mode); the default width still works.
    }
  }, [storageKey]);

  const setWidth = useCallback(
    (next: number, persist = true) => {
      const value = clamp(next);
      setWidthState(value);
      if (!persist) return;
      try {
        window.localStorage.setItem(storageKey, String(value));
      } catch {
        // Ignore storage access issues.
      }
    },
    [storageKey],
  );

  const reset = useCallback(() => {
    setWidthState(null);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage access issues.
    }
  }, [storageKey]);

  return { width, setWidth, reset };
}

/**
 * The workbench panel for one page: its width, remembered in this browser, and
 * whether it is open. It opens every time the page does; Escape or its X closes it.
 */
export function useBenchPanel(page: string): BenchPanel {
  const { width, setWidth, reset } = usePanelWidth(`dh.bench-panel-width.${page}`);
  const [open, setOpen] = useState(true);
  const [moving, setMoving] = useState(false);
  const movingTimer = useRef<number | null>(null);

  // The column only animates while it opens or shuts, never while it is dragged.
  const openRef = useRef(true);
  // The panel's open width, measured as it closes, to hold it at while it slides.
  const [heldWidth, setHeldWidth] = useState<number | null>(null);
  const toggle = useCallback((next: boolean) => {
    if (openRef.current === next) return;
    openRef.current = next;
    if (!next) {
      const panel = document.querySelector<HTMLElement>(".dh-bench > .dh-bench-panel");
      const measured = panel?.getBoundingClientRect().width;
      if (measured) setHeldWidth(measured);
    }
    setOpen(next);
    setMoving(true);
    if (movingTimer.current != null) window.clearTimeout(movingTimer.current);
    movingTimer.current = window.setTimeout(() => setMoving(false), PANEL_MOTION_MS + 40);
  }, []);
  useEffect(() => () => {
    if (movingTimer.current != null) window.clearTimeout(movingTimer.current);
  }, []);

  const show = useCallback(() => toggle(true), [toggle]);
  const close = useCallback(() => {
    // Don't leave keyboard focus inside a panel that is going away: hand it to the list.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".dh-bench-panel")) {
      document
        .querySelector<HTMLElement>(".dh-bench-main [role='list'], .dh-bench-main [role='listbox']")
        ?.focus({ preventScroll: true });
    }
    toggle(false);
  }, [toggle]);

  // Escape closes the panel when nothing nearer wants it: a field being typed in,
  // a dialog, an open menu, a selection to clear, or a panel view to step back from
  // (those call preventDefault, and this listens on window, after document).
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isEditableTarget(event.target)) return;
      if (document.querySelector("[role='dialog'], [aria-modal='true'], .dh-bench [aria-expanded='true']")) return;
      close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  const vars: Record<string, string> = {};
  if (width != null) vars["--dh-bench-panel-width"] = `${width}px`;
  if (heldWidth != null) vars["--dh-bench-panel-held"] = `${heldWidth}px`;
  const style = Object.keys(vars).length > 0 ? (vars as CSSProperties) : undefined;
  return {
    benchProps: { style, "data-panel": open ? "open" : "closed", "data-panel-moving": moving || undefined },
    width,
    setWidth,
    reset,
    open,
    show,
    close,
  };
}

/**
 * The X that closes the workbench panel. Put it last in a panel's head, or with
 * `corner` in an empty panel. Outside a workbench (no provider) it renders nothing.
 */
export function BenchPanelClose({ corner = false }: { corner?: boolean }) {
  const panel = useContext(BenchPanelContext);
  if (!panel) return null;
  return (
    <button
      type="button"
      className={`dh-bench-iconbtn dh-bench-panel__close${corner ? " dh-bench-panel__close--corner" : ""}`}
      aria-label="Close panel"
      title="Close (Esc)"
      onClick={panel.close}
    >
      <i className="ri-close-line" aria-hidden />
    </button>
  );
}

/** The panel's rendered width: the grid's second column. */
function renderedPanelWidth(handle: HTMLElement): number {
  const bench = handle.parentElement;
  if (!bench) return MIN_PX;
  const columns = getComputedStyle(bench).gridTemplateColumns.split(" ");
  const last = Number.parseFloat(columns[columns.length - 1] ?? "");
  return Number.isFinite(last) ? last : MIN_PX;
}

/**
 * An invisible handle on the left edge of a right-hand panel: drag it, or use the
 * arrow keys, to change the panel's width; double-click puts the default back.
 * Render it as a direct child of the grid whose last column is the panel
 * (`.dh-bench`, or `.dh-study` in a study session).
 */
export function BenchResizer({ panel, className = "dh-bench-resizer" }: { panel: PanelWidth; className?: string }) {
  const startRef = useRef<{ x: number; width: number } | null>(null);
  // Pointer moves arrive faster than frames; apply at most one width per frame.
  const pendingRef = useRef<number | null>(null);
  const frameRef = useRef<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const setWidth = panel.setWidth;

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
      aria-label="Resize panel"
      aria-valuenow={panel.width ?? undefined}
      aria-valuemin={MIN_PX}
      aria-valuemax={MAX_PX}
      tabIndex={0}
      className={className}
      data-dragging={dragging}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Capture is best-effort; move/up still arrive without it.
        }
        startRef.current = { x: e.clientX, width: renderedPanelWidth(e.currentTarget) };
        setDragging(true);
        document.body.style.cursor = "col-resize";
        document.body.style.userSelect = "none";
      }}
      onPointerMove={(e) => {
        const start = startRef.current;
        if (!start) return;
        // The panel is on the right, so it grows as the handle moves left.
        pendingRef.current = start.width - (e.clientX - start.x);
        if (frameRef.current != null) return;
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null;
          if (pendingRef.current != null) setWidth(pendingRef.current, false);
        });
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={panel.reset}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const current = panel.width ?? renderedPanelWidth(e.currentTarget);
          setWidth(current + (e.key === "ArrowLeft" ? KEY_STEP_PX : -KEY_STEP_PX));
        } else if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          setWidth(e.key === "Home" ? MIN_PX : MAX_PX);
        }
      }}
    />
  );
}
