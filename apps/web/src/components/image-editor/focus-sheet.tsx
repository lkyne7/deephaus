"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "../image-occlusion/image-occlusion.css";
import { PAD_BOTTOM, PAD_TOP, PAD_X, type ImageZoom } from "./use-image-zoom";

type Props = {
  /** Accessible name of the dialog. */
  label: string;
  title: ReactNode;
  subtitle?: ReactNode;
  /** Buttons at the right of the header. */
  actions: ReactNode;
  /** What's in the floating control bar. */
  bar: ReactNode;
  /** A column to the right of the picture. */
  side?: ReactNode;
  /** The picture; its element carries `data-zoom-frame`. */
  children: ReactNode;
  zoom: ImageZoom;
  /** Saving: the sheet can't be closed. */
  busy?: boolean;
  /** Clicking beside the sheet closes it. Off when that would lose work. */
  closeOnScrim?: boolean;
  onClose: () => void;
  /** The editor's own keys, asked before the sheet's. Return true when the key was used. */
  onKey?: (event: KeyboardEvent<HTMLDivElement>) => boolean;
};

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
  );
}

/**
 * The full-screen sheet for working on a picture: a header, the picture on a
 * quiet well with zoom and pan, and a floating control bar. The occlusion
 * editor and the image editor are both built on it.
 */
export function FocusSheet({
  label,
  title,
  subtitle,
  actions,
  bar,
  side,
  children,
  zoom,
  busy = false,
  closeOnScrim = true,
  onClose,
  onKey,
}: Props) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [pan, setPan] = useState<{ id: number; x: number; y: number; left: number; top: number } | null>(null);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const opener = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  if (typeof document === "undefined") return null;

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Keys pressed here are for this sheet, not for the study page or panel underneath.
    event.stopPropagation();
    if (event.defaultPrevented) return;
    if (!isTypingTarget(event.target) || event.key === "Escape") {
      if (onKey?.(event)) {
        event.preventDefault();
        return;
      }
    }
    if (event.key === "Escape") {
      if (!busy) onClose();
      return;
    }
    if (isTypingTarget(event.target)) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      if (event.key === "=" || event.key === "+") {
        event.preventDefault();
        zoom.zoomBy(1);
      } else if (event.key === "-") {
        event.preventDefault();
        zoom.zoomBy(-1);
      } else if (event.key === "0") {
        event.preventDefault();
        zoom.fit();
      }
      return;
    }
    if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      if (!event.repeat) setSpaceHeld(true);
    }
  }

  return createPortal(
    <div className="io-focus" role="dialog" aria-modal="true" aria-label={label}>
      <div className="io-focus__scrim" onClick={() => !busy && closeOnScrim && onClose()} />
      <div
        ref={sheetRef}
        className="io-focus__sheet"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onKeyUp={(event) => {
          if (event.key === " ") setSpaceHeld(false);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSpaceHeld(false);
        }}
      >
        <header className="io-focus__head">
          <button type="button" className="io-icon-btn io-icon-btn--lg" aria-label="Close editor" onClick={onClose} disabled={busy}>
            <i className="ri-close-line" aria-hidden />
          </button>
          <div className="io-focus__title">
            {title}
            {subtitle ? <span className="io-focus__sub">{subtitle}</span> : null}
          </div>
          <span className="io-spacer" />
          {actions}
        </header>

        <div className="io-focus__body">
          <div className="io-focus__canvas">
            <div
              ref={zoom.scrollRef}
              className={`io-focus__scroll${spaceHeld ? " is-pan-ready" : ""}${pan ? " is-panning" : ""}`}
              onPointerDownCapture={(event) => {
                // Hold Space, or use the middle button, to drag the picture around instead of drawing.
                if (!(spaceHeld || event.button === 1)) return;
                event.preventDefault();
                event.stopPropagation();
                const el = event.currentTarget;
                el.setPointerCapture(event.pointerId);
                setPan({ id: event.pointerId, x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop });
              }}
              onPointerMove={(event) => {
                if (!pan || event.pointerId !== pan.id) return;
                event.currentTarget.scrollLeft = pan.left - (event.clientX - pan.x);
                event.currentTarget.scrollTop = pan.top - (event.clientY - pan.y);
              }}
              onPointerUp={(event) => {
                if (pan && event.pointerId === pan.id) setPan(null);
              }}
              onPointerCancel={() => setPan(null)}
            >
              <div className="io-focus__pan" style={{ padding: `${PAD_TOP}px ${PAD_X}px ${PAD_BOTTOM - 48}px` }}>
                {children}
              </div>
            </div>

            <div className="io-bar" role="toolbar" aria-label="Picture controls">
              {bar}
            </div>
          </div>
          {side}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Zoom out, the zoom level (click to fit) and zoom in, for the end of the control bar. */
export function ZoomControls({ zoom }: { zoom: ImageZoom }) {
  const zoomLabel = `${Math.round(zoom.scale * 100)}%`;
  return (
    <>
      <button type="button" className="io-bar__btn" aria-label="Zoom out" title="Zoom out (⌘−)" disabled={!zoom.canZoomOut} onClick={() => zoom.zoomBy(-1)}>
        <i className="ri-subtract-line" aria-hidden />
      </button>
      <button
        type="button"
        className="io-bar__zoom"
        aria-pressed={zoom.fitted}
        aria-label={zoom.fitted ? `Fitted to the window, ${zoomLabel}` : `${zoomLabel}. Fit to the window`}
        title={zoom.fitted ? "Fitted to the window" : "Fit to the window (⌘0)"}
        onClick={zoom.fit}
      >
        {zoomLabel}
      </button>
      <button type="button" className="io-bar__btn" aria-label="Zoom in" title="Zoom in (⌘+)" disabled={!zoom.canZoomIn} onClick={() => zoom.zoomBy(1)}>
        <i className="ri-add-line" aria-hidden />
      </button>
    </>
  );
}
