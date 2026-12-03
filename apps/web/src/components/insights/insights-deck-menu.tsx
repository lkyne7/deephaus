"use client";

import { useEffect, useMemo, useRef, useState } from "react";

/** Long deck lists get a filter box, as on Home. */
const DECK_FILTER_MIN = 8;

type DeckOption = { deck_id: string; name: string };

/**
 * Scopes Insights to one deck or all of them. Same panel, rows and filter box
 * as the Home deck picker, in place of the browser's own select menu.
 */
export function InsightsDeckMenu({
  decks,
  value,
  allValue,
  disabled,
  onChange,
}: {
  decks: DeckOption[];
  value: string;
  allValue: string;
  disabled: boolean;
  onChange: (deckId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const showFilter = decks.length >= DECK_FILTER_MIN;
  const selected = decks.find((deck) => deck.deck_id === value) ?? null;

  const sorted = useMemo(() => [...decks].sort((a, b) => a.name.localeCompare(b.name)), [decks]);
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? sorted.filter((deck) => deck.name.toLowerCase().includes(needle)) : sorted;
  }, [sorted, query]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (showFilter) filterRef.current?.focus();
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, showFilter]);

  function choose(deckId: string) {
    onChange(deckId);
    setOpen(false);
  }

  const label = selected ? selected.name : "All decks";

  return (
    <div ref={rootRef} className="dh-insights__deck-anchor">
      <button
        type="button"
        className="dh-insights__deck"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Deck: ${label}`}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="dh-insights__deck-label">{label}</span>
        <i className="ri-arrow-down-s-line" aria-hidden />
      </button>
      {open ? (
        <div className="dh-insights-deck-menu" role="menu" aria-label="Deck">
          {showFilter ? (
            <label className="dh-insights-deck-menu__filter">
              <i className="ri-search-line" aria-hidden />
              <input
                ref={filterRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a deck…"
                aria-label="Find a deck"
              />
            </label>
          ) : null}
          {query.trim() ? null : (
            <>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!selected}
                className="dh-menu-row"
                onClick={() => choose(allValue)}
              >
                <i className="ri-stack-line" aria-hidden />
                <span className="dh-insights-deck-menu__name">All decks</span>
                {selected ? null : <i className="ri-check-line dh-insights-deck-menu__check" aria-hidden />}
              </button>
              <div className="dh-menu-sep" />
            </>
          )}
          <div className="dh-insights-deck-menu__list">
            {visible.map((deck) => {
              const active = deck.deck_id === value;
              return (
                <button
                  key={deck.deck_id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className="dh-menu-row"
                  onClick={() => choose(deck.deck_id)}
                >
                  <i className="ri-folder-3-line" aria-hidden />
                  <span className="dh-insights-deck-menu__name">{deck.name}</span>
                  {active ? <i className="ri-check-line dh-insights-deck-menu__check" aria-hidden /> : null}
                </button>
              );
            })}
            {visible.length === 0 ? (
              <p className="dh-insights-deck-menu__empty">
                {query.trim() ? `No decks match “${query.trim()}”.` : "No decks yet."}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
