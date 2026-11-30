"use client";

import { occlusionMode, type OcclusionMode } from "@deephaus/shared";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { OcclusionCanvas } from "./occlusion-canvas";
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

const MODES: Array<{ value: OcclusionMode; label: string; help: string }> = [
  { value: "hide-all", label: "Hide all, guess one", help: "Every label stays covered and one is asked at a time." },
  { value: "hide-one", label: "Hide one, guess one", help: "Only the asked label is covered; the rest stay readable." },
];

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
  const sheetRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const opener = document.activeElement as HTMLElement | null;
    sheetRef.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = previous;
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  const data = editor.data;
  if (!data || typeof document === "undefined") return null;
  const mode = occlusionMode(data);
  const help = MODES.find((m) => m.value === mode)!.help;

  return createPortal(
    <div className="io-focus" role="dialog" aria-modal="true" aria-label={`Edit masks: ${title || "image occlusion"}`}>
      <div className="io-focus__scrim" onClick={() => !primaryBusy && onClose()} />
      <div
        ref={sheetRef}
        className="io-focus__sheet"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          if (editor.selected) editor.select(null);
          else if (!primaryBusy) onCloseRef.current();
        }}
      >
        <header className="io-focus__head">
          <button type="button" className="io-icon-btn io-icon-btn--lg" aria-label="Close editor" onClick={onClose} disabled={primaryBusy}>
            <i className="ri-close-line" aria-hidden />
          </button>
          <div className="io-focus__title">
            {onTitleChange ? (
              <label>
                <span className="io-sr">Card title</span>
                <input value={title} placeholder="Card title (optional)" onChange={(event) => onTitleChange(event.target.value)} disabled={disabled} />
              </label>
            ) : (
              <span className="io-focus__name">{title || "Image occlusion"}</span>
            )}
            <span className="io-focus__sub">{subtitle}</span>
          </div>
          <div className="io-focus__history">
            <button type="button" className="io-icon-btn io-icon-btn--lg" aria-label="Undo" title="Undo (⌘Z)" disabled={!editor.canUndo || disabled} onClick={editor.undo}>
              <i className="ri-arrow-go-back-line" aria-hidden />
            </button>
            <button type="button" className="io-icon-btn io-icon-btn--lg" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!editor.canRedo || disabled} onClick={editor.redo}>
              <i className="ri-arrow-go-forward-line" aria-hidden />
            </button>
          </div>
          <span className="io-spacer" />
          {onDetect ? (
            <button type="button" className="btn btn-secondary" disabled={disabled || detecting} onClick={onDetect}>
              <i className={detecting ? "ri-loader-4-line icon-spin" : "ri-sparkling-2-line"} aria-hidden />
              {detecting ? "Finding labels…" : "Detect labels"}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" disabled={primaryDisabled || primaryBusy || detecting} onClick={onPrimary}>
            {primaryBusy ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            {primaryLabel}
          </button>
        </header>

        <div className="io-focus__body">
          <div className="io-focus__canvas">
            <OcclusionCanvas
              editor={editor}
              variant="focus"
              disabled={disabled}
              detecting={detecting}
              maxImageHeight="calc(100vh - 40px - 64px - 110px)"
            />
          </div>

          <aside className="io-focus__side" aria-label="Cards from this picture">
            <div className="io-focus__mode">
              <span className="io-focus__label" id="io-mode-label">While studying</span>
              <div className="io-seg" role="radiogroup" aria-labelledby="io-mode-label">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    role="radio"
                    aria-checked={mode === m.value}
                    className={mode === m.value ? "is-on" : undefined}
                    disabled={disabled}
                    onClick={() => editor.setMode(m.value)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <span className="io-focus__help">{help}</span>
            </div>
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
        </div>
      </div>
    </div>,
    document.body,
  );
}
