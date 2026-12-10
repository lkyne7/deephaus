"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { apiFetch } from "@/lib/api/fetch";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  type BrowseCardRow,
  type BrowseCardState,
  type BrowseSelectAll,
  type BrowseFilters,
  cardAnswerText,
  cardPreviewText,
} from "@/lib/browse/cards";
import { CardFieldEditor } from "@/components/card-field-editor";
import { ImageOcclusionCardSection } from "@/components/image-occlusion/image-occlusion-card-section";
import {
  CARD_SORT_OPTIONS,
  DEFAULT_CARD_SORT,
  MAX_NEW_CARD_MOVE,
  cardTypeLabel,
  newCardMoveNotice,
  plainText,
  stripClozeMarkup,
  type CardPosition,
  type CardSort,
  type CardType,
  type ImageOcclusionData,
  type NewCardMove,
  type NewCardMoveNotice,
  type NewCardMoveResult,
} from "@deephaus/shared";
import { CardSaveStatus } from "@/components/card-save-status";
import {
  CardStudyPreviewLauncher,
  type CardStudyPreviewCard,
} from "@/components/card-study-preview";
import { CardContentRenderer } from "@/components/rich-text/card-content-renderer";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { CardTagsEditor, parseTagsInput } from "@/components/card-tags-editor";
import { TagFilterMenu } from "@/components/browse/tag-filter-menu";
import { CardLinkedSource } from "@/components/card-editor/card-linked-source";
import { CardOneByOneToggle } from "@/components/card-editor/card-one-by-one-toggle";
import { CardPanelMenu } from "@/components/card-editor/card-panel-menu";
import { useAutoSaveCard } from "@/hooks/use-auto-save-card";
import { BATCH_REQUEST_SIZE, CardBatchRequestError, sendCardBatch, type CardBatchResult } from "@/lib/cards/batch-request";
import { buildCardUpdateBody, cardUpdateSnapshot, updateCardApi } from "@/lib/cards/update";
import { MoveCardsMenu, OrderCardsMenu, TagCardsMenu } from "@/components/browse/bulk-card-menus";
import { CardsListSkeleton } from "@/components/browse/cards-skeleton";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { BulkBar } from "@/components/workbench/bulk-bar";
import {
  handleListKeyDown,
  useSelectAllShortcut,
  useSlashToSearch,
} from "@/components/workbench/list-keyboard";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { useSettled } from "@/components/workbench/use-settled";
import { cardStatsKey, scheduleLine, type CardStats } from "@/lib/cards/card-stats";
import { deckStudyHref } from "@/lib/study/study-href";
import { swrFetcher } from "@/lib/client-cache/fetcher";
import { invalidateDeckCaches } from "@/lib/client-cache/prefetch";
import "@/components/workbench/workbench.css";
import "@/components/browse/cards.css";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { useCollapsingHead } from "@/components/workbench/use-collapsing-head";

type DeckOption = { id: string; name: string };

type Props = {
  initialDecks: DeckOption[];
};

const PAGE_SIZE = 50;

/** One bulk action, as `POST /api/browse/batch` takes it (without the card ids). */
type BatchAction =
  | { action: "suspend" | "unsuspend" | "delete" }
  | { action: "move"; deck_id: string; deckName: string }
  | { action: "tag" | "untag"; tag: string };

type BatchResult = CardBatchResult;

/** A bulk action's result message, with what can be done about it. */
type BrowseNotice = {
  message: string;
  /** Where the cards were, to undo Study first or Study last. */
  undo?: CardPosition[];
  study?: NewCardMoveNotice["study"];
};

async function errorText(res: Response): Promise<string> {
  const text = await res.text();
  try {
    return (JSON.parse(text) as { error?: string }).error ?? text;
  } catch {
    return text;
  }
}

/** What the progress line calls each bulk action while it runs. */
const BATCH_VERBS: Record<BatchAction["action"], string> = {
  move: "Moving",
  tag: "Tagging",
  untag: "Untagging",
  suspend: "Suspending",
  unsuspend: "Unsuspending",
  delete: "Deleting",
};

function cardsNoun(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "card" : "cards"}`;
}

export function CardBrowseView({ initialDecks }: Props) {
  const benchPanel = useBenchPanel("cards");
  const router = useRouter();
  const searchParams = useSearchParams();
  // Defensive: dedupe by id so the deck <option> keys can never collide, even if
  // the source cache ever yields a duplicate row.
  const decks = useMemo(() => {
    const seen = new Set<string>();
    return initialDecks.filter((d) => {
      if (seen.has(d.id)) return false;
      seen.add(d.id);
      return true;
    });
  }, [initialDecks]);
  const [tags, setTags] = useState<string[]>([]);
  const deckFromUrl = searchParams.get("deck") ?? "";
  const qFromUrl = searchParams.get("q") ?? "";
  const cardFromUrl = searchParams.get("card");
  const [deckId, setDeckId] = useState<string>(() =>
    deckFromUrl && initialDecks.some((d) => d.id === deckFromUrl) ? deckFromUrl : "",
  );
  const [tag, setTag] = useState<string>("");
  const [cardState, setCardState] = useState<BrowseCardState | "">("");
  const [sort, setSort] = useState<CardSort>(DEFAULT_CARD_SORT);
  const [search, setSearch] = useState(() => qFromUrl);
  const [debouncedSearch, setDebouncedSearch] = useState(() => qFromUrl.trim());
  const [cards, setCards] = useState<BrowseCardRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<BrowseNotice | null>(null);
  /** How far a bulk action over many cards has got, while it runs. */
  const [batchProgress, setBatchProgress] = useState<{ verb: string; done: number; total: number } | null>(null);
  const [tagsVersion, setTagsVersion] = useState(0);
  const {
    focusedId,
    setFocusedId,
    focused,
    checkedIds,
    actionTargets,
    bulk,
    allChecked,
    handleRowClick,
    toggleChecked: toggleRowChecked,
    toggleFocused,
    selectAll: selectAllOnPage,
    clearSelection,
    focusOnly,
    moveFocus,
  } = useListSelection(cards);
  const [draft, setDraft] = useState<Partial<BrowseCardRow>>({});
  const [tagsInput, setTagsInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const headCollapsed = useCollapsingHead(listRef);
  const searchRef = useRef<HTMLInputElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardsLengthRef = useRef(0);
  const loadingMoreRef = useRef(false);
  // Bumped by every fresh (non-append) load: a response from an older load, or
  // a page appended to an older list, is dropped instead of replacing the list.
  const listGenerationRef = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (deckFromUrl && decks.some((d) => d.id === deckFromUrl)) {
      setDeckId(deckFromUrl);
    }
  }, [deckFromUrl, decks]);

  useEffect(() => {
    setSearch(qFromUrl);
  }, [qFromUrl]);

  // The card a link names (a search result) is the one to open. The link also
  // sets the filters, so this holds until the list they load has arrived; after
  // that the choice is the reader's.
  const openedLinkRef = useRef("");
  const loadedForRef = useRef("");
  useEffect(() => {
    if (!cardFromUrl) {
      openedLinkRef.current = "";
      return;
    }
    const list = JSON.stringify([deckFromUrl, qFromUrl.trim()]);
    const link = `${cardFromUrl} ${list}`;
    if (openedLinkRef.current === link) return;
    if (focusOnly(cardFromUrl) && loadedForRef.current === list) openedLinkRef.current = link;
  }, [cardFromUrl, deckFromUrl, qFromUrl, focusOnly]);

  useEffect(() => {
    listRef.current?.focus();
  }, []);

  useSlashToSearch(searchRef);
  // "Select all" (and ⌘A) covers every card the filters match, not only the
  // pages loaded so far: see selectAll below.
  useSelectAllShortcut(() => selectAllRef.current(), listRef);

  useEffect(() => {
    setCards([]);
    setTotal(0);
    clearSelection();
  }, [deckId, tag, cardState, debouncedSearch, sort, clearSelection]);

  useEffect(() => {
    cardsLengthRef.current = cards.length;
  }, [cards.length]);

  /** The list's filters as query parameters, shared by paging and "Select all". */
  const filterParams = useCallback(() => {
    const params = new URLSearchParams();
    if (deckId) params.set("deck_id", deckId);
    if (tag) params.set("tag", tag);
    if (cardState) params.set("state", cardState);
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (sort !== DEFAULT_CARD_SORT) params.set("sort", sort);
    return params;
  }, [deckId, tag, cardState, debouncedSearch, sort]);

  const loadCards = useCallback(async (append = false) => {
    if (append) {
      if (loadingMoreRef.current) return;
      loadingMoreRef.current = true;
      setLoadingMore(true);
    } else {
      listGenerationRef.current++;
      setLoading(true);
    }
    const generation = listGenerationRef.current;
    const isStale = () => generation !== listGenerationRef.current;
    setError(null);
    try {
      const params = filterParams();
      params.set("limit", String(PAGE_SIZE));
      params.set("offset", String(append ? cardsLengthRef.current : 0));

      const res = await apiFetch(`/api/browse/cards?${params}`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      const data = (await res.json()) as {
        cards: BrowseCardRow[];
        total: number;
      };
      if (isStale()) return;
      // Defensive: guarantee unique card ids so React row keys never collide,
      // even if a future query/join or a stale response yields a duplicate row.
      const seen = new Set<string>();
      const uniqueCards = data.cards.filter((c) => {
        if (seen.has(c.id)) return false;
        seen.add(c.id);
        return true;
      });
      if (append) {
        setCards((prev) => {
          const existing = new Set(prev.map((c) => c.id));
          return [...prev, ...uniqueCards.filter((c) => !existing.has(c.id))];
        });
      } else {
        setCards(uniqueCards);
        loadedForRef.current = JSON.stringify([params.get("deck_id") ?? "", params.get("q") ?? ""]);
      }
      setTotal(data.total);
    } catch (e) {
      if (!append && !isStale()) {
        setError(e instanceof Error ? e.message : "Failed to load cards");
      }
    } finally {
      if (append) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      } else if (!isStale()) {
        setLoading(false);
      }
    }
  }, [filterParams]);

  useEffect(() => {
    void loadCards();
  }, [loadCards]);

  // Tag list is deck-scoped, so it only needs to refresh when the deck changes —
  // not on every keystroke or page, which is what made browse feel sluggish.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const params = new URLSearchParams();
        if (deckId) params.set("deck_id", deckId);
        const res = await apiFetch(`/api/browse/filters?${params}`, { credentials: "include" });
        if (!res.ok) return;
        const data = (await res.json()) as { filters: BrowseFilters | null };
        if (!cancelled && data.filters) setTags(data.filters.tags);
      } catch {
        // Non-fatal: the cards list still works without the tag filter list.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deckId, tagsVersion]);

  // A result message steps aside by itself.
  useEffect(() => {
    if (!notice) return;
    // One with buttons stays long enough to read and reach them.
    const timer = window.setTimeout(() => setNotice(null), notice.undo || notice.study ? 20_000 : 7000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // A tag chosen in one deck may not be in the next one: ask the server, since
  // the page doesn't hold every tag (a big collection has tens of thousands).
  const tagRef = useRef(tag);
  tagRef.current = tag;
  useEffect(() => {
    const chosen = tagRef.current;
    if (!chosen) return;
    let cancelled = false;
    void (async () => {
      try {
        const params = new URLSearchParams({ q: chosen, limit: "1" });
        if (deckId) params.set("deck_id", deckId);
        const res = await apiFetch(`/api/browse/tags?${params}`, { credentials: "include" });
        if (!res.ok) return;
        const data = (await res.json()) as { tags: { tag: string }[] };
        if (!cancelled && data.tags[0]?.tag !== chosen && tagRef.current === chosen) setTag("");
      } catch {
        // Keep the filter; at worst the list says no cards match.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deckId]);

  const draftFocusIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!focusedId) {
      draftFocusIdRef.current = null;
      setDraft({});
      setTagsInput("");
      return;
    }
    const card = cards.find((c) => c.id === focusedId);
    if (!card) return;
    if (draftFocusIdRef.current === focusedId) return;
    draftFocusIdRef.current = focusedId;
    setDraft({
      ...card,
      back: card.type === "basic" ? card.back ?? card.extra : card.back,
      extra: card.type === "basic" ? null : card.extra,
    });
    setTagsInput(card.tags.join(", "));
  }, [focusedId, cards]);

  useEffect(() => {
    if (!focusedId) return;
    rowRefs.current.get(focusedId)?.scrollIntoView({ block: "nearest" });
  }, [focusedId]);

  const hasMore = cards.length < total;
  const loadedCount = Math.min(cards.length, total);
  const hasActiveFilters = Boolean(deckId || tag || cardState || debouncedSearch);

  useEffect(() => {
    const root = listRef.current;
    const target = loadMoreRef.current;
    if (!root || !target || !hasMore || loading || loadingMore) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadCards(true);
        }
      },
      { root, rootMargin: "240px", threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, loadCards, cards.length]);

  useEffect(() => {
    if (!focusedId || !hasMore || loading || loadingMore) return;
    const idx = cards.findIndex((c) => c.id === focusedId);
    if (idx >= cards.length - 5) {
      void loadCards(true);
    }
  }, [focusedId, cards, hasMore, loading, loadingMore, loadCards]);

  const clearFilters = useCallback(() => {
    setDeckId("");
    setTag("");
    setCardState("");
    setSearch("");
    router.replace("/cards");
  }, [router]);
  // "Select all" with more cards than are loaded: the loaded rows are checked at
  // once, and every matching card's id is fetched so bulk actions reach them all.
  const [allMatching, setAllMatching] = useState<BrowseSelectAll | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const selectAllGenerationRef = useRef(0);
  const selectAll = useCallback(async () => {
    selectAllOnPage();
    if (!hasMore) return;
    const generation = ++selectAllGenerationRef.current;
    setSelectingAll(true);
    try {
      const params = filterParams();
      params.set("select_all", "1");
      const res = await apiFetch(`/api/browse/cards?${params}`, { credentials: "include" });
      if (!res.ok) throw new Error(await errorText(res));
      const data = (await res.json()) as Partial<BrowseSelectAll> | null;
      // Anything without ids (an older local route answered with a page of
      // cards) is not a selection; rendering it as one took the screen down.
      if (!data || !Array.isArray(data.ids)) throw new Error("the card list didn't come back");
      const selection: BrowseSelectAll = {
        ids: data.ids,
        suspended: Number(data.suspended ?? 0),
        total: Number(data.total ?? data.ids.length),
        tags: Array.isArray(data.tags) ? data.tags : [],
        truncated: Boolean(data.truncated),
      };
      if (generation !== selectAllGenerationRef.current) return;
      setAllMatching(selection);
      if (selection.truncated) {
        setNotice({
          message: `Selected the first ${cardsNoun(selection.ids.length)}; that's the most one selection can hold.`,
        });
      }
    } catch (e) {
      if (generation !== selectAllGenerationRef.current) return;
      setError(e instanceof Error ? `Couldn't select every card: ${e.message}` : "Couldn't select every card");
    } finally {
      if (generation === selectAllGenerationRef.current) setSelectingAll(false);
    }
  }, [selectAllOnPage, hasMore, filterParams]);
  const selectAllRef = useRef(selectAll);
  selectAllRef.current = selectAll;

  // Unchecking anything (a row, Clear, a new filter) leaves "all matching" behind.
  const checkedSizeRef = useRef(0);
  useEffect(() => {
    const previous = checkedSizeRef.current;
    checkedSizeRef.current = checkedIds.size;
    if (checkedIds.size >= previous) return;
    selectAllGenerationRef.current++;
    setAllMatching(null);
    setSelectingAll(false);
  }, [checkedIds]);
  // Pages that load while everything is selected come in checked, as do any that
  // loaded while the ids were on their way. Only then: an unchecked row stays unchecked.
  const loadedCountRef = useRef(cards.length);
  const hadAllMatchingRef = useRef(false);
  useEffect(() => {
    const grew = cards.length > loadedCountRef.current;
    const justSelected = Boolean(allMatching) && !hadAllMatchingRef.current;
    loadedCountRef.current = cards.length;
    hadAllMatchingRef.current = Boolean(allMatching);
    if (allMatching && (grew || justSelected)) selectAllOnPage();
  }, [cards.length, allMatching, selectAllOnPage]);

  /** What bulk actions act on: every matching card once "Select all" has them, else the checked rows. */
  const bulkIds = useMemo(
    () => (allMatching ? allMatching.ids : actionTargets.map((card) => card.id)),
    [allMatching, actionTargets],
  );
  const selectedCount = allMatching ? allMatching.ids.length : checkedIds.size;
  const everySelected = Boolean(allMatching) || (allChecked && !hasMore);
  const selectAllLabel = selectingAll ? "Selecting all…" : `Select all ${total.toLocaleString()}`;

  const setRowRef = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  }, []);

  async function runBatch(
    request: BatchAction | BatchAction["action"],
    ids: string[] = bulkIds,
  ) {
    const batch: BatchAction =
      typeof request === "string" ? ({ action: request } as BatchAction) : request;
    if (ids.length === 0) return;

    if (batch.action === "delete") {
      const noun = ids.length === 1 ? "this card" : `${ids.length.toLocaleString()} cards`;
      if (!confirm(`Delete ${noun}? This cannot be undone.`)) return;
    }

    setBatchBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { deckName: _deckName, ...body } = { deckName: undefined, ...batch };
      // A large selection goes out a few hundred cards at a time; say how far it has got.
      const verb = BATCH_VERBS[batch.action];
      if (ids.length > BATCH_REQUEST_SIZE) setBatchProgress({ verb, done: 0, total: ids.length });
      const result = await sendCardBatch(ids, async (cardIds) => {
        const res = await apiFetch("/api/browse/batch", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, card_ids: cardIds }),
        });
        if (!res.ok) throw new Error(await errorText(res));
        return (await res.json().catch(() => ({}))) as BatchResult;
      }, (done, total) => {
        if (total > BATCH_REQUEST_SIZE) setBatchProgress({ verb, done, total });
      });

      if (batch.action === "tag" || batch.action === "untag") {
        // Tags change in place, and the selection stays for the next action.
        const tag = result.tag ?? batch.tag;
        const target = new Set(ids);
        const retag = (tags: string[]) =>
          batch.action === "tag"
            ? tags.includes(tag) ? tags : [...tags, tag]
            : tags.filter((value) => value !== tag);
        setCards((prev) => prev.map((c) => (target.has(c.id) ? { ...c, tags: retag(c.tags) } : c)));
        // The remove-tag menu after "Select all" lists the selection's tags.
        setAllMatching((all) => (all ? { ...all, tags: retag(all.tags) } : all));
        // The focused card's editor holds its own copy of the tags.
        if (focusedId && target.has(focusedId)) {
          setTagsInput((current) => retag(parseTagsInput(current)).join(", "));
        }
        setTagsVersion((version) => version + 1);
        const changed = result.updated ?? 0;
        setNotice({
          message:
            batch.action === "tag"
              ? changed === 0 ? `Those cards already have “${tag}”.` : `Tagged ${cardsNoun(changed)} “${tag}”.`
              : changed === 0 ? `None of those cards have “${tag}”.` : `Removed “${tag}” from ${cardsNoun(changed)}.`,
        });
        return;
      }

      if (batch.action === "move") {
        const moved = result.moved ?? 0;
        const kept = result.kept_for_images ?? 0;
        setNotice({
          message: [
            moved > 0 ? `Moved ${cardsNoun(moved)} to ${batch.deckName}.` : "Those cards are already in that deck.",
            kept > 0
              ? `${cardsNoun(kept)} stayed: ${kept === 1 ? "its" : "their"} images belong to the source ${kept === 1 ? "it" : "they"} came from.`
              : null,
          ]
            .filter(Boolean)
            .join(" "),
        });
        if (moved > 0) invalidateDeckCaches();
      } else {
        const done = result.updated ?? ids.length;
        setNotice({
          message:
            batch.action === "delete"
              ? `Deleted ${cardsNoun(done)}.`
              : batch.action === "suspend"
                ? `Suspended ${cardsNoun(done)}.`
                : `Unsuspended ${cardsNoun(done)}.`,
        });
        // Deck card counts and due counts changed.
        invalidateDeckCaches();
      }

      clearSelection();
      await loadCards();
    } catch (e) {
      // The earlier requests of a large selection went through: show what is left.
      if (e instanceof CardBatchRequestError && e.done > 0) {
        clearSelection();
        await loadCards();
      }
      setError(e instanceof Error ? e.message : "Batch action failed");
    } finally {
      setBatchBusy(false);
      setBatchProgress(null);
      // The bulk bar unmounts with the selection; keep the shortcuts live.
      listRef.current?.focus({ preventScroll: true });
    }
  }

  /** One request for Study first, Study last or their undo, then the list as it now stands. */
  async function changeOrder<T>(body: Record<string, unknown>, done: (result: T) => void) {
    setBatchBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch("/api/browse/batch", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await errorText(res));
      done((await res.json()) as T);
      await loadCards();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't change the order");
    } finally {
      setBatchBusy(false);
      listRef.current?.focus({ preventScroll: true });
    }
  }

  async function moveInLine(move: NewCardMove, ids: string[] = bulkIds) {
    if (ids.length === 0) return;
    if (ids.length > MAX_NEW_CARD_MOVE) {
      setError(`Choose up to ${MAX_NEW_CARD_MOVE.toLocaleString()} cards to move at once.`);
      return;
    }
    await changeOrder<NewCardMoveResult>({ action: move, card_ids: ids }, (result) => {
      setNotice({
        ...newCardMoveNotice(move, result),
        undo: result.previous.length > 0 ? result.previous : undefined,
      });
      if (result.moved > 0 && bulk) clearSelection();
    });
  }

  async function undoMove(positions: CardPosition[]) {
    await changeOrder({ action: "restore_order", positions }, () =>
      setNotice({ message: "Back in the order they were." }),
    );
  }

  async function toggleSuspendForTargets() {
    if (bulkIds.length === 0) return;
    const allSuspended = allMatching
      ? allMatching.suspended === allMatching.ids.length
      : actionTargets.every((c) => c.suspended);
    await runBatch(allSuspended ? "unsuspend" : "suspend");
  }

  const selectionTags = useMemo(() => {
    const seen = new Set<string>(allMatching ? allMatching.tags : []);
    if (!allMatching) for (const card of actionTargets) for (const value of card.tags) seen.add(value);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [allMatching, actionTargets]);

  // How the focused card is doing, once the focus has settled on it.
  const settledFocusId = useSettled(focusedId, 160);
  const { data: statsData, error: statsError } = useSWR<CardStats>(
    focusedId && !bulk && settledFocusId === focusedId ? cardStatsKey(focusedId) : null,
    swrFetcher,
    { revalidateOnFocus: false },
  );

  const parsedTags = useMemo(() => parseTagsInput(tagsInput), [tagsInput]);

  const previewCard = useMemo((): CardStudyPreviewCard | null => {
    if (!focused) return null;
    const type = (draft.type ?? focused.type) as CardStudyPreviewCard["type"];
    return {
      type,
      front: type === "cloze" ? null : (draft.front ?? focused.front ?? null),
      back: type === "basic" ? (draft.back ?? focused.back ?? null) : (draft.back ?? focused.back ?? null),
      cloze_text: type === "cloze" ? (draft.cloze_text ?? focused.cloze_text ?? null) : null,
      extra: type === "basic" ? null : (draft.extra ?? focused.extra ?? null),
      occlusion_data:
        type === "image-occlusion"
          ? ((draft.occlusion_data as ImageOcclusionData | undefined) ??
            focused.occlusion_data ??
            null)
          : undefined,
      one_by_one: type === "cloze" && (draft.one_by_one ?? focused.one_by_one) === true,
      tags: parsedTags,
    };
  }, [focused, draft, parsedTags]);

  const saveSnapshot = useMemo(() => {
    if (!focused) return "";
    const cardType = (draft.type ?? focused.type) as "basic" | "cloze" | "image-occlusion";
    return cardUpdateSnapshot({
      type: cardType,
      front: draft.front ?? focused.front,
      back: draft.back ?? focused.back,
      cloze_text: draft.cloze_text ?? focused.cloze_text,
      extra: draft.extra ?? focused.extra,
      occlusion_data:
        (draft.occlusion_data as ImageOcclusionData | undefined) ??
        (focused.occlusion_data as ImageOcclusionData | undefined) ??
        null,
      one_by_one: (draft.one_by_one ?? focused.one_by_one) === true,
      tags: parsedTags,
    });
  }, [focused, draft, parsedTags]);

  const persistFocusedCard = useCallback(async () => {
    if (!focused) return;
    const cardType = (draft.type ?? focused.type) as "basic" | "cloze" | "image-occlusion";
    const body = buildCardUpdateBody({
      type: cardType,
      front: draft.front ?? focused.front,
      back: draft.back ?? focused.back,
      cloze_text: draft.cloze_text ?? focused.cloze_text,
      extra: draft.extra ?? focused.extra,
      occlusion_data:
        (draft.occlusion_data as ImageOcclusionData | undefined) ??
        (focused.occlusion_data as ImageOcclusionData | undefined) ??
        null,
      one_by_one: (draft.one_by_one ?? focused.one_by_one) === true,
      tags: parsedTags,
    });
    const saved = await updateCardApi<BrowseCardRow>(focused.id, body);
    // Merge even when this save is no longer the latest edit (say, focus moved
    // from A to B): the row must hold what was saved, or returning to A would
    // rebuild the draft from stale text and the next edit would overwrite it.
    setCards((prev) =>
      prev.map((c) => (c.id === saved.id ? { ...c, ...saved } : c)),
    );
  }, [focused, draft, parsedTags]);

  const { status: saveStatus, error: saveError, flush } = useAutoSaveCard({
    cardId: focused?.id ?? null,
    snapshot: saveSnapshot,
    // Only auto-save once the draft belongs to the focused card. On a card switch
    // the focused id updates one render before the draft does; gating here avoids
    // saving a stale/mismatched snapshot back to the newly focused card.
    enabled:
      Boolean(focused) &&
      draft.id === focusedId &&
      checkedIds.size <= 1 &&
      !batchBusy,
    onRestore: (value) => { const restored = JSON.parse(value); setDraft(previous=>({...previous,...restored})); setTagsInput((restored.tags ?? []).join(", ")); },
    save: persistFocusedCard,
    updatedAt: focused?.updated_at ?? null,
  });

  async function toggleSuspendSingle(next: boolean) {
    if (!focused) return;
    setSaving(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/cards/${focused.id}/suspend`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suspended: next }),
      });
      if (!res.ok) throw new Error(await res.text());
      setCards((prev) =>
        prev.map((c) => (c.id === focused.id ? { ...c, suspended: next } : c)),
      );
      setDraft((d) => ({ ...d, suspended: next }));
      if (cardState) await loadCards();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update suspend state");
    } finally {
      setSaving(false);
    }
  }

  function onListKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    handleListKeyDown(e, {
      moveFocus,
      toggleFocused,
      selectAll: () => void selectAll(),
      clearSelection,
      hasSelection: bulk,
      onOpen: benchPanel.show,
      onDelete: () => void runBatch("delete"),
      extra: (event, mod) => {
        if (mod && event.key.toLowerCase() === "j") {
          event.preventDefault();
          void toggleSuspendForTargets();
          return true;
        }
        return false;
      },
    });
  }

  function clearBulkFromBar() {
    clearSelection();
    listRef.current?.focus({ preventScroll: true });
  }

  function selectAllFromButton() {
    void selectAll();
    listRef.current?.focus({ preventScroll: true });
  }

  const editorCardType = (draft.type ?? focused?.type) as CardType | undefined;

  return (
    <BenchPanelProvider value={benchPanel}>
    <div className="dh-bench dh-cards" {...benchPanel.benchProps}>
      <BenchResizer panel={benchPanel} />
      <div className="dh-bench-main">
        <div className="dh-bench-top" data-head={headCollapsed ? "collapsed" : "open"}>
          <h1 className="dh-title dh-bench-title">Cards</h1>
          <label className="untitled-search dh-bench-search">
            <i className="ri-search-line" aria-hidden />
            <input
              ref={searchRef}
              type="search"
              className="untitled-search-input"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                total > 0 && !hasActiveFilters
                  ? `Search ${total.toLocaleString()} cards…`
                  : "Search cards…"
              }
              aria-label="Search cards"
            />
            <kbd className="dh-kbd">/</kbd>
          </label>
          <div className="dh-bench-filters">
            <div className="dh-bench-filter" data-active={deckId ? "" : undefined}>
              <UntitledMenuSelect
                icon="ri-folder-3-line"
                value={deckId}
                onChange={setDeckId}
                aria-label="Deck"
                menuWidth={320}
                options={[
                  { value: "", label: "All decks", icon: "ri-folder-3-line" },
                  ...decks.map((d) => ({
                    value: d.id,
                    label: d.name,
                    icon: "ri-folder-3-line" as const,
                  })),
                ]}
              />
            </div>
            <div className="dh-bench-filter" data-active={tag ? "" : undefined}>
              <TagFilterMenu
                deckId={deckId}
                value={tag}
                onChange={setTag}
                version={tagsVersion}
              />
            </div>
            <div className="dh-bench-filter" data-active={cardState ? "" : undefined}>
              <UntitledMenuSelect
                value={cardState}
                onChange={(value) => setCardState(value as BrowseCardState | "")}
                aria-label="State"
                menuWidth={200}
                options={[
                  { value: "", label: "Any state" },
                  { value: "active", label: "Active" },
                  { value: "suspended", label: "Suspended" },
                ]}
              />
            </div>
            {hasActiveFilters ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={clearFilters}
                aria-label="Clear all filters"
              >
                Clear filters
              </button>
            ) : null}
            <span className="dh-spacer" />
            <div className="dh-bench-filter">
              <UntitledMenuSelect
                icon="ri-arrow-up-down-line"
                value={sort}
                onChange={(value) => setSort(value as CardSort)}
                aria-label="Sort cards"
                menuWidth={240}
                options={CARD_SORT_OPTIONS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
              />
            </div>
            <span className="dh-bench-count">
              {loading && cards.length === 0 ? (
                <SkeletonBar width={64} height={12} />
              ) : total === 0 ? (
                "No cards"
              ) : (
                `${loadedCount.toLocaleString()} of ${total.toLocaleString()}`
              )}
            </span>
          </div>
          {error ? (
            <div className="dh-note dh-bench-error" role="alert">
              <i className="ri-error-warning-line" aria-hidden />
              <span>{error}</span>
            </div>
          ) : batchProgress ? (
            <div className="dh-note dh-bench-notice" role="status">
              <span className="dh-spinner" aria-hidden />
              <span>
                {batchProgress.verb} {batchProgress.done.toLocaleString()} of{" "}
                {cardsNoun(batchProgress.total)}…
              </span>
            </div>
          ) : notice ? (
            <div className="dh-note dh-bench-notice" role="status">
              <i className="ri-check-line" aria-hidden />
              <span>{notice.message}</span>
              {notice.study ? (
                <Link
                  className="dh-bench-notice__action"
                  href={deckStudyHref(notice.study.deckId, { newLimit: notice.study.newLimit })}
                >
                  {notice.study.label}
                </Link>
              ) : null}
              {notice.undo ? (
                <button
                  type="button"
                  className="dh-bench-notice__action"
                  disabled={batchBusy}
                  onClick={() => void undoMove(notice.undo!)}
                >
                  Undo
                </button>
              ) : null}
              <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}>
                <i className="ri-close-line" aria-hidden />
              </button>
            </div>
          ) : null}
        </div>

        <div
          ref={listRef}
          className="dh-bench-list"
          data-selecting={bulk ? "" : undefined}
          tabIndex={0}
          onKeyDown={onListKeyDown}
          role={cards.length > 0 ? "list" : undefined}
          aria-label="Card list"
          title="↑↓ move · ⌘A select all · ⌘J suspend · Space toggle · Del delete"
        >
          {loading && cards.length === 0 ? (
            <CardsListSkeleton />
          ) : cards.length === 0 ? (
            error ? null : hasActiveFilters ? (
              <div className="dh-empty">
                <h2>No cards match your filters</h2>
                <p>Try a different search, or clear the filters.</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={clearFilters}>
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="dh-empty">
                <h2>You don&apos;t have any cards yet</h2>
                <p>Create a deck from your notes, a PDF, or a link to get started.</p>
                <Link href="/create" className="btn btn-primary btn-sm">
                  <i className="ri-add-line" aria-hidden />
                  Create cards
                </Link>
              </div>
            )
          ) : (
            <>
              {cards.map((card, index) => (
                <CardRow
                  key={card.id}
                  card={card}
                  focused={card.id === focusedId}
                  checked={checkedIds.has(card.id)}
                  rowRef={(el) => setRowRef(card.id, el)}
                  onClick={(e) => {
                    benchPanel.show();
                    handleRowClick(card, index, e);
                  }}
                  onToggle={() => {
                    toggleRowChecked(card.id, index);
                    setFocusedId(card.id);
                  }}
                />
              ))}
              {hasMore ? (
                <div ref={loadMoreRef} className="dh-bench-more" aria-hidden>
                  {loadingMore ? (
                    <>
                      <i className="ri-loader-4-line icon-spin" /> Loading more…
                    </>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>

        {bulk ? (
          <BulkBar
            count={selectedCount}
            label="Selected cards"
            onClear={clearBulkFromBar}
            selectAll={everySelected ? null : { label: selectAllLabel, onSelect: selectAllFromButton }}
          >
            <MoveCardsMenu
              // Filtered to one deck, every card is already in it.
              decks={deckId ? decks.filter((deck) => deck.id !== deckId) : decks}
              count={bulkIds.length}
              disabled={batchBusy}
              onMove={(deck) => void runBatch({ action: "move", deck_id: deck.id, deckName: deck.name })}
            />
            <OrderCardsMenu
              count={bulkIds.length}
              disabled={batchBusy}
              onMove={(move) => void moveInLine(move)}
            />
            <TagCardsMenu
              knownTags={tags}
              selectionTags={selectionTags}
              count={bulkIds.length}
              disabled={batchBusy}
              onApply={(action, value) => void runBatch({ action, tag: value })}
            />
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={batchBusy}
              onClick={() => void runBatch("suspend")}
            >
              Suspend
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={batchBusy}
              onClick={() => void runBatch("unsuspend")}
            >
              Unsuspend
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm dh-bench-danger"
              disabled={batchBusy}
              onClick={() => void runBatch("delete")}
            >
              Delete
            </button>
          </BulkBar>
        ) : null}
      </div>

      <aside className="dh-panel dh-panel--float dh-bench-panel dh-cards-panel" aria-label="Card editor">
        {bulk ? (
          <div className="dh-bench-panel__empty">
            <span>{selectedCount.toLocaleString()} cards selected</span>
            {!everySelected ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={selectAllFromButton}>
                {selectAllLabel}
              </button>
            ) : null}
          </div>
        ) : !focused || !editorCardType ? (
          <div className="dh-bench-panel__empty">
            <span>Select a card to edit</span>
            <BenchPanelClose corner />
          </div>
        ) : (
          <>
            <div className="dh-panel__head dh-bench-panel__head">
              <div className="dh-bench-panel__heading">
                <Link
                  href={`/decks?deck=${focused.deck_id}`}
                  className="dh-bench-panel__title dh-cards-panel__deck"
                  title="Show this deck in Decks"
                >
                  <span>{focused.deck_name}</span>
                  <i className="ri-arrow-right-up-line" aria-hidden />
                </Link>
                <div className="dh-bench-panel__sub">{cardTypeLabel(editorCardType, "short")}</div>
              </div>
              <span className="dh-spacer" />
              {previewCard ? (
                <CardStudyPreviewLauncher
                  key={focused.id}
                  card={previewCard}
                  disabled={batchBusy}
                  compact
                />
              ) : null}
              <CardPanelMenu
                disabled={batchBusy}
                onOpenInCreate={() => {
                  const href = `/create?deck=${focused.deck_id}&card=${focused.id}`;
                  // Save any edit still waiting, so Create opens the card as it reads here.
                  void flush()
                    .catch(() => undefined)
                    .finally(() => router.push(href));
                }}
                onMoveInLine={(move) => void moveInLine(move, [focused.id])}
                onDelete={() => void runBatch("delete", [focused.id])}
              />
              <BenchPanelClose />
            </div>

            <div className="dh-panel__body dh-cards-panel__body">
              {editorCardType === "image-occlusion" ? (
                <ImageOcclusionCardSection
                  key={`${focused.id}-occlusion`}
                  cardId={focused.id}
                  front={draft.front ?? focused.front ?? ""}
                  back={draft.back ?? focused.back ?? ""}
                  occlusionData={draft.occlusion_data ?? focused.occlusion_data ?? null}
                  disabled={batchBusy}
                  onChange={(patch) =>
                    setDraft((d) => ({
                      ...d,
                      type: patch.type,
                      front: patch.front,
                      back: patch.back,
                      occlusion_data: patch.occlusion_data,
                      cloze_text: null,
                      extra: null,
                    }))
                  }
                />
              ) : (
                <>
                  <CardFieldEditor
                    key={`${focused.id}-front`}
                    label="Front"
                    cardId={focused.id}
                    allowCloze={editorCardType === "cloze"}
                    value={
                      editorCardType === "cloze"
                        ? (draft.cloze_text ?? focused.cloze_text ?? "")
                        : (draft.front ?? focused.front ?? "")
                    }
                    onChange={(v) =>
                      setDraft((d) =>
                        editorCardType === "cloze"
                          ? { ...d, cloze_text: v }
                          : { ...d, front: v },
                      )
                    }
                    placeholder={
                      editorCardType === "cloze"
                        ? "Cloze text: select text and use C or C1/C2/C3"
                        : "Question"
                    }
                    disabled={batchBusy}
                  />
                  <CardFieldEditor
                    key={`${focused.id}-back`}
                    label="Back"
                    cardId={focused.id}
                    value={
                      editorCardType === "cloze"
                        ? (draft.extra ?? focused.extra ?? "")
                        : (draft.back ?? draft.extra ?? focused.back ?? focused.extra ?? "")
                    }
                    onChange={(v) =>
                      setDraft((d) =>
                        editorCardType === "cloze"
                          ? { ...d, extra: v }
                          : { ...d, back: v, extra: null },
                      )
                    }
                    placeholder={editorCardType === "cloze" ? "Answer shown on reveal" : "Answer"}
                    disabled={batchBusy}
                  />
                  {editorCardType === "cloze" ? (
                    <CardOneByOneToggle
                      checked={(draft.one_by_one ?? focused.one_by_one) === true}
                      disabled={batchBusy}
                      onChange={(checked) => setDraft((d) => ({ ...d, one_by_one: checked }))}
                    />
                  ) : null}
                </>
              )}

              <CardTagsEditor
                key={`${focused.id}-tags`}
                value={tagsInput}
                onChange={setTagsInput}
                disabled={batchBusy}
                variant="pills"
              />

              {settledFocusId === focusedId ? (
                <CardLinkedSource
                  key={`${focused.id}-source`}
                  cardId={focused.id}
                  quote={focused.source_quote}
                  sourceRef={focused.source_ref}
                  deckId={focused.deck_id}
                />
              ) : null}

              {statsError ? null : (
                <div className="dh-cards-panel__schedule">
                  <i className="ri-time-line" aria-hidden />
                  {statsData && settledFocusId === focusedId ? (
                    <span>{scheduleLine(statsData, Boolean(draft.suspended ?? focused.suspended))}</span>
                  ) : (
                    <SkeletonBar width={190} height={12} />
                  )}
                </div>
              )}
            </div>

            <div className="dh-panel__foot dh-bench-panel__foot">
              <CardSaveStatus
                status={saveStatus === "idle" ? "saved" : saveStatus}
                error={saveError}
                onRetry={() => {
                  void flush().catch(() => undefined);
                }}
              />
              <span className="dh-spacer" />
              <SuspendToggle
                suspended={Boolean(draft.suspended ?? focused.suspended)}
                disabled={saving || batchBusy}
                onChange={(next) => void toggleSuspendSingle(next)}
              />
            </div>
          </>
        )}
      </aside>
    </div>
    </BenchPanelProvider>
  );
}

function CardRow({
  card,
  focused,
  checked,
  rowRef,
  onClick,
  onToggle,
}: {
  card: BrowseCardRow;
  focused: boolean;
  checked: boolean;
  rowRef: (el: HTMLDivElement | null) => void;
  onClick: (event: ReactMouseEvent) => void;
  onToggle: () => void;
}) {
  const question = cardPreviewText(card);
  const answer = cardAnswerText(card);
  const className = [
    "dh-bench-row",
    focused ? "is-focused" : "",
    checked ? "is-selected" : "",
    card.suspended ? "is-suspended" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={rowRef}
      className={className}
      role="listitem"
      aria-current={focused ? "true" : undefined}
      onClick={onClick}
      onMouseDown={(e) => {
        // Shift-click extends the selection; don't let it select page text too.
        if (e.shiftKey) e.preventDefault();
      }}
    >
      <span
        className="dh-bench-row__check"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
      >
        <input
          type="checkbox"
          checked={checked}
          aria-label={`Select ${plainText(stripClozeMarkup(question)) || "card"}`}
          onChange={onToggle}
          onClick={(e) => e.stopPropagation()}
        />
      </span>
      <div className="dh-bench-row__body">
        <div className="dh-cards-row__question">
          {!question ? (
            "No text"
          ) : card.type === "image-occlusion" ? (
            question
          ) : (
            <CardContentRenderer
              content={card.type === "cloze" ? card.cloze_text : card.front}
              clozeMode={card.type === "cloze" ? "revealed" : "none"}
            />
          )}
        </div>
        {answer ? (
          <div className="dh-cards-row__answer">
            <CardContentRenderer
              content={card.type === "basic" ? (card.back ?? card.extra) : card.extra}
            />
          </div>
        ) : null}
        <div className="dh-cards-row__meta">
          <span className="dh-cards-row__source">
            {[card.deck_name, card.tags.join(", ")].filter(Boolean).join(" · ")}
          </span>
          {card.suspended ? (
            <span className="dh-cards-row__state">
              <i className="ri-pause-circle-line" aria-hidden />
              Suspended
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function SuspendToggle({
  suspended,
  disabled,
  onChange,
}: {
  suspended: boolean;
  disabled?: boolean;
  onChange: (suspended: boolean) => void;
}) {
  return (
    <span className="dh-bench-switch">
      <span className="dh-bench-switch__label">{suspended ? "Suspended" : "Active"}</span>
      <button
        type="button"
        role="switch"
        className="dh-toggle"
        aria-checked={!suspended}
        aria-label={suspended ? "Suspended, click to activate" : "Active, click to suspend"}
        disabled={disabled}
        onClick={() => onChange(!suspended)}
      />
    </span>
  );
}
