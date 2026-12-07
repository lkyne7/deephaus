"use client";

import { occlusionMode, type OcclusionMode } from "@deephaus/shared";
import { useState } from "react";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { OcclusionCanvas } from "./occlusion-canvas";
import { OCCLUSION_MODE_OPTIONS } from "./occlusion-modes";
import type { OcclusionEditorState } from "./use-occlusion-editor";
import "./image-occlusion.css";

/** Answer chips shown before "Show all". */
const CHIP_LIMIT = 12;

type Props = {
  editor: OcclusionEditorState;
  disabled?: boolean;
  detecting?: boolean;
  onDetect?: () => void;
  onExpand: () => void;
};

/**
 * The in-place occlusion editor for the Cards panel and study Edit: the
 * picture with its boxes, a slim toolbar, and the cards as chips. The expand
 * button opens the same boxes in the focus editor.
 */
export function OcclusionPanelEditor({ editor, disabled = false, detecting = false, onDetect, onExpand }: Props) {
  const [showAllChips, setShowAllChips] = useState(false);
  const data = editor.data;
  if (!data) return null;
  const mode = occlusionMode(data);

  return (
    <div className="io-panel">
      <div className="io-panel__bar" role="toolbar" aria-label="Occlusion tools">
        {onDetect ? (
          <button
            type="button"
            className="io-pill-btn io-pill-btn--detect"
            disabled={disabled || detecting}
            onClick={onDetect}
            aria-label={detecting ? "Finding labels" : "Detect labels"}
            title="Find the labels in the picture and cover them"
          >
            <i className={detecting ? "ri-loader-4-line icon-spin" : "ri-sparkling-2-line"} aria-hidden />
            <span className="io-pill-btn__label">{detecting ? "Finding…" : "Detect labels"}</span>
          </button>
        ) : null}
        <div className="io-mode-pill">
          <UntitledMenuSelect
            value={mode}
            options={OCCLUSION_MODE_OPTIONS}
            onChange={(value) => editor.setMode(value as OcclusionMode)}
            disabled={disabled}
            aria-label="While studying"
            title="While studying"
            menuWidth={260}
          />
        </div>
        <span className="io-spacer" />
        <button type="button" className="io-icon-btn io-icon-btn--sm" aria-label="Undo" title="Undo (⌘Z)" disabled={!editor.canUndo || disabled} onClick={editor.undo}>
          <i className="ri-arrow-go-back-line" aria-hidden />
        </button>
        <button type="button" className="io-icon-btn io-icon-btn--sm" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!editor.canRedo || disabled} onClick={editor.redo}>
          <i className="ri-arrow-go-forward-line" aria-hidden />
        </button>
        <button type="button" className="io-icon-btn io-icon-btn--sm" aria-label="Open the full-screen editor" title="Expand" onClick={onExpand}>
          <i className="ri-expand-diagonal-line" aria-hidden />
        </button>
      </div>

      <OcclusionCanvas editor={editor} variant="panel" disabled={disabled} detecting={detecting} maxImageHeight="480px" />

      {editor.groups.length === 0 ? (
        <p className="io-panel__empty">Drag on the picture to cover a label{onDetect ? ", or use Detect labels" : ""}.</p>
      ) : (
        <div className="io-chips" aria-label="Cards from this picture">
          {(() => {
            // A big diagram makes dozens of cards: show the first few, and the selected one.
            const selectedOrd = editor.groups.find((g) => g.rects.some((rect) => rect.id === editor.selectedId))?.ord;
            const collapsed = !showAllChips && editor.groups.length > CHIP_LIMIT;
            const shown = collapsed
              ? editor.groups.filter((g, index) => index < CHIP_LIMIT || g.ord === selectedOrd)
              : editor.groups;
            return (
              <>
                {shown.map((group) => {
                  const active = group.ord === selectedOrd;
                  return (
                    <button
                      key={group.ord}
                      type="button"
                      className={`io-chip${active ? " is-active" : ""}`}
                      onClick={() => editor.select(group.rects[0]!.id)}
                    >
                      <span className={`io-num io-num--sm${active ? " is-active" : ""}`}>{group.ord}</span>
                      <span className={group.label ? undefined : "is-empty"}>{group.label || "No answer"}</span>
                    </button>
                  );
                })}
                {editor.groups.length > CHIP_LIMIT ? (
                  <button type="button" className="io-chip io-chip--more" onClick={() => setShowAllChips((v) => !v)}>
                    {collapsed ? `Show all ${editor.groups.length}` : "Show fewer"}
                  </button>
                ) : null}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
