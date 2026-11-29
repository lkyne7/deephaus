"use client";

import { occlusionMode, type OcclusionMode } from "@deephaus/shared";
import { OcclusionCanvas } from "./occlusion-canvas";
import type { OcclusionEditorState } from "./use-occlusion-editor";
import "./image-occlusion.css";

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
  const data = editor.data;
  if (!data) return null;
  const mode = occlusionMode(data);

  return (
    <div className="io-panel">
      <div className="io-panel__bar">
        {onDetect ? (
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || detecting} onClick={onDetect}>
            <i className={detecting ? "ri-loader-4-line icon-spin" : "ri-sparkling-2-line"} aria-hidden />
            {detecting ? "Finding…" : "Detect labels"}
          </button>
        ) : null}
        <button type="button" className="io-icon-btn" aria-label="Undo" title="Undo (⌘Z)" disabled={!editor.canUndo || disabled} onClick={editor.undo}>
          <i className="ri-arrow-go-back-line" aria-hidden />
        </button>
        <button type="button" className="io-icon-btn" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!editor.canRedo || disabled} onClick={editor.redo}>
          <i className="ri-arrow-go-forward-line" aria-hidden />
        </button>
        <span className="io-spacer" />
        <label className="io-panel__mode">
          <span className="io-sr">While studying</span>
          <select value={mode} disabled={disabled} onChange={(event) => editor.setMode(event.target.value as OcclusionMode)}>
            <option value="hide-all">Hide all, guess one</option>
            <option value="hide-one">Hide one, guess one</option>
          </select>
        </label>
        <button type="button" className="io-icon-btn" aria-label="Open the full-screen editor" title="Expand" onClick={onExpand}>
          <i className="ri-expand-diagonal-line" aria-hidden />
        </button>
      </div>

      <OcclusionCanvas editor={editor} variant="panel" disabled={disabled} detecting={detecting} maxImageHeight="560px" />

      {editor.groups.length === 0 ? (
        <p className="io-panel__empty">Drag on the picture to cover a label{onDetect ? ", or use Detect labels" : ""}.</p>
      ) : (
        <div className="io-chips" aria-label="Cards from this picture">
          {editor.groups.map((group) => {
            const active = group.rects.some((rect) => rect.id === editor.selectedId);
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
        </div>
      )}
    </div>
  );
}
