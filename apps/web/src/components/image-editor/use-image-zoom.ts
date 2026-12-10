"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Size } from "@/lib/image-editor/geometry";
import { MAX_ZOOM, MIN_ZOOM, stepZoom } from "@/lib/pdf-viewer/helpers";

/** Room around the picture in the zoom area: sides, top, and bottom (over the control bar and tip). */
export const PAD_X = 32;
export const PAD_TOP = 28;
export const PAD_BOTTOM = 112;

type Anchor = { fx: number; fy: number; vx: number; vy: number };

/** A picture's own size, once it has loaded. */
export function useNaturalImageSize(imageUrl: string | undefined): Size | null {
  const [natural, setNatural] = useState<Size | null>(null);
  useEffect(() => {
    setNatural(null);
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
  return natural;
}

/**
 * Zoom for a picture in the focus sheet: the size that fits the pane, a chosen
 * scale (null while fitted), and zooming that keeps a point still: the pointer
 * for the wheel, the middle of the pane for the buttons. The picture's element
 * carries `data-zoom-frame`.
 */
export function useImageZoom(imageUrl: string | null | undefined, natural: Size | null) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number } | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const anchorRef = useRef<Anchor | null>(null);

  useEffect(() => setChosen(null), [imageUrl]);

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
      const frame = el?.querySelector<HTMLElement>("[data-zoom-frame]");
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
    const frame = el?.querySelector<HTMLElement>("[data-zoom-frame]");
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

export type ImageZoom = ReturnType<typeof useImageZoom>;
