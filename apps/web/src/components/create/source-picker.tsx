"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { sourceTypeIconClass, sourceTypeLabel } from "@/lib/sources/file-types";
import type { DeckSource } from "@/lib/sources/deck-sources";

type PendingSource = { id: string; title: string };

type Props = {
  sources: DeckSource[];
  /** Sources still uploading or being read. */
  pending: PendingSource[];
  /** The source open in the reader. */
  activeId: string | null;
  disabled?: boolean;
  onOpen: (sourceId: string) => void;
  onAdd: () => void;
  /** Delete after the user confirms. Must not delete flashcards. */
  onDelete: (sourceId: string) => Promise<void>;
};

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

export function sourceMeta(source: DeckSource): string {
  const cards = plural(source.cardCount, "card");
  if (source.pageCount && source.pageCount > 1) return `${cards} · ${plural(source.pageCount, "page")}`;
  return `${cards} · ${sourceTypeLabel(source.type)}`;
}

/** Closes a popover on an outside click or Escape. */
function useDismiss(open: boolean, rootRef: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, rootRef, close]);
}

/** Which source the left pane reads; each one can be removed from the list. */
export function SourcePicker({
  sources,
  pending,
  activeId,
  disabled,
  onOpen,
  onAdd,
  onDelete,
}: Props) {
  const [listOpen, setListOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [pendingDelete, setPendingDelete] = useState<DeckSource | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useDismiss(listOpen, listRef, () => setListOpen(false));

  const active = sources.find((source) => source.id === activeId) ?? sources[0] ?? null;
  const position = active ? sources.indexOf(active) + 1 : 0;

  async function confirmDelete() {
    if (!pendingDelete || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await onDelete(pendingDelete.id);
      setPendingDelete(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Could not delete the source.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="dhc-picker">
      <div ref={listRef} className="dhc-menu-root dhc-menu-root--shrink">
        <button
          type="button"
          className="dhc-picker__btn"
          aria-haspopup="menu"
          aria-expanded={listOpen}
          title={active ? `${active.title} · ${sourceMeta(active)}` : "Sources"}
          onClick={() => setListOpen((v) => !v)}
        >
          {active ? (
            <i className={`${sourceTypeIconClass(active.type)} dhc-picker__icon`} aria-hidden />
          ) : null}
          <span className="dhc-picker__title">{active?.title ?? "Sources"}</span>
          {sources.length + pending.length > 1 ? (
            <span className="dhc-picker__count">
              {position} of {sources.length + pending.length}
            </span>
          ) : null}
          <i className="ri-arrow-down-s-line dhc-picker__caret" aria-hidden />
        </button>
        {listOpen ? (
          <div role="menu" aria-label="Sources" className="dhc-menu dhc-menu--down dhc-menu--left" style={{ width: 320 }}>
            <div className="dhc-menu__section">Sources</div>
            {sources.map((source) => {
              const isActive = source.id === active?.id;
              return (
                <div key={source.id} className="dhc-picker__row">
                  <button
                    type="button"
                    role="menuitem"
                    className={`dh-menu-item${isActive ? " is-active" : ""}`}
                    onClick={() => {
                      setListOpen(false);
                      onOpen(source.id);
                    }}
                  >
                    <i className={`${sourceTypeIconClass(source.type)} dh-menu-item__icon`} aria-hidden />
                    <span className="dhc-menu__text">
                      <span className="dh-menu-item__label">{source.title}</span>
                      <span className="dhc-menu__desc">{sourceMeta(source)}</span>
                    </span>
                    {isActive ? <i className="ri-check-line dh-menu-item__check" aria-hidden /> : null}
                  </button>
                  <button
                    type="button"
                    className="dhc-picker__delete"
                    disabled={disabled || deleting}
                    aria-label={`Remove ${source.title}`}
                    title="Remove source"
                    onClick={() => {
                      setListOpen(false);
                      setDeleteError(null);
                      setPendingDelete(source);
                    }}
                  >
                    <i className="ri-delete-bin-line" aria-hidden />
                  </button>
                </div>
              );
            })}
            {pending.map((item) => (
              <div key={item.id} className="dh-menu-item" role="status">
                <i className="ri-loader-4-line icon-spin dh-menu-item__icon" aria-hidden />
                <span className="dhc-menu__text">
                  <span className="dh-menu-item__label">{item.title}</span>
                  <span className="dhc-menu__desc">Reading…</span>
                </span>
              </div>
            ))}
            <button
              type="button"
              role="menuitem"
              className="dh-menu-item"
              disabled={disabled}
              onClick={() => {
                setListOpen(false);
                onAdd();
              }}
            >
              <i className="ri-add-line dh-menu-item__icon" aria-hidden />
              <span className="dh-menu-item__label">Add a source</span>
            </button>
          </div>
        ) : null}
      </div>

      {pendingDelete ? (
        <AnimatedModal
          title="Remove source?"
          onClose={deleting ? () => undefined : () => setPendingDelete(null)}
          maxWidth={420}
          closeOnEscape
        >
          <div className="create-sources-flyout__confirm">
            <p className="create-sources-flyout__confirm-text">
              Remove <strong>{pendingDelete.title}</strong>? Your flashcards stay in this deck.
              Links from those cards back to this source will be removed.
            </p>
            {deleteError ? (
              <div className="create-sources-flyout__confirm-error" role="alert">
                {deleteError}
              </div>
            ) : null}
            <div className="create-sources-flyout__confirm-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => setPendingDelete(null)}
                disabled={deleting}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void confirmDelete()}
                disabled={deleting}
              >
                {deleting ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
                Remove source
              </button>
            </div>
          </div>
        </AnimatedModal>
      ) : null}
    </div>
  );
}
