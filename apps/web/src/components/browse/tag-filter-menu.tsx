"use client";

import { useEffect, useId, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/fetch";
import type { BrowseTagOption } from "@/lib/browse/cards";

/** Pause after typing before a tag search runs. */
const SEARCH_DELAY_MS = 200;

type Props = {
  deckId: string;
  value: string;
  onChange: (tag: string) => void;
  /** Bumped when tags change on cards, so an open menu's counts refresh. */
  version: number;
  disabled?: boolean;
};

/**
 * The Cards page's Tag filter. A big collection has tens of thousands of tags,
 * so the menu searches the server as you type and lists the best matches, most
 * used first, instead of holding every tag in one list.
 */
export function TagFilterMenu({ deckId, value, onChange, version, disabled = false }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [options, setOptions] = useState<BrowseTagOption[] | null>(null);
  const [total, setTotal] = useState(0);
  const [failed, setFailed] = useState(false);

  // Search while the menu is open: at once on opening, then after a pause in typing.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        void (async () => {
          try {
            const params = new URLSearchParams();
            if (deckId) params.set("deck_id", deckId);
            if (query.trim()) params.set("q", query.trim());
            const res = await apiFetch(`/api/browse/tags?${params}`, { credentials: "include" });
            if (!res.ok) throw new Error(String(res.status));
            const data = (await res.json()) as { tags: BrowseTagOption[]; total: number };
            if (cancelled) return;
            setOptions(data.tags);
            setTotal(data.total);
            setFailed(false);
          } catch {
            if (!cancelled) setFailed(true);
          }
        })();
      },
      options === null ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // `options` only decides whether to wait; a new result shouldn't search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, query, deckId, version]);

  // A different deck has different tags.
  useEffect(() => {
    setOptions(null);
    setQuery("");
  }, [deckId]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function choose(tag: string) {
    onChange(tag);
    setOpen(false);
  }

  const shown = options ?? [];
  const more = total - shown.length;

  return (
    <div ref={rootRef} className="untitled-menu-select dh-tag-filter">
      <button
        type="button"
        className={`untitled-menu-select__trigger${open ? " is-open" : ""}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="Tag"
        onClick={() => setOpen((v) => !v)}
      >
        <i className="ri-price-tag-3-line" aria-hidden />
        <span className="untitled-menu-select__label">{value || "All tags"}</span>
        <i
          className={`${open ? "ri-arrow-up-s-line" : "ri-arrow-down-s-line"} untitled-menu-select__caret`}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Tag"
          className="untitled-menu-select__menu dh-tag-filter__menu"
          style={{ width: 320, maxWidth: "min(320px, 90vw)" }}
        >
          <label className="dh-tag-filter__search">
            <i className="ri-search-line" aria-hidden />
            <input
              ref={inputRef}
              type="search"
              value={query}
              placeholder="Search tags"
              aria-label="Search tags"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Enter takes the best match, as a search box would.
                if (e.key === "Enter" && shown[0]) {
                  e.preventDefault();
                  choose(shown[0].tag);
                }
              }}
            />
          </label>
          <div className="dh-tag-filter__list">
            {!query.trim() ? (
              <TagOption label="All tags" active={!value} onSelect={() => choose("")} />
            ) : null}
            {value && !shown.some((option) => option.tag === value) && !query.trim() ? (
              <TagOption label={value} active onSelect={() => choose(value)} />
            ) : null}
            {shown.map((option) => (
              <TagOption
                key={option.tag}
                label={option.tag}
                count={option.cards}
                active={option.tag === value}
                onSelect={() => choose(option.tag)}
              />
            ))}
            {options === null && !failed ? <p className="dh-tag-filter__note">Loading tags…</p> : null}
            {failed ? <p className="dh-tag-filter__note">Couldn&apos;t load tags. Try again.</p> : null}
            {options !== null && shown.length === 0 && !failed ? (
              <p className="dh-tag-filter__note">{query.trim() ? "No tags match." : "No tags yet."}</p>
            ) : null}
            {more > 0 ? (
              <p className="dh-tag-filter__note">
                {more.toLocaleString()} more {query.trim() ? "match" : "tags"}. Type to narrow.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TagOption({
  label,
  count,
  active,
  onSelect,
}: {
  label: string;
  count?: number;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={active}
      className={`dh-menu-item${active ? " is-active" : ""}`}
      onClick={onSelect}
      title={label}
    >
      <i className="ri-price-tag-3-line dh-menu-item__icon" aria-hidden />
      <span className="dh-menu-item__label">{label}</span>
      {count != null ? <span className="dh-tag-filter__count">{count.toLocaleString()}</span> : null}
      {active ? <i className="ri-check-line dh-menu-item__check" aria-hidden /> : null}
    </button>
  );
}
