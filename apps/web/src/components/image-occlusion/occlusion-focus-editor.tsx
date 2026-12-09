"use client";

import { occlusionMode, type OcclusionMode } from "@deephaus/shared";
import { FocusSheet, ZoomControls } from "@/components/image-editor/focus-sheet";
import { useImageZoom, useNaturalImageSize } from "@/components/image-editor/use-image-zoom";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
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
  const data = editor.data;
  const zoom = useImageZoom(data?.imageUrl, useNaturalImageSize(data?.imageUrl));
  if (!data) return null;
  const mode = occlusionMode(data);

  return (
    <FocusSheet
      label={`Edit masks: ${title || "image occlusion"}`}
      title={
        onTitleChange ? (
          <label>
            <span className="io-sr">Card title</span>
            <input value={title} placeholder="Card title (optional)" onChange={(event) => onTitleChange(event.target.value)} disabled={disabled} />
          </label>
        ) : (
          <span className="io-focus__name">{title || "Image occlusion"}</span>
        )
      }
      subtitle={subtitle}
      zoom={zoom}
      busy={primaryBusy}
      onClose={onClose}
      onKey={(event) => {
        // Escape lets go of the selected box first.
        if (event.key !== "Escape" || !editor.selected) return false;
        editor.select(null);
        return true;
      }}
      actions={
        <button type="button" className="btn btn-primary" disabled={primaryDisabled || primaryBusy || detecting} onClick={onPrimary}>
          {primaryBusy ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
          {primaryLabel}
        </button>
      }
      bar={
        <>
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
          <ZoomControls zoom={zoom} />
        </>
      }
      side={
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
      }
    >
      <OcclusionCanvas
        editor={editor}
        variant="focus"
        disabled={disabled}
        detecting={detecting}
        imageSize={zoom.imageSize}
        maxImageHeight="calc(100vh - 40px - 64px - 110px)"
      />
    </FocusSheet>
  );
}
