"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import {
  changesPicture,
  cropEdit,
  cropPixels,
  flipEdit,
  isFullCrop,
  moveCrop,
  shapeEdit,
  shownSize,
  turnEdit,
  UNEDITED,
  type CropBox,
  type CropShape,
  type ImageEdit,
  type Size,
} from "@/lib/image-editor/geometry";
import { renderEditedImage } from "@/lib/image-editor/render";
import { CropCanvas } from "./crop-canvas";
import { FocusSheet, ZoomControls } from "./focus-sheet";
import { useImageZoom } from "./use-image-zoom";
import "./image-editor.css";

type Props = {
  imageUrl: string;
  onClose: () => void;
  /** Store the edited picture and put it in place. A thrown error is shown and the editor stays open. */
  onSave: (file: File) => Promise<void>;
};

type History = { past: ImageEdit[]; now: ImageEdit; future: ImageEdit[] };
type LoadedImage = { url: string; type: string; natural: Size };

const HISTORY_LIMIT = 60;
const START: History = { past: [], now: UNEDITED, future: [] };
const SHAPES: CropShape[] = ["free", "original", "1:1", "4:3", "3:2", "16:9"];

function shapeLabel(shape: CropShape, upright: boolean): string {
  if (shape === "free") return "Any shape";
  if (shape === "original") return "Original shape";
  if (shape === "1:1") return "Square";
  return upright ? shape.split(":").reverse().join(":") : shape;
}

const pixels = ({ width, height }: Size) => `${width.toLocaleString()} × ${height.toLocaleString()}`;

/** Fetch the picture as a local copy, so the canvas may read it back, and learn its size and type. */
function useLoadedImage(imageUrl: string) {
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let objectUrl: string | null = null;
    setImage(null);
    setError(null);
    void (async () => {
      try {
        const response = await fetch(imageUrl);
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        if (!live) return;
        const url = URL.createObjectURL(blob);
        objectUrl = url;
        const probe = new Image();
        probe.src = url;
        await probe.decode();
        if (live) setImage({ url, type: blob.type, natural: { width: probe.naturalWidth, height: probe.naturalHeight } });
      } catch {
        if (live) setError("Could not open this image.");
      }
    })();
    return () => {
      live = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [imageUrl]);
  return { image, error };
}

/**
 * Crop, turn and flip a picture from a card or a source. It's the occlusion
 * editor's sheet with its own control bar, and saves a new copy of the picture.
 */
export function ImageEditor({ imageUrl, onClose, onSave }: Props) {
  const imageRef = useRef<HTMLImageElement>(null);
  const { image, error: loadError } = useLoadedImage(imageUrl);
  const [history, setHistory] = useState<History>(START);
  const [live, setLive] = useState<CropBox | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const edit = history.now;
  const turns = edit.turns;
  const shown = useMemo(() => (image ? shownSize(image.natural, turns) : null), [image, turns]);
  const zoom = useImageZoom(image?.url, shown);
  const changed = changesPicture(edit);
  const disabled = !image || saving;
  const error = loadError ?? saveError;

  function apply(change: (edit: ImageEdit) => ImageEdit) {
    if (disabled || live) return;
    setSaveError(null);
    setHistory(({ past, now }) => ({ past: [...past.slice(-(HISTORY_LIMIT - 1)), now], now: change(now), future: [] }));
  }
  function undo() {
    if (disabled || live) return;
    setHistory((h) => (h.past.length ? { past: h.past.slice(0, -1), now: h.past.at(-1)!, future: [h.now, ...h.future] } : h));
  }
  function redo() {
    if (disabled || live) return;
    setHistory((h) => (h.future.length ? { past: [...h.past, h.now], now: h.future[0]!, future: h.future.slice(1) } : h));
  }

  async function save() {
    if (!image || !imageRef.current || saving || live || !changed) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(await renderEditedImage(imageRef.current, edit, image.type));
    } catch (cause) {
      setSaveError(cause instanceof Error && cause.message ? cause.message : "Could not save this image.");
      setSaving(false);
      return;
    }
    onClose();
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>): boolean {
    const key = event.key.toLowerCase();
    if (event.metaKey || event.ctrlKey) {
      if (key === "z") {
        if (event.shiftKey) redo();
        else undo();
        return true;
      }
      if (key === "enter") {
        void save();
        return true;
      }
      return false;
    }
    if (event.altKey || !shown) return false;
    if (key === "r") apply((now) => turnEdit(now, event.shiftKey ? -1 : 1));
    else if (key === "h") apply((now) => flipEdit(now, "horizontal"));
    else if (key === "v") apply((now) => flipEdit(now, "vertical"));
    else if (key.startsWith("arrow") && !isFullCrop(edit.crop)) {
      const step = event.shiftKey ? 10 : 1;
      const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
      const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
      apply((now) => cropEdit(now, moveCrop(now.crop, dx / shown.width, dy / shown.height)));
    } else return false;
    return true;
  }

  const kept = shown ? cropPixels(live ?? edit.crop, shown) : null;
  const cropped = shown && kept && (kept.width !== shown.width || kept.height !== shown.height);
  const upright =
    edit.shape === "free" || edit.shape === "original"
      ? Boolean(shown && edit.drawn.height * shown.height > edit.drawn.width * shown.width)
      : edit.upright;

  return (
    <FocusSheet
      label="Edit image"
      title={<span className="io-focus__name">Edit image</span>}
      subtitle={
        shown && kept ? (
          <span className="ie-size">
            {pixels(kept)} px{cropped ? ` · from ${pixels(shown)}` : ""}
            {image?.type === "image/gif" ? " · saves as a still picture" : ""}
          </span>
        ) : (
          " "
        )
      }
      zoom={zoom}
      busy={saving}
      closeOnScrim={!changed}
      onClose={onClose}
      onKey={onKey}
      actions={
        <>
          <button type="button" className="btn btn-ghost" disabled={disabled || (!changed && edit.shape === "free")} onClick={() => apply(() => UNEDITED)}>
            Reset
          </button>
          <button type="button" className="btn btn-primary" title="Save (⌘↵)" disabled={disabled || !changed} onClick={() => void save()}>
            {saving ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            Save
          </button>
        </>
      }
      bar={
        <>
          <div className="io-bar__mode">
            <UntitledMenuSelect
              icon="ri-crop-line"
              value={edit.shape}
              options={SHAPES.map((shape) => ({ value: shape, label: shapeLabel(shape, upright) }))}
              onChange={(value) => shown && apply((now) => shapeEdit(now, value as CropShape, shown))}
              disabled={disabled}
              aria-label="Crop shape"
              title="Crop shape"
              placement="above"
              menuWidth={180}
            />
          </div>
          <span className="io-bar__sep" aria-hidden />
          <button type="button" className="io-bar__btn" aria-label="Turn left" title="Turn left (⇧R)" disabled={disabled} onClick={() => apply((now) => turnEdit(now, -1))}>
            <i className="ri-anticlockwise-2-line" aria-hidden />
          </button>
          <button type="button" className="io-bar__btn" aria-label="Turn right" title="Turn right (R)" disabled={disabled} onClick={() => apply((now) => turnEdit(now, 1))}>
            <i className="ri-clockwise-2-line" aria-hidden />
          </button>
          <button type="button" className="io-bar__btn" aria-label="Flip left to right" title="Flip left to right (H)" disabled={disabled} onClick={() => apply((now) => flipEdit(now, "horizontal"))}>
            <i className="ri-flip-horizontal-line" aria-hidden />
          </button>
          <button type="button" className="io-bar__btn" aria-label="Flip top to bottom" title="Flip top to bottom (V)" disabled={disabled} onClick={() => apply((now) => flipEdit(now, "vertical"))}>
            <i className="ri-flip-vertical-line" aria-hidden />
          </button>
          <span className="io-bar__sep" aria-hidden />
          <button type="button" className="io-bar__btn" aria-label="Undo" title="Undo (⌘Z)" disabled={disabled || history.past.length === 0} onClick={undo}>
            <i className="ri-arrow-go-back-line" aria-hidden />
          </button>
          <button type="button" className="io-bar__btn" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={disabled || history.future.length === 0} onClick={redo}>
            <i className="ri-arrow-go-forward-line" aria-hidden />
          </button>
          <span className="io-bar__sep ie-bar-zoom" aria-hidden />
          <ZoomControls zoom={zoom} />
        </>
      }
    >
      {image && zoom.imageSize ? (
        <CropCanvas
          imageRef={imageRef}
          imageUrl={image.url}
          natural={image.natural}
          size={zoom.imageSize}
          edit={edit}
          live={live}
          onLive={setLive}
          onCrop={(crop) => {
            setSaveError(null);
            setHistory(({ past, now }) => ({ past: [...past.slice(-(HISTORY_LIMIT - 1)), now], now: cropEdit(now, crop), future: [] }));
          }}
          disabled={saving}
        />
      ) : loadError ? null : (
        <p className="ie-status" role="status">
          <i className="ri-loader-4-line icon-spin" aria-hidden />
          Opening image…
        </p>
      )}
      {error ? (
        <p className="ie-error" role="alert">
          <i className="ri-error-warning-line" aria-hidden />
          {error}
        </p>
      ) : null}
    </FocusSheet>
  );
}
