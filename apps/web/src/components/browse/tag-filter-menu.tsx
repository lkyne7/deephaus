"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { tagAncestorPaths, tagLeafName, tagParentPath } from "@deephaus/shared";
import { apiFetch } from "@/lib/api/fetch";
import type { BrowseTagOption } from "@/lib/browse/cards";

/** Pause after typing before a tag search runs. */
const SEARCH_DELAY_MS = 200;
/** Key for the top level of the tag tree in the loaded-levels map. */
const TOP = "";

type Props = {
  deckId: string;
  value: string;
  onChange: (tag: string) => void;
  /** Bumped when tags change on cards, so an open menu's counts refresh. */
  version: number;
  disabled?: boolean;
};

type Level = { tags: BrowseTagOption[]; total: number } | "loading" | "failed";

async function fetchTags(params: URLSearchParams): Promise<{ tags: BrowseTagOption[]; total: number }> {
  const res = await apiFetch(`/api/browse/tags?${params}`, { credentials: "include" });
  if (!res.ok) throw new Error(String(res.status));
  return (await res.json()) as { tags: BrowseTagOption[]; total: number };
}

/**
 * The Cards page's Tag filter. Subtags (`Cardiology::Arrhythmia`) show as a
 * tree that opens one level at a time, and choosing a tag takes its subtags
 * too. A big collection has tens of thousands of tags, so the tree loads each
 * level from the server as it opens, and typing searches every tag by name.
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
  // The tree: each loaded level by its parent's path, and which tags are open.
  const [levels, setLevels] = useState<Map<string, Level>>(() => new Map());
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  // Bumped when loaded levels go stale, so an answer to an older request is dropped.
  const generation = useRef(0);
  const searching = query.trim() !== "";

  // Search while the menu is open and something is typed, after a pause in typing.
  useEffect(() => {
    if (!open || !searching) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const params = new URLSearchParams();
          if (deckId) params.set("deck_id", deckId);
          params.set("q", query.trim());
          const data = await fetchTags(params);
          if (cancelled) return;
          setOptions(data.tags);
          setTotal(data.total);
          setFailed(false);
        } catch {
          if (!cancelled) setFailed(true);
        }
      })();
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, searching, query, deckId, version]);

  // Load each tree level that is showing and not loaded yet.
  useEffect(() => {
    if (!open || searching) return;
    const wanted = [TOP, ...expanded].filter((parent) => !levels.has(parent));
    if (wanted.length === 0) return;
    setLevels((prev) => {
      const next = new Map(prev);
      for (const parent of wanted) next.set(parent, "loading");
      return next;
    });
    const asked = generation.current;
    const keep = (parent: string, level: Level) =>
      setLevels((prev) =>
        asked === generation.current && prev.has(parent) ? new Map(prev).set(parent, level) : prev,
      );
    for (const parent of wanted) {
      const params = new URLSearchParams({ tree: "1" });
      if (deckId) params.set("deck_id", deckId);
      if (parent) params.set("parent", parent);
      fetchTags(params).then(
        (data) => keep(parent, data),
        () => keep(parent, "failed"),
      );
    }
  }, [open, searching, expanded, levels, deckId]);

  // A different deck has different tags, and changed tags change the counts.
  useEffect(() => {
    generation.current += 1;
    setOptions(null);
    setLevels(new Map());
  }, [deckId, version]);
  useEffect(() => {
    setQuery("");
    setExpanded(new Set());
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

  function openMenu() {
    // Open the tree down to the chosen subtag, so it shows where it sits.
    if (value && tagParentPath(value)) {
      setExpanded((prev) => new Set([...prev, ...tagAncestorPaths(value).slice(0, -1)]));
    }
    setOpen(true);
  }

  function choose(tag: string) {
    onChange(tag);
    setOpen(false);
  }

  function toggle(path: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const shown = options ?? [];
  const more = total - shown.length;
  const top = levels.get(TOP);

  function renderLevel(parent: string, depth: number): ReactNode {
    const level = levels.get(parent);
    if (level === undefined || level === "loading") {
      return parent ? <TreeNote depth={depth}>Loading…</TreeNote> : null;
    }
    if (level === "failed") {
      return parent ? <TreeNote depth={depth}>Couldn&apos;t load these tags.</TreeNote> : null;
    }
    const hidden = level.total - level.tags.length;
    return (
      <>
        {level.tags.map((option) => {
          const isOpen = expanded.has(option.tag);
          return (
            <div key={option.tag} role="none">
              <TagOption
                label={option.name ?? option.tag}
                title={option.tag}
                count={option.cards}
                depth={depth}
                expandable={Boolean(option.has_children)}
                expanded={isOpen}
                onToggle={() => toggle(option.tag)}
                active={option.tag === value}
                onSelect={() => choose(option.tag)}
              />
              {isOpen ? renderLevel(option.tag, depth + 1) : null}
            </div>
          );
        })}
        {hidden > 0 ? (
          <TreeNote depth={depth}>
            {hidden.toLocaleString()} more {parent ? "here" : "tags"}. Type to search.
          </TreeNote>
        ) : null}
      </>
    );
  }

  return (
    <div ref={rootRef} className="untitled-menu-select dh-tag-filter">
      <button
        type="button"
        className={`untitled-menu-select__trigger${open ? " is-open" : ""}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={value ? `Tag: ${value}` : "Tag"}
        title={value || undefined}
        onClick={() => (open ? setOpen(false) : openMenu())}
      >
        <i className="ri-price-tag-3-line" aria-hidden />
        <span className="untitled-menu-select__label">{value ? tagLeafName(value) : "All tags"}</span>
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
                if (e.key === "Enter" && searching && shown[0]) {
                  e.preventDefault();
                  choose(shown[0].tag);
                }
              }}
            />
          </label>
          <div className="dh-tag-filter__list">
            {searching ? (
              <>
                {shown.map((option) => (
                  <TagOption
                    key={option.tag}
                    label={option.tag}
                    count={option.cards}
                    active={option.tag === value}
                    onSelect={() => choose(option.tag)}
                  />
                ))}
                {options === null && !failed ? <p className="dh-tag-filter__note">Searching…</p> : null}
                {failed ? <p className="dh-tag-filter__note">Couldn&apos;t load tags. Try again.</p> : null}
                {options !== null && shown.length === 0 && !failed ? (
                  <p className="dh-tag-filter__note">No tags match.</p>
                ) : null}
                {more > 0 ? (
                  <p className="dh-tag-filter__note">{more.toLocaleString()} more match. Type to narrow.</p>
                ) : null}
              </>
            ) : (
              <>
                <TagOption label="All tags" active={!value} onSelect={() => choose("")} />
                {renderLevel(TOP, 0)}
                {top === undefined || top === "loading" ? (
                  <p className="dh-tag-filter__note">Loading tags…</p>
                ) : null}
                {top === "failed" ? <p className="dh-tag-filter__note">Couldn&apos;t load tags. Try again.</p> : null}
                {top !== undefined && top !== "loading" && top !== "failed" && top.tags.length === 0 ? (
                  <p className="dh-tag-filter__note">No tags yet.</p>
                ) : null}
              </>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function TreeNote({ depth, children }: { depth: number; children: ReactNode }) {
  return (
    <p className="dh-tag-filter__note" style={{ paddingLeft: 10 + depth * 16 + 24 }}>
      {children}
    </p>
  );
}

function TagOption({
  label,
  title,
  count,
  active,
  onSelect,
  depth,
  expandable = false,
  expanded = false,
  onToggle,
}: {
  label: string;
  title?: string;
  count?: number;
  active: boolean;
  onSelect: () => void;
  /** Set in the tree: how deep the tag sits. */
  depth?: number;
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const inTree = depth !== undefined;
  return (
    <div className="dh-tag-filter__row" role="none" style={inTree ? { paddingLeft: depth * 16 } : undefined}>
      {inTree ? (
        expandable ? (
          <button
            type="button"
            className="dh-tag-filter__toggle"
            aria-label={`${expanded ? "Hide" : "Show"} tags under ${label}`}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <i className={expanded ? "ri-arrow-down-s-line" : "ri-arrow-right-s-line"} aria-hidden />
          </button>
        ) : (
          <span className="dh-tag-filter__toggle" aria-hidden />
        )
      ) : null}
      <button
        type="button"
        role="menuitemradio"
        aria-checked={active}
        className={`dh-menu-item${active ? " is-active" : ""}`}
        onClick={onSelect}
        title={title ?? label}
      >
        {inTree ? null : <i className="ri-price-tag-3-line dh-menu-item__icon" aria-hidden />}
        <span className="dh-menu-item__label">{label}</span>
        {count != null ? <span className="dh-tag-filter__count">{count.toLocaleString()}</span> : null}
        {active ? <i className="ri-check-line dh-menu-item__check" aria-hidden /> : null}
      </button>
    </div>
  );
}
