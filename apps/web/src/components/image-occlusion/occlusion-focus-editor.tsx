"use client";

import { occlusionMode, type OcclusionMode } from "@deephaus/shared";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { MAX_ZOOM, MIN_ZOOM, stepZoom } from "@/lib/pdf-viewer/helpers";
import { OcclusionCanvas } from "./occlusion-canvas";
import { OCCLUSION_MODE_OPTIONS } from "./occlusion-modes";
import type { OcclusionEditorState } from "./use-occlusion-editor";
import "./image-occlusion.css";

type Props = {
  editor: OcclusionEditorState;
  title: string;
  subtitle: string;
  /** When set, the title is an editable field. */
  onTitleChange?: (title: string) => void;
  onClose: () => void;
  onDetect?: () => void;
  detecting?: boolean;
  disabled?: boolean;
  primaryLabel: string;
  onPrimary: () => void;
  primaryDisabled?: boolean;
  primaryBusy?: boolean;
  error?: string | null;
};

/** Room around the picture in the zoom area: sides, top, and bottom (over the control bar and tip). */
const PAD_X = 32;
const PAD_TOP = 28;
const PAD_BOTTOM = 112;

type Anchor = { fx: number; fy: number; vx: number; vy: number };

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)
  );
}

/**
 * Zoom for the focus editor's picture: the size that fits the pane, a chosen
 * scale (null while fitted), and zooming that keeps a point still: the pointer
 * for the wheel, the middle of the pane for the buttons.
 */
function useImageZoom(imageUrl: string | undefined) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const anchorRef = useRef<Anchor | null>(null);

  useEffect(() => {
    setNatural(null);
    setChosen(null);
    if (!imageUrl) return;
    let live = true;
    const image = new Image();
    image.onload = () => {
      if (live && image.naturalWidth > 0) setNatural({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.src = imageUrl;
    return () => {
      live = false;
    };
  }, [imageUrl]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // The scroll box mounts with the picture, so measure again when it arrives.
  }, [imageUrl]);

  const fitScale =
    natural && viewport
      ? Math.max(
          0.01,
          Math.min(
            MAX_ZOOM,
            (viewport.width - PAD_X * 2) / natural.width,
            (viewport.height - PAD_TOP - PAD_BOTTOM) / natural.height,
          ),
        )
      : 1;
  const scale = chosen ?? fitScale;
  const minScale = Math.min(MIN_ZOOM, fitScale);
  const fitted = chosen === null || Math.abs(chosen - fitScale) < 0.005;

  const zoomTo = useCallback(
    (next: number | null, point?: { clientX: number; clientY: number }) => {
      const el = scrollRef.current;
      const frame = el?.querySelector<HTMLElement>(".io-frame");
      if (el && frame) {
        const box = el.getBoundingClientRect();
        const f = frame.getBoundingClientRect();
        const vx = point ? point.clientX - box.left : el.clientWidth / 2;
        const vy = point ? point.clientY - box.top : el.clientHeight / 2;
        anchorRef.current = {
          fx: f.width ? (box.left + vx - f.left) / f.width : 0.5,
          fy: f.height ? (box.top + vy - f.top) / f.height : 0.5,
          vx,
          vy,
        };
      }
      setChosen(next === null ? null : Math.min(MAX_ZOOM, Math.max(minScale, next)));
    },
    [minScale],
  );

  // After a zoom, scroll so the anchored point of the picture is back under the pointer.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const el = scrollRef.current;
    const frame = el?.querySelector<HTMLElement>(".io-frame");
    anchorRef.current = null;
    if (!anchor || !el || !frame) return;
    const box = el.getBoundingClientRect();
    const f = frame.getBoundingClientRect();
    el.scrollLeft += f.left + anchor.fx * f.width - (box.left + anchor.vx);
    el.scrollTop += f.top + anchor.fy * f.height - (box.top + anchor.vy);
  }, [scale]);

  // Pinch, or ⌘/Ctrl with the wheel, zooms the picture instead of the page.
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY / 200);
      zoomTo(scaleRef.current * factor, event);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomTo, imageUrl]);

  const imageSize = natural ? { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) } : null;

  return {
    scrollRef,
    imageSize,
    scale,
    fitted,
    canZoomOut: scale > minScale + 0.005,
    canZoomIn: scale < MAX_ZOOM - 0.005,
    zoomBy: (direction: 1 | -1) => zoomTo(Math.max(minScale, stepZoom(scale, direction))),
    fit: () => zoomTo(null),
    zoomTo,
  };
}

/**
 * The full-screen occlusion editor: a big picture on the left, the cards it
 * makes on the right. Opened from the Cards panel's expand button, and used
 * directly when making a card from a picture in a source.
 */
export function OcclusionFocusEditor({
  editor,
  title,
  subtitle,
  onTitleChange,
  onClose,
  onDetect,
  detecting = false,
  disabled = false,
  primaryLabel,
  onPrimary,
  primaryDisabled = false,
  primaryBusy = false,
  error,
}: Props) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const zoom = useImageZoom(editor.data?.imageUrl);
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

  const data = editor.data;
  if (!data || typeof document === "undefined") return null;
  const mode = occlusionMode(data);
  const zoomLabel = `${Math.round(zoom.scale * 100)}%`;

  return createPortal(
    <div className="io-focus" role="dialog" aria-modal="true" aria-label={`Edit masks: ${title || "image occlusion"}`}>
      <div className="io-focus__scrim" onClick={() => !primaryBusy && onClose()} />
      <div
        ref={sheetRef}
        className="io-focus__sheet"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.defaultPrevented) return;
          if (event.key === "Escape") {
            if (editor.selected) editor.select(null);
            else if (!primaryBusy) onCloseRef.current();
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
        }}
        onKeyUp={(event) => {
          if (event.key === " ") setSpaceHeld(false);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSpaceHeld(false);
        }}
      >
        <header className="io-focus__head">
          <button type="button" className="io-icon-btn io-icon-btn--lg" aria-label="Close editor" onClick={onClose} disabled={primaryBusy}>
            <i className="ri-close-line" aria-hidden />
          </button>
          <div className="io-focus__title">
            {onTitleChange ? (
              <label>
                <span className="io-sr">Card title</span>
                <input value={title} placeholder="Card title (optional)" onChange={(event) => onTitleChange(event.target.value)} disabled={disabled} />
              </label>
            ) : (
              <span className="io-focus__name">{title || "Image occlusion"}</span>
            )}
            <span className="io-focus__sub">{subtitle}</span>
          </div>
          <span className="io-spacer" />
          <button type="button" className="btn btn-primary" disabled={primaryDisabled || primaryBusy || detecting} onClick={onPrimary}>
            {primaryBusy ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            {primaryLabel}
          </button>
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
                <OcclusionCanvas
                  editor={editor}
                  variant="focus"
                  disabled={disabled}
                  detecting={detecting}
                  imageSize={zoom.imageSize}
                  maxImageHeight="calc(100vh - 40px - 64px - 110px)"
                />
              </div>
            </div>

            <div className="io-bar" role="toolbar" aria-label="Picture controls">
              {onDetect ? (
                <>
                  <button type="button" className="io-bar__text" disabled={disabled || detecting} onClick={onDetect}>
                    <i className={detecting ? "ri-loader-4-line icon-spin" : "ri-sparkling-2-line"} aria-hidden />
                    {detecting ? "Finding labels…" : "Detect labels"}
                  </button>
                  <span className="io-bar__sep" aria-hidden />
                </>
              ) : null}
              <div className="io-bar__mode">
                <UntitledMenuSelect
                  icon="ri-eye-off-line"
                  value={mode}
                  options={OCCLUSION_MODE_OPTIONS}
                  onChange={(value) => editor.setMode(value as OcclusionMode)}
                  disabled={disabled}
                  aria-label="While studying"
                  title="While studying"
                  placement="above"
                  menuWidth={270}
                />
              </div>
              <span className="io-bar__sep" aria-hidden />
              <button type="button" className="io-bar__btn" aria-label="Undo" title="Undo (⌘Z)" disabled={!editor.canUndo || disabled} onClick={editor.undo}>
                <i className="ri-arrow-go-back-line" aria-hidden />
              </button>
              <button type="button" className="io-bar__btn" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!editor.canRedo || disabled} onClick={editor.redo}>
                <i className="ri-arrow-go-forward-line" aria-hidden />
              </button>
              <span className="io-bar__sep" aria-hidden />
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
            </div>
          </div>

          <aside className="io-focus__side" aria-label="Cards from this picture">
            <div className="io-focus__count">
              <span>
                {editor.groups.length} card{editor.groups.length === 1 ? "" : "s"}
              </span>
              <span>In reading order</span>
            </div>
            <ul className="io-cards">
              {editor.groups.length === 0 ? (
                <li className="io-cards__empty">Drag on the picture to cover a label{onDetect ? ", or use Detect labels" : ""}.</li>
              ) : (
                editor.groups.map((group) => {
                  const active = group.rects.some((rect) => rect.id === editor.selectedId);
                  const hasHint = group.rects.some((rect) => rect.hint?.trim());
                  return (
                    <li key={group.ord}>
                      <button type="button" className={`io-cards__row${active ? " is-active" : ""}`} onClick={() => editor.select(group.rects[0]!.id)}>
                        <span className={`io-num${active ? " is-active" : ""}`}>{group.ord}</span>
                        <span className={`io-cards__label${group.label ? "" : " is-empty"}`}>{group.label || "No answer yet"}</span>
                        {group.rects.length > 1 ? <span className="io-tag">{group.rects.length} boxes</span> : null}
                        {hasHint ? <span className="io-tag">Hint</span> : null}
                      </button>
                    </li>
                  );
                })
              )}
            </ul>
            {error ? (
              <p className="io-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="io-focus__foot">
              <i className="ri-check-line" aria-hidden /> Exports to Anki as an Image Occlusion note
            </div>
          </aside>
        </div>
      </div>
    </div>,
    document.body,
  );
}
