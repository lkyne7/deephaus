"use client";

import { clamp01, occlusionRectOrd, type OcclusionRect } from "@deephaus/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { OcclusionMaskPopover } from "./occlusion-mask-popover";
import type { OcclusionBox, OcclusionEditorState } from "./use-occlusion-editor";

type Handle = "nw" | "ne" | "sw" | "se";
type Drag =
  | { kind: "draw"; start: { x: number; y: number }; box: OcclusionBox }
  | { kind: "move"; id: string; start: { x: number; y: number }; origin: OcclusionBox; box: OcclusionBox; moved: boolean }
  | { kind: "resize"; id: string; handle: Handle; origin: OcclusionBox; box: OcclusionBox };

const MIN_SIZE = 0.012;
const HANDLES: Handle[] = ["nw", "ne", "sw", "se"];

function boxFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): OcclusionBox {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
}

function boxOf(rect: OcclusionRect): OcclusionBox {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

function resizeBox(origin: OcclusionBox, handle: Handle, p: { x: number; y: number }): OcclusionBox {
  const left = handle.includes("w") ? Math.min(p.x, origin.x + origin.width - MIN_SIZE) : origin.x;
  const top = handle.includes("n") ? Math.min(p.y, origin.y + origin.height - MIN_SIZE) : origin.y;
  const right = handle.includes("e") ? Math.max(p.x, origin.x + MIN_SIZE) : origin.x + origin.width;
  const bottom = handle.includes("s") ? Math.max(p.y, origin.y + MIN_SIZE) : origin.y + origin.height;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function boxStyle(box: OcclusionBox): React.CSSProperties {
  return { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` };
}

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
}

type Props = {
  editor: OcclusionEditorState;
  disabled?: boolean;
  detecting?: boolean;
  /** "panel" is the compact in-place editor; "focus" the full-screen one. */
  variant: "panel" | "focus";
  /** CSS max-height for the picture, so it fits its container. */
  maxImageHeight?: string;
  /** Hide the popover (the focus editor edits in its side list instead). */
  showPopover?: boolean;
  /** An exact picture size in CSS pixels, for a zoomed view; overrides maxImageHeight. */
  imageSize?: { width: number; height: number } | null;
};

/**
 * The picture with its masks. Drag on the picture to draw a box, drag a box to
 * move it, drag a corner to resize it. ⌫ deletes, arrows nudge, ⌘Z undoes.
 */
export function OcclusionCanvas({
  editor,
  disabled = false,
  detecting = false,
  variant,
  maxImageHeight,
  showPopover = true,
  imageSize,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const data = editor.data;

  const toNorm = useCallback((clientX: number, clientY: number) => {
    const box = wrapRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0 };
    return { x: clamp01((clientX - box.left) / box.width), y: clamp01((clientY - box.top) / box.height) };
  }, []);

  /**
   * Keep an answer still being typed. The press that starts a drag closes the
   * popover, and a field that is taken away never gets its blur.
   */
  function keepTyping() {
    const active = document.activeElement;
    if (active instanceof HTMLElement && isTyping(active) && wrapRef.current?.contains(active)) active.blur();
  }

  function beginDraw(event: React.PointerEvent<HTMLDivElement>) {
    if (disabled || detecting || event.button !== 0) return;
    if (event.target !== event.currentTarget && !(event.target as HTMLElement).dataset.canvasImage) return;
    keepTyping();
    const start = toNorm(event.clientX, event.clientY);
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ kind: "draw", start, box: { ...start, width: 0, height: 0 } });
  }

  function beginMove(event: React.PointerEvent, rect: OcclusionRect) {
    event.stopPropagation();
    if (disabled || detecting || event.button !== 0) return;
    keepTyping();
    editor.select(rect.id);
    wrapRef.current?.setPointerCapture(event.pointerId);
    setDrag({ kind: "move", id: rect.id, start: toNorm(event.clientX, event.clientY), origin: boxOf(rect), box: boxOf(rect), moved: false });
  }

  function beginResize(event: React.PointerEvent, rect: OcclusionRect, handle: Handle) {
    event.stopPropagation();
    if (disabled || event.button !== 0) return;
    keepTyping();
    wrapRef.current?.setPointerCapture(event.pointerId);
    setDrag({ kind: "resize", id: rect.id, handle, origin: boxOf(rect), box: boxOf(rect) });
  }

  function onPointerMove(event: React.PointerEvent) {
    if (!drag) return;
    const p = toNorm(event.clientX, event.clientY);
    if (drag.kind === "draw") setDrag({ ...drag, box: boxFromPoints(drag.start, p) });
    else if (drag.kind === "move") {
      const dx = p.x - drag.start.x;
      const dy = p.y - drag.start.y;
      const x = Math.min(Math.max(drag.origin.x + dx, 0), 1 - drag.origin.width);
      const y = Math.min(Math.max(drag.origin.y + dy, 0), 1 - drag.origin.height);
      setDrag({ ...drag, box: { ...drag.origin, x, y }, moved: drag.moved || Math.abs(dx) + Math.abs(dy) > 0.004 });
    } else setDrag({ ...drag, box: resizeBox(drag.origin, drag.handle, p) });
  }

  function onPointerUp() {
    if (!drag) return;
    const finished = drag;
    setDrag(null);
    if (finished.kind === "draw") {
      if (finished.box.width >= MIN_SIZE && finished.box.height >= MIN_SIZE) editor.addRect(finished.box);
      else editor.select(null);
    } else if (finished.kind === "move") {
      if (finished.moved) editor.patchRect(finished.id, finished.box);
    } else {
      editor.patchRect(finished.id, finished.box);
    }
    wrapRef.current?.focus({ preventScroll: true });
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (isTyping(event.target) || disabled) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      if (event.shiftKey) editor.redo();
      else editor.undo();
      return;
    }
    const selected = editor.selected;
    if (!selected) return;
    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      editor.removeRect(selected.id);
    } else if (event.key === "Escape") {
      editor.select(null);
    } else if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      const step = event.shiftKey ? 0.02 : 0.004;
      const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
      const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
      editor.patchRect(selected.id, {
        x: Math.min(Math.max(selected.x + dx, 0), 1 - selected.width),
        y: Math.min(Math.max(selected.y + dy, 0), 1 - selected.height),
      });
    }
  }

  // A detection result replaces every region; drop a selection that no longer exists.
  useEffect(() => {
    if (editor.selectedId && !data?.rects.some((rect) => rect.id === editor.selectedId)) editor.select(null);
  }, [data, editor]);

  if (!data) return null;
  const notice = editor.detectNotice;

  return (
    <div className={`io-stage io-stage--${variant}${imageSize ? " is-sized" : ""}`}>
      <div
        ref={wrapRef}
        data-zoom-frame=""
        className={`io-frame${drag?.kind === "draw" ? " is-drawing" : ""}${detecting ? " is-detecting" : ""}`}
        tabIndex={disabled ? -1 : 0}
        aria-label="Occlusion picture. Drag to draw a box."
        onPointerDown={beginDraw}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => setDrag(null)}
        onKeyDown={onKeyDown}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={data.imageUrl}
          alt=""
          draggable={false}
          data-canvas-image="true"
          style={
            imageSize
              ? { width: imageSize.width, height: imageSize.height, maxWidth: "none", maxHeight: "none" }
              : maxImageHeight
                ? { maxHeight: maxImageHeight }
                : undefined
          }
        />
        {data.rects.map((rect) => {
          const live = drag && drag.kind !== "draw" && drag.id === rect.id ? drag.box : boxOf(rect);
          const isSelected = rect.id === editor.selectedId;
          const label = rect.label?.trim();
          return (
            <div key={rect.id} className={`io-m${isSelected ? " is-selected" : ""}`} style={boxStyle(live)}>
              <button
                type="button"
                className="io-m__hit"
                aria-label={`Card ${occlusionRectOrd(rect)}${label ? `: ${label}` : ""}`}
                aria-pressed={isSelected}
                disabled={disabled}
                onPointerDown={(event) => beginMove(event, rect)}
                onClick={(event) => event.preventDefault()}
              />
              <span className="io-m__badge" aria-hidden>
                {occlusionRectOrd(rect)}
              </span>
              {isSelected && !disabled
                ? HANDLES.map((handle) => (
                    <span
                      key={handle}
                      className={`io-m__handle io-m__handle--${handle}`}
                      onPointerDown={(event) => beginResize(event, rect, handle)}
                      aria-hidden
                    />
                  ))
                : null}
            </div>
          );
        })}
        {drag?.kind === "draw" && drag.box.width > 0 ? <div className="io-m is-draft" style={boxStyle(drag.box)} /> : null}

        {showPopover && editor.selected && !drag && !detecting ? (
          <OcclusionMaskPopover key={editor.selected.id} editor={editor} rect={editor.selected} disabled={disabled} />
        ) : null}

        {detecting ? (
          <div className="io-detecting" role="status">
            <span className="io-detecting__pill">
              <i className="ri-sparkling-2-line" aria-hidden /> Finding labels…
            </span>
          </div>
        ) : null}
      </div>

      {notice && !detecting ? (
        <div className="io-notice" role="status">
          <i className="ri-sparkling-2-line" aria-hidden />
          <span>
            {notice.added === 0
              ? "No labels found. Draw boxes by dragging on the picture."
              : `Found ${notice.added} label${notice.added === 1 ? "" : "s"}.${notice.engine === "ocr" ? " Basic text detection was used." : " Titles and captions were left out."}`}
          </span>
          {notice.added > 0 ? (
            <button type="button" onClick={editor.undo}>
              Undo
            </button>
          ) : null}
          <button type="button" aria-label="Dismiss" className="io-notice__close" onClick={editor.dismissDetectNotice}>
            <i className="ri-close-line" aria-hidden />
          </button>
        </div>
      ) : variant === "focus" && !detecting ? (
        <p className="io-tip">
          {imageSize
            ? "Drag to add a box · ⌘ + scroll zooms · Space + drag pans"
            : "Drag on the picture to add a box · ⌫ deletes · arrows nudge · ⌘Z undoes"}
        </p>
      ) : null}
    </div>
  );
}
