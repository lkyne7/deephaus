"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type RefObject,
} from "react";
import Link from "next/link";
import {
  CARD_EDITOR_TYPE_OPTIONS,
  CARD_SORT_OPTIONS,
  cardTypeLabel,
  type CardSort,
  type CardType,
  type DraftCard,
} from "@deephaus/shared";
import { CardContentRenderer } from "@/components/rich-text/card-content-renderer";
import { CardListSkeleton } from "@/components/ui/skeleton-patterns";
import { cardAnswerText, cardPreviewText, type BrowseCardState } from "@/lib/browse/cards";
import { TagFilterMenu } from "@/components/browse/tag-filter-menu";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { BulkBar } from "@/components/workbench/bulk-bar";
import { supportsCardAiActions } from "@/lib/cards/mnemonic";
import { CardsEmptyPreview } from "@/components/create/create-empty";
import "@/components/workbench/workbench.css";
import "@/components/browse/cards.css";
import { webSourceUrl } from "@/lib/sources/chunks";
import { sectionLabel, type SourceSection } from "@/lib/sources/section-names";
import { useSlashToSearch } from "@/components/workbench/list-keyboard";

/**
 * Create page — the middle column's card list.
 * ---------------------------------------------------------------------
 * Compact rows with All / New, search,
 * and a sort and filter row (source, tag, state) under the header, as on the
 * Cards page. Selected cards get the Cards page's floating bar, with the
 * actions that fit here: Edit with AI and Delete.
 * Selection state is owned by the parent (`selectedIds` + `onSelectionChange`);
 * this component handles the interaction model (toggle, shift-range, keyboard).
 */

/** A deck card plus the source it came from, when known. */
export type CreateListCard = DraftCard & { source_id?: string | null };

export type CardListFilter = "all" | "new";


/** The Cards page's sorts, newest first: the order Create starts in. */
const CREATE_SORT_OPTIONS = [
  ...CARD_SORT_OPTIONS.filter((option) => option.value === "newest"),
  ...CARD_SORT_OPTIONS.filter((option) => option.value !== "newest"),
].map((option) => ({ value: option.value, label: option.label }));
const DEFAULT_SORT: CardSort = "newest";


export type CardAiAction = "mnemonic" | "regenerate";

export type CreateCardsPaneProps = {
  cards: CreateListCard[];
  totalCards: number;
  projectId: string | null;
  cardsLoading: boolean;
  cardsRefreshing: boolean;
  loadingMoreCards: boolean;
  hasMoreCards: boolean;
  /** Disables mutations while generation/saving is in flight. */
  busy: boolean;
  focusedId: string | null;
  overlayOpen: boolean;
  flashIds: Set<string>;
  /** Cards currently being rewritten by the assistant. */
  pulseIds: Set<string>;
  /** Per-card one-click AI rewrites in flight (mnemonic / regenerate). */
  actionBusy: ReadonlyMap<string, CardAiAction>;
  /** Card whose last one-click rewrite can still be undone, and which rewrite it was. */
  rewriteNotice: { id: string; action: CardAiAction } | null;
  selectedIds: Set<string>;
  /** New cards are being generated for this deck right now. */
  generating?: boolean;
  /** Card the composer's next message is scoped to. */
  scopedCardId?: string | null;
  /** Where the header's Study action goes; omitted until the deck has cards. */
  studyHref?: string | null;
  /** Which cards the list shows: everything, or the latest generated cards. */
  filter: CardListFilter;
  onFilterChange: (next: CardListFilter) => void;
  /** Newly generated cards not opened yet; each gets a small dot. */
  newCount: number;
  unseenIds: ReadonlySet<string>;
  search: string;
  onSearchChange: (next: string) => void;
  /** The source the list is narrowed to. */
  sourceFilter: { id: string; title: string; icon: string } | null;
  sort: CardSort;
  onSortChange: (sort: CardSort) => void;
  /** The deck's sources, for the Source filter. */
  sourceOptions: ReadonlyArray<{ id: string; title: string; icon: string }>;
  onSourceFilterChange: (sourceId: string | null) => void;
  /** Only cards with this tag (and its subtags); empty for every tag. */
  tag: string;
  onTagChange: (tag: string) => void;
  cardState: BrowseCardState | "";
  onCardStateChange: (state: BrowseCardState | "") => void;
  /** Clears source, tag and state (not the sort). */
  onClearFilters: () => void;
  /** Named blocks of each source (source id → source ref → section), loaded as cards cite them. */
  sourceSections?: ReadonlyMap<string, Readonly<Record<string, SourceSection>>>;
  /** Open a card's source at the section it cites. */
  onShowCardSource?: (cardId: string) => void;
  /** The chat column is folded away; show a button to bring it back. */
  onShowChat?: () => void;
  listScrollRef: RefObject<HTMLDivElement | null>;
  loadMoreRef: RefObject<HTMLDivElement | null>;
  cardRowRefs: MutableRefObject<Map<string, HTMLElement>>;
  onSelectionChange: (next: Set<string>) => void;
  /** Select every card the search and filters match, loaded or not (Mod+A, Select all). */
  onSelectAll: () => void;
  /** Select all is fetching the ids of cards not loaded yet. */
  selectingAll?: boolean;
  /** How many cards the search and filters match. */
  matchingCount: number;
  onOpenCard: (id: string) => void;
  onCreateCard: (type: CardType) => void;
  onDeleteCard: (id: string) => void;
  onDeleteSelected: () => void;
  /** Scope the composer's next message to one card. */
  onAssistCard: (id: string) => void;
  /** Rewrite one card as an AnKing-style mnemonic card (same type). */
  onGenerateMnemonic: (id: string) => void;
  /** Rewrite one card from its source in one click. */
  onRegenerateCard: (id: string) => void;
  onUndoRewrite: () => void;
  onDismissRewriteNotice: () => void;
  /** Focus the composer to rewrite the current selection. */
  onOpenAssistant: () => void;
};

/**
 * The answer under a row's question as plain text. Only used to tell whether
 * there is anything to show: the row itself renders the answer as rich text.
 */
function rowAnswerText(card: Pick<DraftCard, "type" | "back" | "extra">): string {
  return cardAnswerText(card)
    .replace(/<[^>]+>/g, " ")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("button, input, a, textarea, select, [role='menu']"));
}

/**
 * A row's question, answer and details. Memoized: the question goes through the
 * full rich-text renderer, and the list re-renders on every click, cursor move
 * and selection change, which re-rendered every row's content each time.
 */
const CardRowBody = memo(function CardRowBody({
  card,
  isNew,
  notice,
  onUndoRewrite,
  onDismissRewriteNotice,
  section,
  onShowSource,
}: {
  card: CreateListCard;
  isNew: boolean;
  notice: CardAiAction | null;
  /** The named block of the source this card cites, once loaded. */
  section?: SourceSection;
  /** Open the card's source at its section. */
  onShowSource?: (cardId: string) => void;
  onUndoRewrite?: () => void;
  onDismissRewriteNotice?: () => void;
}) {
  const sourceLabel = card.source_ref ? sectionLabel(card.source_ref, section) : null;
  const webUrl = webSourceUrl(card.source_ref);
  const question = card.type === "cloze" ? card.cloze_text ?? "" : cardPreviewText(card);
  const answer = rowAnswerText(card);
  return (
    <div className="dh-bench-row__body">
      <div className="dh-cards-row__question">
        {question.trim() ? (
          <CardContentRenderer
            content={question}
            clozeMode={card.type === "cloze" ? "revealed" : "none"}
          />
        ) : (
          <span className="dhc-row__empty">Empty card</span>
        )}
      </div>
      {answer ? (
        <div className="dh-cards-row__answer">
          {/* Rendered like the question and the Cards page rows, so math reads as a formula, not its source. */}
          <CardContentRenderer content={card.type === "basic" ? (card.back ?? card.extra) : card.extra} />
        </div>
      ) : null}
      {notice ? (
        <div className="dh-create-card__notice" role="status">
          <i
            className={
              notice === "mnemonic"
                ? "ri-lightbulb-flash-line"
                : "ri-refresh-line"
            }
            aria-hidden
          />
          <span>{notice === "mnemonic" ? "Mnemonic card" : "Regenerated"}</span>
          <button type="button" onClick={onUndoRewrite}>
            Undo
          </button>
          <button
            type="button"
            className="dh-create-card__notice-dismiss"
            onClick={onDismissRewriteNotice}
            aria-label="Dismiss"
          >
            <i className="ri-close-line" aria-hidden />
          </button>
        </div>
      ) : null}
      <div className="dh-cards-row__meta">
        {isNew ? (
          <span className="dhc-row__new" title="New, not opened yet">
            <span className="dhc-new-dot" aria-hidden />
            New
          </span>
        ) : null}
        <span className="dh-cards-row__source" title={card.source_ref ?? undefined}>
          {cardTypeLabel(card.type, "short")}
          {card.type === "cloze" && card.one_by_one ? " · One by one" : null}
          {sourceLabel ? (
            <>
              {" · "}
              {webUrl ? (
                <a
                  className="dhc-row__section"
                  href={webUrl}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  title={`Open ${webUrl}`}
                >
                  {sourceLabel}
                </a>
              ) : card.source_id && onShowSource ? (
                <button
                  type="button"
                  className="dhc-row__section"
                  title="Show in source"
                  onClick={() => onShowSource(card.id)}
                >
                  {sourceLabel}
                </button>
              ) : (
                sourceLabel
              )}
            </>
          ) : null}
          {card.tags?.length ? ` · ${card.tags.join(", ")}` : null}
        </span>
      </div>
    </div>
  );
});

export function CreateCardsPane({
  cards,
  totalCards,
  projectId,
  cardsLoading,
  cardsRefreshing,
  loadingMoreCards,
  hasMoreCards,
  busy,
  focusedId,
  overlayOpen,
  flashIds,
  pulseIds,
  actionBusy,
  rewriteNotice,
  selectedIds,
  generating = false,
  scopedCardId = null,
  studyHref = null,
  filter,
  onFilterChange,
  newCount,
  unseenIds,
  search,
  onSearchChange,
  sourceFilter,
  sort,
  onSortChange,
  sourceOptions,
  onSourceFilterChange,
  tag,
  onTagChange,
  cardState,
  onCardStateChange,
  onClearFilters,
  onSelectAll,
  selectingAll = false,
  matchingCount,
  sourceSections,
  onShowCardSource,
  onShowChat,
  listScrollRef,
  loadMoreRef,
  cardRowRefs,
  onSelectionChange,
  onOpenCard,
  onCreateCard,
  onDeleteCard,
  onDeleteSelected,
  onAssistCard,
  onGenerateMnemonic,
  onRegenerateCard,
  onUndoRewrite,
  onDismissRewriteNotice,
  onOpenAssistant,
}: CreateCardsPaneProps) {
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashToSearch(searchRef);
  /** Keyboard cursor (index into `cards`); only drawn while the list has focus. */
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const [listFocused, setListFocused] = useState(false);
  /** Anchor for shift-click range selection. */
  const anchorIdRef = useRef<string | null>(null);

  const selectedCount = selectedIds.size;
  const selecting = selectedCount > 0;
  /** Every card the list matches is ticked, loaded or not. */
  const everySelected = selectedCount >= Math.max(matchingCount, cards.length) && cards.every((c) => selectedIds.has(c.id));

  useEffect(() => {
    if (!addMenuOpen) return;
    function onDown(e: MouseEvent) {
      if (!addMenuRef.current?.contains(e.target as Node)) setAddMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setAddMenuOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [addMenuOpen]);

  // Keep the cursor inside bounds when the list shrinks.
  useEffect(() => {
    if (cursorIndex !== null && cursorIndex >= cards.length) {
      setCursorIndex(cards.length > 0 ? cards.length - 1 : null);
    }
  }, [cards.length, cursorIndex]);

  const cardIndexById = useMemo(() => {
    const map = new Map<string, number>();
    cards.forEach((card, index) => map.set(card.id, index));
    return map;
  }, [cards]);

  const toggleCard = useCallback(
    (id: string, opts: { range?: boolean } = {}) => {
      const next = new Set(selectedIds);
      const anchorId = anchorIdRef.current;
      if (opts.range && anchorId && anchorId !== id) {
        const from = cardIndexById.get(anchorId);
        const to = cardIndexById.get(id);
        if (from !== undefined && to !== undefined) {
          const [start, end] = from < to ? [from, to] : [to, from];
          const shouldSelect = !selectedIds.has(id);
          for (let i = start; i <= end; i++) {
            const cardId = cards[i]!.id;
            if (shouldSelect) next.add(cardId);
            else next.delete(cardId);
          }
          onSelectionChange(next);
          return;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      anchorIdRef.current = id;
      onSelectionChange(next);
    },
    [cardIndexById, cards, onSelectionChange, selectedIds],
  );

  const selectAll = onSelectAll;

  const clearSelection = useCallback(() => {
    anchorIdRef.current = null;
    onSelectionChange(new Set());
  }, [onSelectionChange]);

  const scrollCursorIntoView = useCallback(
    (index: number) => {
      const card = cards[index];
      if (!card) return;
      cardRowRefs.current.get(card.id)?.scrollIntoView({ block: "nearest" });
    },
    [cards, cardRowRefs],
  );

  const moveCursor = useCallback(
    (delta: number) => {
      if (cards.length === 0) return;
      const openIndex = focusedId !== null ? cardIndexById.get(focusedId) : undefined;
      // With the card panel open the arrows step through cards, as on the Cards page.
      const base = (overlayOpen ? openIndex : undefined) ?? cursorIndex ?? openIndex ?? -1;
      const next = Math.min(cards.length - 1, Math.max(0, base + delta));
      setCursorIndex(next);
      scrollCursorIntoView(next);
      if (overlayOpen && next !== openIndex) onOpenCard(cards[next]!.id);
    },
    [cards, cursorIndex, focusedId, cardIndexById, scrollCursorIntoView, overlayOpen, onOpenCard],
  );

  const handleListKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isInteractiveTarget(e.target) && e.key !== "Escape") return;
      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAll();
        return;
      }
      if (e.key === "Escape") {
        if (selecting) {
          e.preventDefault();
          clearSelection();
        }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        moveCursor(1);
        return;
      }
      if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        moveCursor(-1);
        return;
      }
      if (cursorIndex === null) return;
      const card = cards[cursorIndex];
      if (!card) return;

      if (e.key === " " || (e.key === "x" && !mod)) {
        e.preventDefault();
        toggleCard(card.id, { range: e.shiftKey });
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        onOpenCard(card.id);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && !busy) {
        e.preventDefault();
        if (selecting) onDeleteSelected();
        else onDeleteCard(card.id);
      }
    },
    [
      busy,
      cards,
      clearSelection,
      cursorIndex,
      moveCursor,
      onDeleteCard,
      onDeleteSelected,
      onOpenCard,
      selectAll,
      selecting,
      toggleCard,
    ],
  );

  const handleTileClick = useCallback(
    (e: ReactMouseEvent<HTMLElement>, card: CreateListCard, index: number) => {
      setCursorIndex(index);
      // Checkbox / action buttons handle themselves; the tile body opens the editor.
      if (isInteractiveTarget(e.target)) return;
      if (e.metaKey || e.ctrlKey) {
        toggleCard(card.id);
        return;
      }
      if (e.shiftKey && anchorIdRef.current) {
        toggleCard(card.id, { range: true });
        return;
      }
      if (selecting) {
        // While selecting, plain clicks add to the selection rather than
        // opening the editor — matches how file pickers behave.
        toggleCard(card.id);
        return;
      }
      onOpenCard(card.id);
    },
    [onOpenCard, selecting, toggleCard],
  );

  const allCount = projectId ? totalCards : cards.length;
  const listCount = cards.length;
  /** Source, tag or state narrows the list (the sort only reorders it). */
  const filterCount = (sourceFilter ? 1 : 0) + (tag ? 1 : 0) + (cardState ? 1 : 0);
  const filtered = filter === "new" || filterCount > 0 || search.trim().length > 0;
  // Always there once the deck has cards, as on the Cards page (a filter that empties the list keeps it).
  const showFilterRow = Boolean(projectId) && (allCount > 0 || filtered);
  const showNewTab = newCount > 0 || filter === "new";

  return (
    <div className="dh-create-cards-pane" style={paneStyle}>
      <div className="dh-create-cards-header">
        <div style={headerRowStyle}>
          {onShowChat ? (
            <button
              type="button"
              className="create-topbar-control create-topbar-control--icon"
              onClick={onShowChat}
              aria-label="Show source and chat"
              title="Show source and chat"
            >
              <i className="ri-layout-left-line create-topbar-control__icon" aria-hidden />
            </button>
          ) : null}
          {showNewTab ? (
            <div className="dh-seg" role="group" aria-label="Which cards">
              <button
                type="button"
                aria-pressed={filter === "all"}
                onClick={() => onFilterChange("all")}
              >
                All <span className="dhc-seg-count">{cardsLoading && filter === "all" ? "…" : allCount}</span>
              </button>
              <button
                type="button"
                aria-pressed={filter === "new"}
                onClick={() => onFilterChange("new")}
              >
                <span className="dhc-new-dot" aria-hidden />
                New <span className="dhc-seg-count">{newCount}</span>
              </button>
            </div>
          ) : null}
          <label className="untitled-search dhc-search">
            <i className="ri-search-line" aria-hidden />
            <input
              ref={searchRef}
              type="search"
              className="untitled-search-input"
              value={search}
              // With nothing new to switch between, the count lives in the search box.
              placeholder={
                showNewTab || cardsLoading || allCount === 0
                  ? "Search cards"
                  : `Search ${allCount.toLocaleString()} ${allCount === 1 ? "card" : "cards"}`
              }
              aria-label="Search cards"
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && search) {
                  e.preventDefault();
                  onSearchChange("");
                }
              }}
            />
            <kbd className="dh-kbd">/</kbd>
          </label>
          <div className="dh-create-cards-header__actions">
            <div ref={addMenuRef} style={{ position: "relative" }}>
              <button
                type="button"
                className="create-topbar-control"
                onClick={() => setAddMenuOpen((open) => !open)}
                disabled={busy}
                aria-expanded={addMenuOpen}
                aria-haspopup="menu"
                aria-label="Create card"
                title="Create a card by hand"
              >
                <i className="ri-add-line create-topbar-control__icon" aria-hidden />
                <span className="dh-create-cards-header__label--hide-narrow">Card</span>
              </button>
              {addMenuOpen ? (
                <div className="dh-create-add-menu" role="menu" aria-label="Card type">
                  {CARD_EDITOR_TYPE_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitem"
                      className="dh-menu-item"
                      disabled={busy}
                      onClick={() => {
                        setAddMenuOpen(false);
                        onCreateCard(opt.value);
                      }}
                    >
                      <i className={`${opt.icon} dh-menu-item__icon`} aria-hidden />
                      <span className="dh-menu-item__label">{opt.shortLabel}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            {studyHref ? (
              <Link
                href={studyHref}
                className="create-topbar-control create-topbar-control--primary"
              >
                Study
              </Link>
            ) : null}
          </div>
        </div>
      </div>

      {showFilterRow ? (
        <div className="dhc-filterbar dh-bench-filters" role="toolbar" aria-label="Sort and filter cards">
          <div className="dh-bench-filter" data-active={sort !== DEFAULT_SORT ? "" : undefined}>
            <UntitledMenuSelect
              icon="ri-arrow-up-down-line"
              value={sort}
              onChange={(value) => onSortChange(value as CardSort)}
              aria-label="Sort cards"
              menuWidth={220}
              options={CREATE_SORT_OPTIONS}
            />
          </div>
          {sourceOptions.length > 0 || sourceFilter ? (
            <div className="dh-bench-filter" data-active={sourceFilter ? "" : undefined}>
              <UntitledMenuSelect
                icon={sourceFilter?.icon ?? "ri-file-list-3-line"}
                value={sourceFilter?.id ?? ""}
                onChange={(value) => onSourceFilterChange(value || null)}
                aria-label="Source"
                menuWidth={300}
                options={[
                  { value: "", label: "All sources", icon: "ri-file-list-3-line" },
                  ...sourceOptions.map((source) => ({ value: source.id, label: source.title, icon: source.icon })),
                  // A source just removed can still be the filter until the list reloads.
                  ...(sourceFilter && !sourceOptions.some((source) => source.id === sourceFilter.id)
                    ? [{ value: sourceFilter.id, label: sourceFilter.title, icon: sourceFilter.icon }]
                    : []),
                ]}
              />
            </div>
          ) : null}
          {projectId ? (
            <div className="dh-bench-filter" data-active={tag ? "" : undefined}>
              <TagFilterMenu deckId={projectId} value={tag} onChange={onTagChange} version={allCount} />
            </div>
          ) : null}
          <div className="dh-bench-filter" data-active={cardState ? "" : undefined}>
            <UntitledMenuSelect
              value={cardState}
              onChange={(value) => onCardStateChange(value as BrowseCardState | "")}
              aria-label="State"
              menuWidth={200}
              options={[
                { value: "", label: "Any state" },
                { value: "active", label: "Active" },
                { value: "suspended", label: "Suspended" },
              ]}
            />
          </div>
          {filterCount > 0 ? (
            <button type="button" className="btn btn-ghost btn-sm dhc-filterbar__clear" onClick={onClearFilters}>
              Clear filters
            </button>
          ) : null}
        </div>
      ) : null}

      {cardsLoading || (cardsRefreshing && cards.length === 0 && !generating) ? (
        <div className="dhc-card-skeleton">
          <CardListSkeleton rows={8} />
        </div>
      ) : cards.length === 0 && generating && !filtered ? (
        <div className="dhc-writing" role="status">
          <div>
            <div className="dhc-writing__title dh-shimmer-text">Generating your cards</div>
            They&apos;ll appear here as soon as they&apos;re ready.
          </div>
        </div>
      ) : cards.length === 0 && !filtered ? (
        <CardsEmptyPreview disabled={busy} onWriteCard={() => onCreateCard("basic")} />
      ) : cards.length === 0 ? (
        <div style={emptyStyles.wrap}>
          <div style={emptyStyles.anchor}>
            <i className="ri-search-line" style={emptyStyles.icon} aria-hidden />
            <p style={emptyStyles.text}>{filter === "new" ? "No new cards." : "No cards match."}</p>
          </div>
        </div>
      ) : (
        <div
          ref={listScrollRef}
          className="dh-create-cards-list dhc-rows"
          data-selecting={selecting || undefined}
          tabIndex={0}
          role="listbox"
          aria-multiselectable
          aria-label={`Deck cards, ${listCount} shown`}
          title="↑↓ move · Space select · Enter open · ⌘A select all · Esc clear"
          onKeyDown={handleListKeyDown}
          onFocus={() => setListFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setListFocused(false);
          }}
        >
          {cards.map((card, index) => {
            const selected = selectedIds.has(card.id);
            const active = card.id === focusedId && overlayOpen;
            const cursor = listFocused && cursorIndex === index;
            const aiActions = supportsCardAiActions(card.type);
            const action = actionBusy.get(card.id) ?? null;
            const isNew = unseenIds.has(card.id);
            const className = [
              "dh-bench-row",
              "dhc-row",
              selected ? "is-selected" : "",
              active || card.id === scopedCardId ? "is-focused" : "",
              cursor ? "is-cursor" : "",
              pulseIds.has(card.id) || action ? "dh-create-card--pulse" : "",
              flashIds.has(card.id) ? "dh-create-card-row--flash" : "",
            ]
              .filter(Boolean)
              .join(" ");

            return (
              <div key={card.id} role="presentation">
                <article
                  ref={(el) => {
                    if (el) cardRowRefs.current.set(card.id, el);
                    else cardRowRefs.current.delete(card.id);
                  }}
                  className={className}
                  role="option"
                  aria-selected={selected}
                  aria-label={`Card ${index + 1}${isNew ? ", new" : ""}`}
                  onClick={(e) => handleTileClick(e, card, index)}
                >
                  <span
                    className="dh-bench-row__check"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCard(card.id, { range: e.shiftKey });
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={selected}
                      aria-label={selected ? `Deselect card ${index + 1}` : `Select card ${index + 1}`}
                      onChange={() => toggleCard(card.id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </span>
                  <CardRowBody
                    card={card}
                    isNew={isNew}
                    notice={rewriteNotice?.id === card.id ? rewriteNotice.action : null}
                    onUndoRewrite={rewriteNotice?.id === card.id ? onUndoRewrite : undefined}
                    onDismissRewriteNotice={rewriteNotice?.id === card.id ? onDismissRewriteNotice : undefined}
                    section={
                      card.source_id && card.source_ref
                        ? sourceSections?.get(card.source_id)?.[card.source_ref]
                        : undefined
                    }
                    onShowSource={onShowCardSource}
                  />
                  <div className="dhc-row__actions">
                    {aiActions ? (
                      <>
                        <button
                          type="button"
                          className="dh-create-card__action dh-create-card__action--ai"
                          onClick={() => onGenerateMnemonic(card.id)}
                          disabled={busy || action !== null}
                          aria-label={`Rewrite card ${index + 1} as a mnemonic card`}
                          title="Make mnemonic card"
                        >
                          <i
                            className={
                              action === "mnemonic"
                                ? "ri-loader-4-line icon-spin"
                                : "ri-lightbulb-flash-line"
                            }
                            aria-hidden
                          />
                        </button>
                        <button
                          type="button"
                          className="dh-create-card__action dh-create-card__action--ai"
                          onClick={() => onRegenerateCard(card.id)}
                          disabled={busy || action !== null}
                          aria-label={`Regenerate card ${index + 1}`}
                          title="Regenerate card"
                        >
                          <i
                            className={
                              action === "regenerate" ? "ri-loader-4-line icon-spin" : "ri-refresh-line"
                            }
                            aria-hidden
                          />
                        </button>
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="dh-create-card__action dh-create-card__action--ai"
                      onClick={() => onAssistCard(card.id)}
                      disabled={busy}
                      aria-label={`Edit card ${index + 1} with AI`}
                      title="Edit with AI"
                    >
                      <i className="ri-sparkling-2-line" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="dh-create-card__action dh-create-card__action--danger"
                      onClick={() => onDeleteCard(card.id)}
                      disabled={busy}
                      aria-label={`Delete card ${index + 1}`}
                      title="Delete"
                    >
                      <i className="ri-delete-bin-line" aria-hidden />
                    </button>
                  </div>
                </article>
              </div>
            );
          })}
          {hasMoreCards ? (
            <div ref={loadMoreRef} className="dh-create-load-more" aria-hidden>
              {loadingMoreCards ? (
                <>
                  <i className="ri-loader-4-line icon-spin" /> Loading more…
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {selecting ? (
        <BulkBar
          count={selectedCount}
          label="Selected cards"
          onClear={clearSelection}
          selectAll={
            everySelected && !selectingAll
              ? null
              : {
                  label: selectingAll ? "Selecting all…" : `Select all ${Math.max(matchingCount, listCount).toLocaleString()}`,
                  onSelect: selectAll,
                }
          }
        >
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={onOpenAssistant}>
            <i className="ri-sparkling-2-line" aria-hidden />
            Edit with AI
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm dh-bench-danger"
            disabled={busy}
            onClick={onDeleteSelected}
          >
            Delete
          </button>
        </BulkBar>
      ) : null}
    </div>
  );
}

const paneStyle: React.CSSProperties = {
  flex: 1,
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
  position: "relative",
};

const headerRowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  width: "100%",
  minWidth: 0,
  height: "100%",
};

const emptyStyles: Record<string, React.CSSProperties> = {
  wrap: {
    position: "absolute",
    inset: "56px 0 0 0",
    pointerEvents: "none",
  },
  anchor: {
    position: "absolute",
    top: "calc(50% - 44px)",
    left: 0,
    right: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: 12,
    padding: "0 40px",
    boxSizing: "border-box",
    textAlign: "center",
  },
  icon: {
    fontSize: 36,
    lineHeight: 1,
    color: "var(--fg-quaternary)",
    flexShrink: 0,
  },
  text: {
    margin: 0,
    font: "400 14px/20px var(--font-sans)",
    color: "var(--fg-quaternary)",
    maxWidth: 300,
  },
};
