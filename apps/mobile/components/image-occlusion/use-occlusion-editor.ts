import {
  createOcclusionRectId,
  nextFreeOcclusionOrd,
  normalizeOcclusionRect,
  occlusionCardGroups,
  occlusionRectOrd,
  OCCLUSION_ORD_MAX,
  type ImageOcclusionData,
  type OcclusionMode,
  type OcclusionRect,
} from "@deephaus/shared";
import { useCallback, useMemo, useReducer, useRef, useState } from "react";

const HISTORY_LIMIT = 60;

/** Normalised box in image fractions. */
export type OcclusionBox = { x: number; y: number; width: number; height: number };

/** What the last auto-detect did, for the review banner. */
export type OcclusionDetectNotice = { added: number; engine: "model" | "ocr" | undefined };

/**
 * Editing state for the phone mask editor: the edits, the selected box and
 * undo/redo. The same shape as the web editor's hook, so both behave alike.
 */
export function useOcclusionEditor(data: ImageOcclusionData, onChange: (next: ImageOcclusionData) => void) {
  const dataRef = useRef(data);
  dataRef.current = data;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  // History lives in refs; `bump` re-renders so canUndo/canRedo update.
  const past = useRef<ImageOcclusionData[]>([]);
  const future = useRef<ImageOcclusionData[]>([]);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [detectNotice, setDetectNotice] = useState<OcclusionDetectNotice | null>(null);

  const record = useCallback(() => {
    past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), dataRef.current];
    future.current = [];
    bump();
  }, []);

  /** Apply an edit, recording the current data for undo. */
  const commit = useCallback(
    (next: ImageOcclusionData) => {
      record();
      onChangeRef.current({ ...next, rects: next.rects.map(normalizeOcclusionRect) });
    },
    [record],
  );

  const update = useCallback(
    (mutate: (rects: OcclusionRect[]) => OcclusionRect[]) => {
      commit({ ...dataRef.current, rects: mutate(dataRef.current.rects) });
    },
    [commit],
  );

  const undo = useCallback(() => {
    const previous = past.current[past.current.length - 1];
    if (!previous) return;
    past.current = past.current.slice(0, -1);
    future.current = [dataRef.current, ...future.current].slice(0, HISTORY_LIMIT);
    bump();
    setDetectNotice(null);
    onChangeRef.current(previous);
  }, []);

  const redo = useCallback(() => {
    const next = future.current[0];
    if (!next) return;
    future.current = future.current.slice(1);
    past.current = [...past.current, dataRef.current].slice(-HISTORY_LIMIT);
    bump();
    onChangeRef.current(next);
  }, []);

  /** Add a box; it gets the next free card, or joins the selected card when all 9 are taken. */
  const addRect = useCallback(
    (box: OcclusionBox) => {
      const current = dataRef.current;
      const selected = current.rects.find((rect) => rect.id === selectedIdRef.current);
      const ord =
        nextFreeOcclusionOrd(current.rects) ?? (selected ? occlusionRectOrd(selected) : OCCLUSION_ORD_MAX);
      const rect = normalizeOcclusionRect({ id: createOcclusionRectId(), ...box, ord, enabled: true });
      commit({ ...current, rects: [...current.rects, rect] });
      setSelectedId(rect.id);
      return rect;
    },
    [commit],
  );

  const patchRect = useCallback(
    (id: string, patch: Partial<OcclusionRect>) =>
      update((rects) => rects.map((rect) => (rect.id === id ? { ...rect, ...patch } : rect))),
    [update],
  );

  const removeRect = useCallback(
    (id: string) => {
      update((rects) => rects.filter((rect) => rect.id !== id));
      setSelectedId((current) => (current === id ? null : current));
    },
    [update],
  );

  /** Give a box its own card (the lowest free number); false when every card number is taken. */
  const separate = useCallback(
    (id: string) => {
      const ord = nextFreeOcclusionOrd(dataRef.current.rects, id);
      if (ord == null) return false;
      patchRect(id, { ord });
      return true;
    },
    [patchRect],
  );

  const setMode = useCallback(
    (mode: OcclusionMode) => {
      if ((dataRef.current.mode ?? "hide-all") === mode) return;
      commit({ ...dataRef.current, mode });
    },
    [commit],
  );

  /** Replace the boxes with a detection result, keeping the old set for Undo. */
  const applyDetection = useCallback(
    (next: ImageOcclusionData, added: number, engine?: "model" | "ocr") => {
      record();
      onChangeRef.current(next);
      setSelectedId(null);
      setDetectNotice({ added, engine });
    },
    [record],
  );

  const groups = useMemo(() => occlusionCardGroups(data), [data]);
  const selected = data.rects.find((rect) => rect.id === selectedId) ?? null;

  return {
    data,
    groups,
    selectedId,
    selected,
    select: setSelectedId,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    undo,
    redo,
    addRect,
    patchRect,
    removeRect,
    separate,
    setMode,
    applyDetection,
    detectNotice,
    dismissDetectNotice: () => setDetectNotice(null),
  };
}

export type OcclusionEditorState = ReturnType<typeof useOcclusionEditor>;
