"use client";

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
export type OcclusionDetectNotice = { added: number; engine: "model" | "ocr" | undefined; previous: ImageOcclusionData };

/**
 * Editing state shared by the panel editor and the focus editor: the selected
 * region, undo/redo, and the edits themselves. `data` stays owned by the
 * caller (the card section saves it); every edit goes through `onChange`.
 */
export function useOcclusionEditor(data: ImageOcclusionData | null, onChange: (next: ImageOcclusionData) => void) {
  const dataRef = useRef(data);
  dataRef.current = data;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Undo history lives in refs; `bump` re-renders so canUndo/canRedo update.
  const past = useRef<ImageOcclusionData[]>([]);
  const future = useRef<ImageOcclusionData[]>([]);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const [detectNotice, setDetectNotice] = useState<OcclusionDetectNotice | null>(null);

  /** Apply an edit, recording the current data for undo. */
  const commit = useCallback((next: ImageOcclusionData) => {
    const current = dataRef.current;
    if (current) past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), current];
    future.current = [];
    bump();
    onChangeRef.current({ ...next, rects: next.rects.map(normalizeOcclusionRect) });
  }, []);

  const update = useCallback(
    (mutate: (rects: OcclusionRect[]) => OcclusionRect[]) => {
      const current = dataRef.current;
      if (!current) return;
      commit({ ...current, rects: mutate(current.rects) });
    },
    [commit],
  );

  const undo = useCallback(() => {
    const current = dataRef.current;
    const previous = past.current[past.current.length - 1];
    if (!previous || !current) return;
    past.current = past.current.slice(0, -1);
    future.current = [current, ...future.current].slice(0, HISTORY_LIMIT);
    bump();
    setDetectNotice(null);
    onChangeRef.current(previous);
  }, []);

  const redo = useCallback(() => {
    const current = dataRef.current;
    const next = future.current[0];
    if (!next || !current) return;
    future.current = future.current.slice(1);
    past.current = [...past.current, current].slice(-HISTORY_LIMIT);
    bump();
    onChangeRef.current(next);
  }, []);

  /** Add a box; it gets the next free card, or joins the selected card when all 9 are taken. */
  const addRect = useCallback(
    (box: OcclusionBox) => {
      const current = dataRef.current;
      if (!current) return null;
      const selected = current.rects.find((rect) => rect.id === selectedId);
      const ord = nextFreeOcclusionOrd(current.rects) ?? (selected ? occlusionRectOrd(selected) : OCCLUSION_ORD_MAX);
      const rect = normalizeOcclusionRect({ id: createOcclusionRectId(), ...box, ord, enabled: true });
      commit({ ...current, rects: [...current.rects, rect] });
      setSelectedId(rect.id);
      return rect;
    },
    [commit, selectedId],
  );

  const patchRect = useCallback(
    (id: string, patch: Partial<OcclusionRect>) => update((rects) => rects.map((rect) => (rect.id === id ? { ...rect, ...patch } : rect))),
    [update],
  );

  const removeRect = useCallback(
    (id: string) => {
      update((rects) => rects.filter((rect) => rect.id !== id));
      setSelectedId((current) => (current === id ? null : current));
    },
    [update],
  );

  /** Give a region its own card (the lowest free number); false when every card number is taken. */
  const separate = useCallback(
    (id: string) => {
      const current = dataRef.current;
      if (!current) return false;
      const ord = nextFreeOcclusionOrd(current.rects, id);
      if (ord == null) return false;
      patchRect(id, { ord });
      return true;
    },
    [patchRect],
  );

  const setMode = useCallback(
    (mode: OcclusionMode) => {
      const current = dataRef.current;
      if (!current || (current.mode ?? "hide-all") === mode) return;
      commit({ ...current, mode });
    },
    [commit],
  );

  const clearAll = useCallback(() => {
    update(() => []);
    setSelectedId(null);
  }, [update]);

  /** Replace the regions with a detection result, keeping the old set for Undo. */
  const applyDetection = useCallback(
    (next: ImageOcclusionData, added: number, engine?: "model" | "ocr") => {
      const current = dataRef.current;
      if (current) past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), current];
      future.current = [];
      bump();
      onChangeRef.current(next);
      setSelectedId(null);
      setDetectNotice(current ? { added, engine, previous: current } : null);
    },
    [],
  );

  const groups = useMemo(() => (data ? occlusionCardGroups(data) : []), [data]);
  const selected = data?.rects.find((rect) => rect.id === selectedId) ?? null;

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
    clearAll,
    commit,
    applyDetection,
    detectNotice,
    dismissDetectNotice: () => setDetectNotice(null),
  };
}

export type OcclusionEditorState = ReturnType<typeof useOcclusionEditor>;
