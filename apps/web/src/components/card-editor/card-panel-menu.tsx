"use client";

import { useEffect, useRef, useState } from "react";
import { NEW_CARD_MOVE_LABELS, type NewCardMove } from "@deephaus/shared";
import { NEW_CARD_MOVE_ICONS } from "@/components/browse/bulk-card-menus";
import { REWRITE_COPY, type RewriteAction } from "@/components/card-editor/card-rewrite";
import "@/components/workbench/workbench.css";

type Props = {
  disabled?: boolean;
  /** Mnemonic / Regenerate; omitted for card types that don't support them. */
  rewrite?: {
    rewriting: RewriteAction | null;
    run: (action: RewriteAction) => void;
  };
  /** Opens the card in Create, for edits beyond this panel (its source, the agent). */
  onOpenInCreate?: () => void;
  /** Put the card first or last among its deck's new cards. */
  onMoveInLine?: (move: NewCardMove) => void;
  onDelete?: () => void;
};

/** The card editor's ··· menu: Open in Create, the one-click rewrites, Study first and last, and Delete. */
export function CardPanelMenu({ disabled, rewrite, onOpenInCreate, onMoveInLine, onDelete }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Close the menu, not the panel around it.
      e.stopPropagation();
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  if (!rewrite && !onOpenInCreate && !onMoveInLine && !onDelete) return null;
  const busy = rewrite?.rewriting ?? null;

  return (
    // While open, keys belong to the menu, not the Study page's shortcuts.
    <div ref={rootRef} className="dh-bench-menu" data-study-keys={open ? "ignore" : undefined}>
      <button
        type="button"
        className="dh-bench-iconbtn"
        aria-label={busy ? REWRITE_COPY[busy].busyLabel : "More card actions"}
        title={busy ? REWRITE_COPY[busy].busyLabel : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <i className={busy ? "ri-loader-4-line icon-spin" : "ri-more-line"} aria-hidden />
      </button>
      {open ? (
        <div className="dh-bench-menu__list dh-card-menu" role="menu" aria-label="Card actions">
          {onOpenInCreate ? (
            <button
              type="button"
              role="menuitem"
              className="dh-menu-row"
              onClick={() => {
                setOpen(false);
                onOpenInCreate();
              }}
            >
              <i className="ri-sparkling-2-line" aria-hidden />
              Open in Create
            </button>
          ) : null}
          {rewrite
            ? (["mnemonic", "regenerate"] as const).map((action) => (
                <button
                  key={action}
                  type="button"
                  role="menuitem"
                  className="dh-menu-row"
                  title={REWRITE_COPY[action].title}
                  disabled={busy !== null}
                  onClick={() => {
                    setOpen(false);
                    rewrite.run(action);
                  }}
                >
                  <i className={REWRITE_COPY[action].icon} aria-hidden />
                  {REWRITE_COPY[action].label}
                </button>
              ))
            : null}
          {onMoveInLine
            ? (["study_first", "study_last"] as const).map((move) => (
                <button
                  key={move}
                  type="button"
                  role="menuitem"
                  className="dh-menu-row"
                  onClick={() => {
                    setOpen(false);
                    onMoveInLine(move);
                  }}
                >
                  <i className={NEW_CARD_MOVE_ICONS[move]} aria-hidden />
                  {NEW_CARD_MOVE_LABELS[move]}
                </button>
              ))
            : null}
          {(rewrite || onOpenInCreate || onMoveInLine) && onDelete ? <div className="dh-menu-sep" role="separator" /> : null}
          {onDelete ? (
            <button
              type="button"
              role="menuitem"
              className="dh-menu-row dh-menu-row--danger"
              onClick={() => {
                setOpen(false);
                onDelete();
              }}
            >
              <i className="ri-delete-bin-line" aria-hidden />
              Delete card
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
