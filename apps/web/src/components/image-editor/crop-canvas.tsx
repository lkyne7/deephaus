"use client";

import { useRef, useState } from "react";
import {
  CROP_HANDLES,
  drawCrop,
  isFullCrop,
  minCrop,
  moveCrop,
  resizeCrop,
  shapeRatio,
  shownSize,
  type CropBox,
  type CropHandle,
  type ImageEdit,
  type Point,
  type Size,
} from "@/lib/image-editor/geometry";

type Drag =
  | { kind: "draw"; start: Point }
  | { kind: "move"; start: Point; origin: CropBox }
  | { kind: "resize"; handle: CropHandle; origin: CropBox };

/** Below this many pixels on screen a side has no room for a handle in its middle. */
const EDGE_HANDLE_ROOM = 64;

const clamp01 = (value: number) => Math.min(Math.max(value, 0), 1);

function boxStyle(box: CropBox): React.CSSProperties {
  return { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.width * 100}%`, height: `${box.height * 100}%` };
}

type Props = {
  imageRef: React.Ref<HTMLImageElement>;
  imageUrl: string;
  natural: Size;
  /** The picture's size on screen, as shown (after turning). */
  size: Size;
  edit: ImageEdit;
  /** The crop while it's being dragged, for the size in the header. */
  live: CropBox | null;
  onLive: (crop: CropBox | null) => void;
  onCrop: (crop: CropBox) => void;
  disabled?: boolean;
};

/**
 * The picture with its crop. Drag on the picture to draw a crop, drag inside
 * the crop to move it, drag an edge or a corner to resize it.
 */
export function CropCanvas({ imageRef, imageUrl, natural, size, edit, live, onLive, onCrop, disabled = false }: Props) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const shown = shownSize(natural, edit.turns);
  const ratio = shapeRatio(edit.shape, edit.upright, shown);
  const min = minCrop(shown);
  const crop = live ?? edit.crop;
  const full = isFullCrop(crop);

  // The picture before turning, at the size it is on screen.
  const turned = edit.turns % 2 === 1;
  const unturned = turned ? { width: size.height, height: size.width } : size;

  function pointAt(event: React.PointerEvent): Point {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return { x: 0, y: 0 };
    return { x: clamp01((event.clientX - box.left) / box.width), y: clamp01((event.clientY - box.top) / box.height) };
  }

  function begin(event: React.PointerEvent, next: Drag) {
    event.stopPropagation();
    if (disabled || event.button !== 0) return;
    frameRef.current?.setPointerCapture(event.pointerId);
    setDrag(next);
  }

  function onPointerMove(event: React.PointerEvent) {
    if (!drag) return;
    const point = pointAt(event);
    if (drag.kind === "draw") {
      const box = drawCrop(drag.start, point, ratio);
      // A click, or a slip of a few pixels, keeps the crop there was.
      onLive(box.width >= min.width && box.height >= min.height ? box : null);
    } else if (drag.kind === "move") {
      onLive(moveCrop(drag.origin, point.x - drag.start.x, point.y - drag.start.y));
    } else {
      onLive(resizeCrop(drag.origin, drag.handle, point, ratio, min));
    }
  }

  function finish(keep: boolean) {
    if (!drag) return;
    setDrag(null);
    if (keep && live) onCrop(live);
    onLive(null);
  }

  const wide = crop.width * size.width >= EDGE_HANDLE_ROOM;
  const tall = crop.height * size.height >= EDGE_HANDLE_ROOM;

  return (
    <div className="io-stage io-stage--focus is-sized">
      <div
        ref={frameRef}
        data-zoom-frame=""
        className={`ie-frame${drag ? ` is-${drag.kind}` : ""}`}
        style={{ width: size.width, height: size.height }}
        role="group"
        aria-label="Picture. Drag on it to crop."
        onPointerDown={(event) => begin(event, { kind: "draw", start: pointAt(event) })}
        onPointerMove={onPointerMove}
        onPointerUp={() => finish(true)}
        onPointerCancel={() => finish(false)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={imageRef}
          src={imageUrl}
          alt=""
          draggable={false}
          style={{
            width: unturned.width,
            height: unturned.height,
            transform: `translate(-50%, -50%) rotate(${edit.turns * 90}deg)${edit.mirrored ? " scaleX(-1)" : ""}`,
          }}
        />
        {full ? null : (
          <div className="ie-shade" aria-hidden>
            <div style={boxStyle(crop)} />
          </div>
        )}
        <div
          className={`ie-crop${full ? " is-full" : ""}`}
          style={boxStyle(crop)}
          onPointerDown={(event) => begin(event, { kind: "move", start: pointAt(event), origin: edit.crop })}
        >
          <span className="ie-crop__thirds" aria-hidden />
          {disabled
            ? null
            : CROP_HANDLES.filter((handle) => handle.length === 2 || (handle === "n" || handle === "s" ? wide : tall)).map((handle) => (
                <span
                  key={handle}
                  className={`ie-handle ie-handle--${handle}`}
                  data-crop-handle={handle}
                  aria-hidden
                  onPointerDown={(event) => begin(event, { kind: "resize", handle, origin: edit.crop })}
                />
              ))}
        </div>
      </div>
      <p className="io-tip">
        {full ? "Drag on the picture, or from a corner, to crop" : "Drag the crop to move it · arrows nudge"} · ⌘ + scroll zooms · Space + drag pans
      </p>
    </div>
  );
}
