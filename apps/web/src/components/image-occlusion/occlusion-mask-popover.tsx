"use client";

import { occlusionRectOrd, type OcclusionRect } from "@deephaus/shared";
import { useEffect, useRef, useState } from "react";
import type { OcclusionEditorState } from "./use-occlusion-editor";

type Props = {
  editor: OcclusionEditorState;
  rect: OcclusionRect;
  disabled?: boolean;
  /** "float" sits over the picture beside the box; "inline" fills a list row. */
  placement?: "float" | "inline";
};

/**
 * Edit one box: its answer (the label), an optional hint, which card it
 * belongs to, and delete. Text commits on blur or Enter, so typing makes one
 * undo step rather than one per key.
 */
export function OcclusionMaskPopover({ editor, rect, disabled = false, placement = "float" }: Props) {
  const ord = occlusionRectOrd(rect);
  const [label, setLabel] = useState(rect.label ?? "");
  const [hint, setHint] = useState(rect.hint ?? "");
  const [showHint, setShowHint] = useState(Boolean(rect.hint?.trim()));
  const [cardNote, setCardNote] = useState<string | null>(null);
  const labelInput = useRef<HTMLInputElement>(null);
  const hintInput = useRef<HTMLInputElement>(null);

  // The other editor (or undo) may change this box; follow it unless this field is being typed in.
  useEffect(() => {
    if (document.activeElement !== labelInput.current) setLabel(rect.label ?? "");
  }, [rect.label]);
  useEffect(() => {
    if (document.activeElement !== hintInput.current) setHint(rect.hint ?? "");
    if (rect.hint?.trim()) setShowHint(true);
  }, [rect.hint]);

  const group = editor.groups.find((g) => g.ord === ord);
  const shares = (group?.rects.length ?? 1) > 1;
  const others = editor.groups.filter((g) => g.ord !== ord);

  const commitLabel = () => {
    const next = label.trim();
    if (next !== (rect.label ?? "").trim()) editor.patchRect(rect.id, { label: next || undefined });
  };
  const commitHint = () => {
    const next = hint.trim();
    if (next !== (rect.hint ?? "").trim()) editor.patchRect(rect.id, { hint: next || undefined });
  };

  const below = rect.y + rect.height < 0.68;
  const style: React.CSSProperties | undefined =
    placement === "float"
      ? {
          left: `clamp(8px, calc(${rect.x * 100}% - 8px), calc(100% - min(300px, 100% - 16px) - 8px))`,
          ...(below ? { top: `calc(${(rect.y + rect.height) * 100}% + 12px)` } : { bottom: `calc(${(1 - rect.y) * 100}% + 12px)` }),
        }
      : undefined;

  return (
    <div
      className={`io-pop io-pop--${placement}`}
      style={style}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          editor.select(null);
        }
      }}
    >
      <div className="io-pop__row">
        <span className="io-num is-active" aria-hidden>
          {ord}
        </span>
        <label className="io-pop__field">
          <span className="io-sr">Answer</span>
          <input
            ref={labelInput}
            value={label}
            disabled={disabled}
            placeholder="Answer under this box"
            autoFocus={placement === "float" && !rect.label}
            onChange={(event) => setLabel(event.target.value)}
            onBlur={commitLabel}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitLabel();
              }
            }}
          />
        </label>
        <button
          type="button"
          className="io-icon-btn"
          aria-label="Delete box"
          disabled={disabled}
          onClick={() => editor.removeRect(rect.id)}
        >
          <i className="ri-delete-bin-line" aria-hidden />
        </button>
      </div>

      {showHint ? (
        <label className="io-pop__field io-pop__field--hint">
          <span className="io-sr">Hint</span>
          <input
            ref={hintInput}
            value={hint}
            disabled={disabled}
            placeholder="Hint shown on the mask"
            autoFocus={!rect.hint}
            onChange={(event) => setHint(event.target.value)}
            onBlur={commitHint}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitHint();
              }
            }}
          />
        </label>
      ) : null}

      <div className="io-pop__meta">
        {shares ? (
          <>
            <span>Shares card {ord} with {group!.rects.length - 1} other box{group!.rects.length === 2 ? "" : "es"}</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (!editor.separate(rect.id)) setCardNote("An image holds up to 9 cards.");
              }}
            >
              Own card
            </button>
          </>
        ) : (
          <>
            <span>Its own card</span>
            {others.length > 0 ? (
              <label className="io-pop__join">
                <span className="io-sr">Join another card</span>
                <select
                  value=""
                  disabled={disabled}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (next) editor.patchRect(rect.id, { ord: next });
                  }}
                >
                  <option value="">Join a card…</option>
                  {others.map((g) => (
                    <option key={g.ord} value={g.ord}>
                      Card {g.ord}{g.label ? ` · ${g.label}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        )}
        {!showHint ? (
          <button type="button" disabled={disabled} onClick={() => setShowHint(true)}>
            Add hint
          </button>
        ) : null}
      </div>
      {cardNote ? <p className="io-pop__note">{cardNote}</p> : null}
    </div>
  );
}
