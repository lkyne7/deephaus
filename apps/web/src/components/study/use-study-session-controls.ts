"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { STUDY_ACTION_SHORTCUTS, STUDY_GRADES, type StudyGradeId } from "@/components/study-review-chrome";
import type { StudyPanelMode } from "@/components/study/study-chrome";
import {
  readStoredStudyAudioAutoplay,
  writeStoredStudyAudioAutoplay,
} from "@/lib/study/audio-autoplay";
import {
  clampStudyTextScaleIndex,
  DEFAULT_STUDY_TEXT_SCALE_INDEX,
  readStoredStudyTextScaleIndex,
  writeStoredStudyTextScaleIndex,
} from "@/lib/study/text-scale";

/** Text size and audio autoplay, remembered across sessions. */
export function useStudyPreferences() {
  const [textScaleIndex, setTextScaleIndex] = useState(DEFAULT_STUDY_TEXT_SCALE_INDEX);
  const [audioAutoplay, setAudioAutoplayState] = useState(true);

  useEffect(() => {
    setTextScaleIndex(readStoredStudyTextScaleIndex());
    setAudioAutoplayState(readStoredStudyAudioAutoplay());
  }, []);

  const setTextScale = useCallback((index: number) => {
    setTextScaleIndex(index);
    writeStoredStudyTextScaleIndex(index);
  }, []);

  const setAudioAutoplay = useCallback((enabled: boolean) => {
    setAudioAutoplayState(enabled);
    writeStoredStudyAudioAutoplay(enabled);
  }, []);

  return { textScaleIndex, setTextScale, audioAutoplay, setAudioAutoplay };
}

/**
 * The open side panel. It stays open from card to card until the student
 * closes it; the third value says whether it was opened on this card.
 */
export type StudyPanelState = readonly [
  mode: StudyPanelMode | null,
  setMode: (mode: StudyPanelMode | null) => void,
  openedHere: boolean,
];

export function useStudyPanel(cardKey: string | undefined): StudyPanelState {
  const [panel, setPanel] = useState<{ mode: StudyPanelMode; cardKey: string } | null>(null);
  const setPanelMode = useCallback(
    (mode: StudyPanelMode | null) => setPanel(mode && cardKey ? { mode, cardKey } : null),
    [cardKey],
  );
  return [panel?.mode ?? null, setPanelMode, panel?.cardKey === cardKey] as const;
}

/** Typing, and anything that marks its keys as its own, is left alone. */
export function ignoresStudyShortcuts(target: EventTarget | null): boolean {
  // A dialog over the card (Flag this card, the picture editor) has the keys to
  // itself: Enter on its button must not grade the card behind it.
  if (document.querySelector('[aria-modal="true"]')) return true;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable ||
    target.closest('[data-study-keys="ignore"]') !== null
  );
}

/**
 * Whether the focused control was reached with Tab. A button keeps focus after
 * a mouse click too, and there Space and Enter still belong to the card.
 */
function useFocusFromTab() {
  const fromTab = useRef(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) fromTab.current = true;
    };
    const onPointer = () => {
      fromTab.current = false;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  return fromTab;
}

/**
 * Session keyboard: Space/Enter reveal then Good, 1-4, E, X, @, [ and ], and
 * "," to show a one-by-one card's blanks all at once.
 * Undo and redo are bound only when the session supports them. The keys keep
 * working while either panel is open; typing in a field, or anything inside
 * the edit panel's fields, is left alone.
 */
export function useStudyShortcuts({
  panelMode,
  setPanelMode,
  revealed,
  onReveal,
  onRevealAll,
  onGrade,
  gradingBlocked = false,
  onUndo,
  onRedo,
  onSuspend,
  textScaleIndex,
  onTextScaleChange,
}: {
  panelMode: StudyPanelMode | null;
  setPanelMode: (mode: StudyPanelMode | null) => void;
  revealed: boolean;
  onReveal: () => void;
  /** One-by-one cloze cards: show the whole answer at once. */
  onRevealAll?: () => void;
  onGrade: (grade: StudyGradeId) => void;
  gradingBlocked?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onSuspend: () => void;
  textScaleIndex: number;
  onTextScaleChange: (index: number) => void;
}) {
  const focusFromTab = useFocusFromTab();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (ignoresStudyShortcuts(event.target)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key;
      // A held key repeats: holding Space would reveal and grade card after
      // card unseen. Only the text size keys may repeat.
      if (event.repeat && key !== STUDY_ACTION_SHORTCUTS.zoomOut && key !== STUDY_ACTION_SHORTCUTS.zoomIn) {
        // Space still mustn't scroll the page.
        if (key === " " || key === "Enter") event.preventDefault();
        return;
      }

      if (onUndo && key === STUDY_ACTION_SHORTCUTS.undo) {
        event.preventDefault();
        onUndo();
        return;
      }
      if (onRedo && key === STUDY_ACTION_SHORTCUTS.redo) {
        event.preventDefault();
        onRedo();
        return;
      }
      // Enter on a focused card link opens the link, as anywhere else.
      if (key === "Enter" && event.target instanceof Element && event.target.closest("a[href]")) return;
      if (key === " " || key === "Enter") {
        // A button reached with Tab answers for itself (Again, Undo, Hint).
        if (focusFromTab.current && event.target instanceof Element && event.target.closest("button")) return;
        event.preventDefault();
        if (!revealed) onReveal();
        else if (!gradingBlocked) onGrade("good");
        return;
      }
      if (!revealed && onRevealAll && key === STUDY_ACTION_SHORTCUTS.revealAll) {
        event.preventDefault();
        onRevealAll();
        return;
      }
      if (revealed && !gradingBlocked && ["1", "2", "3", "4"].includes(key)) {
        onGrade(STUDY_GRADES[Number(key) - 1].id);
        return;
      }
      if (key.toLowerCase() === STUDY_ACTION_SHORTCUTS.edit.toLowerCase()) {
        event.preventDefault();
        setPanelMode("edit");
        return;
      }
      if (key.toLowerCase() === STUDY_ACTION_SHORTCUTS.explain.toLowerCase()) {
        event.preventDefault();
        setPanelMode(panelMode === "explain" ? null : "explain");
        return;
      }
      if (key === STUDY_ACTION_SHORTCUTS.suspend) {
        event.preventDefault();
        onSuspend();
        return;
      }
      if (key === STUDY_ACTION_SHORTCUTS.zoomOut) {
        event.preventDefault();
        onTextScaleChange(clampStudyTextScaleIndex(textScaleIndex - 1));
        return;
      }
      if (key === STUDY_ACTION_SHORTCUTS.zoomIn) {
        event.preventDefault();
        onTextScaleChange(clampStudyTextScaleIndex(textScaleIndex + 1));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    focusFromTab,
    gradingBlocked,
    onGrade,
    onRedo,
    onReveal,
    onRevealAll,
    onSuspend,
    onTextScaleChange,
    onUndo,
    panelMode,
    revealed,
    setPanelMode,
    textScaleIndex,
  ]);
}
