"use client";

import { OCCLUSION_ORD_MAX, occlusionRectOrd, type OcclusionRect } from "@deephaus/shared";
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
                if (!editor.separate(rect.id)) setCardNote(`An image holds up to ${OCCLUSION_ORD_MAX} cards.`);
              }}
            >
              Own card
            </button>
          </>
        ) : (
          <>
            <span>Its own card</span>
            {others.length > 0 ? (
              <JoinCardMenu
                groups={others}
                disabled={disabled}
                onJoin={(next) => editor.patchRect(rect.id, { ord: next })}
              />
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

/** "Join a card…": a small menu of the image's other cards, which scrolls when there are many. */
function JoinCardMenu({
  groups,
  disabled,
  onJoin,
}: {
  groups: Array<{ ord: number; label: string }>;
  disabled: boolean;
  onJoin: (ord: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    // Capture, so Escape closes this menu and not the popover around it.
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="io-pop__join">
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((v) => !v)}>
        Join a card
        <i className={open ? "ri-arrow-up-s-line" : "ri-arrow-down-s-line"} aria-hidden />
      </button>
      {open ? (
        <div role="menu" aria-label="Join a card" className="io-pop__join-menu">
          {groups.map((g) => (
            <button
              key={g.ord}
              type="button"
              role="menuitem"
              className="dh-menu-item"
              onClick={() => {
                onJoin(g.ord);
                setOpen(false);
              }}
            >
              <span className="io-num io-num--sm">{g.ord}</span>
              <span className={`dh-menu-item__label${g.label ? "" : " is-empty"}`}>{g.label || "No answer yet"}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
