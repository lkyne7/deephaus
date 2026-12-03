"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { SourceType } from "@deephaus/shared";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  boxBetween,
  clampZoom,
  cleanSelectedText,
  cropRenderScale,
  pageSourceRef,
  parsePageInput,
  placeMenu,
  stepZoom,
  textInsideBox,
  type Box,
} from "@/lib/pdf-viewer/helpers";
import { loadPdfJs, pdfAssetOptions, type PdfJsViewer } from "@/lib/pdf-viewer/load-pdfjs";
import { isTypingTarget, useModKeyLabel } from "@/lib/keyboard-shortcuts";
import { HoverHint, useHoverHint } from "@/components/ui/hover-hint";
import { CARD_ICON_FRAME, CARD_ICON_LINES, CARD_ICON_VIEWBOX } from "@/lib/card-icon";
import { locateQuote, mergeLineBoxes, placeCards, squash, type FractionBox } from "@/lib/pdf-viewer/quotes";
import "./source-viewer.css";

type Viewer = InstanceType<PdfJsViewer["PDFViewer"]>;
type EventBus = InstanceType<PdfJsViewer["EventBus"]>;
type LinkService = InstanceType<PdfJsViewer["PDFLinkService"]>;

type OutlineNode = { title: string; dest: string | unknown[] | null; items?: OutlineNode[] };
type ContentsItem = { title: string; level: number; dest: string | unknown[]; page: number | null };

/** A passage picked out on a page: its text, and where its first and last lines sit. */
type TextPick = { text: string; start: Box; end: Box };
/** A dragged area: the page it is on, where it sits, and what share of the page it covers. */
type AreaPick = {
  page: number;
  box: Box;
  share: { x: number; y: number; width: number; height: number };
  text: string;
};

/** A card to mark on the page it was made from. */
export type PageCardMark = { cardId: string; quote: string; ref: string | null };
/** A passage cards were made from: the cards, and the strips of the page it covers. */
type PassageMark = { key: string; cardIds: string[]; lines: FractionBox[] };

const MIN_PROMPT_CHARS = 20;
/** Marks are drawn for pages this close to the one being read. */
const MARK_WINDOW = 6;
const percent = (share: number) => `${share * 100}%`;

/** Where a client rectangle sits on its page, as shares of the page. */
function shareOfPage(rect: DOMRect, page: DOMRect): FractionBox {
  return {
    x: (rect.left - page.left) / page.width,
    y: (rect.top - page.top) / page.height,
    width: rect.width / page.width,
    height: rect.height / page.height,
  };
}

/** A page's text as PDF.js laid it over the page, squashed, with the way back to each character. */
type PageIndex = { text: string; from: { node: number; offset: number }[]; nodes: Text[]; rect: DOMRect };

function indexPageText(pageEl: HTMLElement): PageIndex | null {
  const layer = pageEl.querySelector(".textLayer");
  const rect = pageEl.getBoundingClientRect();
  if (!layer || rect.width === 0 || rect.height === 0) return null;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const from: PageIndex["from"] = [];
  let text = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const part = squash(node.nodeValue ?? "");
    if (!part.text) continue;
    const index = nodes.push(node as Text) - 1;
    text += part.text;
    for (const offset of part.at) from.push({ node: index, offset });
  }
  return nodes.length > 0 ? { text, from, nodes, rect } : null;
}

/** The strips a passage covers on its page, found by its quote in the page's own text. */
function passageLines(index: PageIndex, quote: string): { key: string; lines: FractionBox[] } | null {
  const found = locateQuote(index.text, squash(quote).text);
  if (!found) return null;
  const first = index.from[found.start]!;
  const last = index.from[found.end - 1]!;
  const boxes: FractionBox[] = [];
  for (let at = first.node; at <= last.node; at += 1) {
    const node = index.nodes[at]!;
    const range = document.createRange();
    range.setStart(node, at === first.node ? Math.min(first.offset, node.length) : 0);
    range.setEnd(node, at === last.node ? Math.min(last.offset + 1, node.length) : node.length);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) boxes.push(shareOfPage(rect, index.rect));
  }
  const lines = mergeLineBoxes(boxes);
  return lines.length > 0 ? { key: `${found.start}-${found.end}`, lines } : null;
}

const stripStyle = (box: FractionBox): React.CSSProperties => ({
  left: percent(box.x),
  top: percent(box.y),
  width: percent(box.width),
  height: percent(box.height),
});

function sameBoxes(a: ReadonlyMap<number, Box>, b: ReadonlyMap<number, Box>): boolean {
  if (a.size !== b.size) return false;
  for (const [page, box] of a) {
    const other = b.get(page);
    if (!other) return false;
    if (Math.abs(box.left - other.left) + Math.abs(box.top - other.top) + Math.abs(box.width - other.width) + Math.abs(box.height - other.height) > 1) {
      return false;
    }
  }
  return true;
}

const MAX_CONTENTS = 400;
const pageKey = (sourceId: string) => `dh-source-page:${sourceId}`;

function savedPage(sourceId: string): number | null {
  try {
    const value = Number(window.localStorage.getItem(pageKey(sourceId)));
    return Number.isInteger(value) && value > 1 ? value : null;
  } catch {
    return null;
  }
}

function flattenOutline(nodes: readonly OutlineNode[], level = 0, out: ContentsItem[] = []): ContentsItem[] {
  for (const node of nodes) {
    if (out.length >= MAX_CONTENTS) break;
    const title = node.title?.replace(/\s+/g, " ").trim();
    if (title && node.dest) out.push({ title, level, dest: node.dest, page: null });
    if (level < 2 && node.items?.length) flattenOutline(node.items, level + 1, out);
  }
  return out;
}

async function destinationPage(doc: PDFDocumentProxy, dest: string | unknown[]): Promise<number | null> {
  try {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    const target = Array.isArray(explicit) ? explicit[0] : null;
    if (typeof target === "number") return target + 1;
    if (target && typeof target === "object") {
      return (await doc.getPageIndex(target as Parameters<PDFDocumentProxy["getPageIndex"]>[0])) + 1;
    }
  } catch {
    // An outline entry that points nowhere still shows, without a page number.
  }
  return null;
}

/**
 * A source's PDF, drawn page by page: scroll, zoom, find, a contents list,
 * and menus that make cards from a selected passage or a dragged area. Word and PowerPoint files come through here as the PDF preview
 * the worker makes of them. If PDF.js can't open the file, `onFail` hands it
 * back so the browser's own viewer can try.
 */
export function PdfDocumentViewer({
  url,
  sourceId,
  sourceType,
  onGenerateFromSelection,
  onAskAboutSelection,
  onCreateOcclusionFromImage,
  onDownload,
  onFail,
  cardMarks,
  activeCardId,
  onOpenCard,
}: {
  url: string;
  sourceId: string;
  sourceType: SourceType;
  onGenerateFromSelection?: (text: string) => void;
  /** Hand a passage to the chat box to ask about. */
  onAskAboutSelection?: (text: string) => void;
  onCreateOcclusionFromImage?: (selection: { imageUrl: string; sourceRef: string | null }) => void | Promise<void>;
  onDownload?: () => void;
  onFail: () => void;
  /** Cards made from this source, marked on the passages they came from. Keep the array stable between renders. */
  cardMarks?: readonly PageCardMark[];
  activeCardId?: string | null;
  onOpenCard?: (cardId: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const eventBusRef = useRef<EventBus | null>(null);
  const linkServiceRef = useRef<LinkService | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;

  const [ready, setReady] = useState(false);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(0);
  const [pageText, setPageText] = useState("1");
  const [scale, setScale] = useState(1);
  const [fit, setFit] = useState(true);
  const [contents, setContents] = useState<ContentsItem[]>([]);
  const [contentsOpen, setContentsOpen] = useState(false);

  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<{ current: number; total: number; searched: boolean }>({
    current: 0,
    total: 0,
    searched: false,
  });

  const [pick, setPick] = useState<TextPick | null>(null);
  const [areaMode, setAreaMode] = useState(false);
  const [dragBox, setDragBox] = useState<Box | null>(null);
  const [area, setArea] = useState<AreaPick | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  /** Goes up each time PDF.js finishes laying text over a page. */
  const [textTick, setTextTick] = useState(0);
  /** Goes up when pages may have moved without the zoom changing. */
  const [layoutTick, setLayoutTick] = useState(0);
  const [placed, setPlaced] = useState<Map<string, { page: number; found: boolean }>>(new Map());
  const [passages, setPassages] = useState<Map<number, PassageMark[]>>(new Map());
  const [pageBoxes, setPageBoxes] = useState<Map<number, Box>>(new Map());
  const pageTextRef = useRef(new WeakMap<PDFDocumentProxy, Map<number, Promise<string>>>());
  /** Pages whose text PDF.js has finished laying out. */
  const textReadyRef = useRef(new Set<number>());
  const passageCacheRef = useRef<{ for: unknown; byPage: Map<number, PassageMark[]> }>({ for: null, byPage: new Map() });
  /** The card whose passage the pages last moved to, so each card is followed once. */
  const followedCardRef = useRef(activeCardId ?? null);
  const revealRef = useRef<{ cardId: string; page: number } | null>(null);

  const pointerDownRef = useRef(false);
  const dragRef = useRef<{ page: number; pageEl: HTMLElement; origin: { x: number; y: number }; bounds: Box } | null>(null);

  // ── Opening the document ────────────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    const pagesEl = pagesRef.current;
    if (!container || !pagesEl) return;
    let cancelled = false;
    const abort = new AbortController();
    let task: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;
    let viewer: Viewer | null = null;
    const textReady = textReadyRef.current;
    setReady(false);

    void (async () => {
      const { lib, viewer: viewerLib, assets } = await loadPdfJs();
      if (cancelled) return;

      const eventBus = new viewerLib.EventBus();
      const linkService = new viewerLib.PDFLinkService({
        eventBus,
        externalLinkTarget: viewerLib.LinkTarget.BLANK,
        externalLinkRel: "noopener noreferrer nofollow",
      });
      const findController = new viewerLib.PDFFindController({
        eventBus,
        linkService,
        updateMatchesCountOnProgress: true,
      });
      viewer = new viewerLib.PDFViewer({
        container,
        viewer: pagesEl,
        eventBus,
        linkService,
        findController,
        textLayerMode: 1,
        // Annotations are painted on the page, and links stay clickable.
        annotationMode: lib.AnnotationMode.ENABLE,
        // Not in the published types: lets the viewer drop its own listeners.
        abortSignal: abort.signal,
      } as ConstructorParameters<PdfJsViewer["PDFViewer"]>[0]);
      linkService.setViewer(viewer);
      viewerRef.current = viewer;
      eventBusRef.current = eventBus;
      linkServiceRef.current = linkService;

      const opts = { signal: abort.signal };
      eventBus.on(
        "pagesinit",
        () => {
          if (!viewer) return;
          viewer.currentScaleValue = "page-width";
          const last = savedPage(sourceId);
          if (last && last <= viewer.pagesCount) viewer.currentPageNumber = last;
          // Fitting the page scrolls its top edge to the top; show the margin above the first page too.
          else container.scrollTop = 0;
        },
        opts,
      );
      eventBus.on(
        "pagechanging",
        ({ pageNumber }: { pageNumber: number }) => {
          setPage(pageNumber);
          setPageText(String(pageNumber));
          try {
            window.localStorage.setItem(pageKey(sourceId), String(pageNumber));
          } catch {
            // Private windows may refuse storage; the page just isn't remembered.
          }
        },
        opts,
      );
      eventBus.on(
        "scalechanging",
        ({ scale: next, presetValue }: { scale: number; presetValue?: string }) => {
          setScale(next);
          setFit(presetValue === "page-width");
          // A dragged area is placed in page pixels, which a new zoom changes.
          setArea(null);
          setDragBox(null);
        },
        opts,
      );
      eventBus.on(
        "updatefindmatchescount",
        ({ matchesCount }: { matchesCount: { current: number; total: number } }) =>
          setMatches({ current: matchesCount.current, total: matchesCount.total, searched: true }),
        opts,
      );
      eventBus.on(
        "updatefindcontrolstate",
        ({ matchesCount, state }: { matchesCount: { current: number; total: number }; state: number }) =>
          // While PDF.js is still reading pages, "none yet" isn't "none".
          setMatches({
            current: matchesCount.current,
            total: matchesCount.total,
            searched: state !== viewerLib.FindState.PENDING,
          }),
        opts,
      );

      eventBus.on("pagerender", ({ pageNumber }: { pageNumber: number }) => textReadyRef.current.delete(pageNumber), opts);
      eventBus.on(
        "textlayerrendered",
        ({ pageNumber }: { pageNumber: number }) => {
          textReadyRef.current.add(pageNumber);
          setTextTick((tick) => tick + 1);
        },
        opts,
      );
      // Pages take their real size as they load, which moves the ones after them.
      eventBus.on("pagesloaded", () => setLayoutTick((tick) => tick + 1), opts);

      task = lib.getDocument({ url, ...pdfAssetOptions(assets) });
      const doc = await task.promise;
      if (cancelled) return;
      viewer.setDocument(doc);
      linkService.setDocument(doc, null);
      setPages(doc.numPages);
      setDoc(doc);
      setReady(true);

      const outline = (await doc.getOutline().catch(() => null)) as OutlineNode[] | null;
      if (cancelled || !outline?.length) return;
      const items = flattenOutline(outline);
      setContents(items);
      const numbered = await Promise.all(
        items.map(async (item, index) => (index < 200 ? { ...item, page: await destinationPage(doc, item.dest) } : item)),
      );
      if (!cancelled) setContents(numbered);
    })().catch(() => {
      if (!cancelled) onFailRef.current();
    });

    return () => {
      cancelled = true;
      abort.abort();
      viewerRef.current = null;
      eventBusRef.current = null;
      linkServiceRef.current = null;
      void task?.destroy();
      pagesEl.replaceChildren();
      setContents([]);
      setDoc(null);
      textReady.clear();
    };
  }, [url, sourceId]);

  // Keep the page fitted to the pane as the pane is resized.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const viewer = viewerRef.current;
        if (!viewer || !viewer.pagesCount || container.clientWidth === 0) return;
        if (viewer.currentScaleValue === "page-width") viewer.currentScaleValue = "page-width";
        viewer.update();
        setLayoutTick((tick) => tick + 1);
      });
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  // Pinch, or Ctrl/Cmd with the wheel, zooms the document instead of the app.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let pending = 0;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const viewer = viewerRef.current;
      if (!viewer?.pagesCount) return;
      pending += event.deltaY;
      const factor = Math.exp(-pending / 200);
      if (Math.abs(factor - 1) < 0.02) return;
      pending = 0;
      const target = clampZoom(viewer.currentScale * factor);
      if (Math.abs(target - viewer.currentScale) < 0.005) return;
      viewer.updateScale({
        drawingDelay: 300,
        scaleFactor: target / viewer.currentScale,
        origin: [event.clientX, event.clientY],
      });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    return () => container.removeEventListener("wheel", onWheel);
  }, []);

  // ── Page and zoom controls ──────────────────────────────────────────────
  const goToPage = useCallback((next: number) => {
    const viewer = viewerRef.current;
    if (viewer) viewer.currentPageNumber = next;
  }, []);

  const zoomBy = useCallback((direction: 1 | -1) => {
    const viewer = viewerRef.current;
    if (viewer) viewer.currentScale = stepZoom(viewer.currentScale, direction);
  }, []);

  const fitWidth = useCallback(() => {
    const viewer = viewerRef.current;
    if (viewer) viewer.currentScaleValue = "page-width";
  }, []);

  // ── Find ────────────────────────────────────────────────────────────────
  const runFind = useCallback((text: string, step: "new" | "next" | "previous") => {
    eventBusRef.current?.dispatch("find", {
      source: null,
      type: step === "new" ? "" : "again",
      query: text,
      caseSensitive: false,
      entireWord: false,
      highlightAll: true,
      findPrevious: step === "previous",
      matchDiacritics: false,
    });
  }, []);

  const openFind = useCallback(() => {
    setFindOpen(true);
    setContentsOpen(false);
    requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, []);

  const closeFind = useCallback(() => {
    setFindOpen(false);
    setMatches({ current: 0, total: 0, searched: false });
    eventBusRef.current?.dispatch("findbarclose", { source: null });
    containerRef.current?.focus({ preventScroll: true });
  }, []);

  // ── A selected passage ──────────────────────────────────────────────────
  const toContentBox = useCallback((rect: { left: number; top: number; width: number; height: number }): Box => {
    const container = containerRef.current!;
    const frame = container.getBoundingClientRect();
    return {
      left: rect.left - frame.left + container.scrollLeft,
      top: rect.top - frame.top + container.scrollTop,
      width: rect.width,
      height: rect.height,
    };
  }, []);

  const readSelection = useCallback(() => {
    const pagesEl = pagesRef.current;
    const selection = document.getSelection();
    if (!pagesEl || !selection || selection.isCollapsed || selection.rangeCount === 0) {
      setPick(null);
      return;
    }
    const range = selection.getRangeAt(0);
    if (!pagesEl.contains(range.commonAncestorContainer)) {
      setPick(null);
      return;
    }
    const text = cleanSelectedText(selection.toString());
    if (!text) {
      setPick(null);
      return;
    }
    // The first and last lines, measured on their own: the range's full box
    // also takes in the page-sized filler PDF.js keeps under the text.
    const lineRect = (node: Node, from: number, to: number | null): DOMRect | null => {
      try {
        const line = document.createRange();
        line.setStart(node, from);
        line.setEnd(node, to ?? (node.nodeType === Node.TEXT_NODE ? (node as Text).length : node.childNodes.length));
        const rect = line.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 ? rect : null;
      } catch {
        return null;
      }
    };
    const oneNode = range.startContainer === range.endContainer;
    const first = lineRect(range.startContainer, range.startOffset, oneNode ? range.endOffset : null);
    const last = oneNode ? first : lineRect(range.endContainer, 0, range.endOffset);
    const start = first ?? last;
    const end = last ?? first;
    if (!start || !end) {
      setPick(null);
      return;
    }
    setPick({ text, start: toContentBox(start), end: toContentBox(end) });
  }, [toContentBox]);

  useEffect(() => {
    let timer = 0;
    const onSelectionChange = () => {
      // While the mouse is down the menu waits for the drag to finish.
      if (pointerDownRef.current) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, 140);
    };
    const onPointerUp = () => {
      if (!pointerDownRef.current) return;
      pointerDownRef.current = false;
      window.clearTimeout(timer);
      timer = window.setTimeout(readSelection, 0);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("pointerup", onPointerUp);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("pointerup", onPointerUp);
    };
  }, [readSelection]);

  const clearSelection = useCallback(() => {
    document.getSelection()?.removeAllRanges();
    setPick(null);
  }, []);

  // ── Cards on their pages ────────────────────────────────────────────────
  const readPageText = useCallback((pdf: PDFDocumentProxy, pageNumber: number): Promise<string> => {
    let cache = pageTextRef.current.get(pdf);
    if (!cache) {
      cache = new Map();
      pageTextRef.current.set(pdf, cache);
    }
    let text = cache.get(pageNumber);
    if (!text) {
      text = pdf
        .getPage(pageNumber)
        .then((pdfPage) => pdfPage.getTextContent())
        .then((content) => squash(content.items.map((item) => ("str" in item ? item.str : "")).join("")).text)
        .catch(() => "");
      cache.set(pageNumber, text);
    }
    return text;
  }, []);

  // Which page each card was made from, by finding its quote in the pages its reference names.
  useEffect(() => {
    if (!doc || !cardMarks?.length) {
      setPlaced((prev) => (prev.size > 0 ? new Map() : prev));
      return;
    }
    let cancelled = false;
    void placeCards(cardMarks, doc.numPages, (pageNumber) => readPageText(doc, pageNumber), { cancelled: () => cancelled })
      .then((result) => {
        if (!cancelled) setPlaced(result);
      })
      .catch(() => {
        // Without a place, the cards just aren't marked.
      });
    return () => {
      cancelled = true;
    };
  }, [cardMarks, doc, readPageText]);

  const cardsByPage = useMemo(() => {
    const byPage = new Map<number, PageCardMark[]>();
    for (const mark of cardMarks ?? []) {
      const spot = placed.get(mark.cardId);
      if (!spot) continue;
      const list = byPage.get(spot.page);
      if (list) list.push(mark);
      else byPage.set(spot.page, [mark]);
    }
    return byPage;
  }, [cardMarks, placed]);

  // The strips each card's passage covers, measured once the page's text is laid out.
  useEffect(() => {
    const viewer = viewerRef.current;
    const cache = passageCacheRef.current;
    let changed = false;
    if (cache.for !== cardsByPage) {
      changed = cache.byPage.size > 0;
      cache.for = cardsByPage;
      cache.byPage = new Map();
    }
    if (viewer) {
      for (const [pageNumber, marks] of cardsByPage) {
        if (Math.abs(pageNumber - page) > MARK_WINDOW || cache.byPage.has(pageNumber)) continue;
        if (!textReadyRef.current.has(pageNumber)) continue;
        const pageEl = viewer.getPageView(pageNumber - 1)?.div as HTMLElement | undefined;
        const index = pageEl ? indexPageText(pageEl) : null;
        if (!index) continue;
        const found = new Map<string, PassageMark>();
        for (const mark of marks) {
          if (!placed.get(mark.cardId)?.found) continue;
          const passage = passageLines(index, mark.quote);
          if (!passage) continue;
          const same = found.get(passage.key);
          if (same) same.cardIds.push(mark.cardId);
          else found.set(passage.key, { key: passage.key, cardIds: [mark.cardId], lines: passage.lines });
        }
        cache.byPage.set(pageNumber, [...found.values()]);
        changed = true;
      }
    }
    if (changed) setPassages(new Map(cache.byPage));
  }, [cardsByPage, page, placed, textTick]);

  // Where the marked pages sit among the others, so marks can be drawn over them.
  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    const container = containerRef.current;
    if (!viewer || !container || !ready) return;
    const wanted = new Set<number>();
    for (const pageNumber of cardsByPage.keys()) if (Math.abs(pageNumber - page) <= MARK_WINDOW) wanted.add(pageNumber);
    const next = new Map<number, Box>();
    for (const pageNumber of wanted) {
      const pageEl = viewer.getPageView(pageNumber - 1)?.div as HTMLElement | undefined;
      if (pageEl) next.set(pageNumber, toContentBox(pageEl.getBoundingClientRect()));
    }
    setPageBoxes((prev) => (sameBoxes(prev, next) ? prev : next));
  }, [cardsByPage, layoutTick, page, ready, scale, textTick, toContentBox]);

  /** Open the next card of a passage or a page, after the one that is open. */
  const openNextCard = useCallback(
    (cardIds: readonly string[]) => {
      if (!onOpenCard || cardIds.length === 0) return;
      const current = activeCardId ? cardIds.indexOf(activeCardId) : -1;
      const next = cardIds[(current + 1) % cardIds.length]!;
      // The card was opened from its own passage, so the pages stay where they are.
      followedCardRef.current = next;
      onOpenCard(next);
    },
    [activeCardId, onOpenCard],
  );

  // A card opened somewhere else brings its page, and then its passage, into view.
  useEffect(() => {
    if (!activeCardId || followedCardRef.current === activeCardId) {
      if (!activeCardId) followedCardRef.current = null;
      return;
    }
    const spot = placed.get(activeCardId);
    const viewer = viewerRef.current;
    if (!spot || !viewer) return;
    followedCardRef.current = activeCardId;
    revealRef.current = spot.found ? { cardId: activeCardId, page: spot.page } : null;
    if (viewer.currentPageNumber !== spot.page) viewer.currentPageNumber = spot.page;
  }, [activeCardId, placed]);

  useEffect(() => {
    const reveal = revealRef.current;
    const container = containerRef.current;
    if (!reveal || !container) return;
    const onPage = passages.get(reveal.page);
    const box = pageBoxes.get(reveal.page);
    if (!onPage || !box) return;
    revealRef.current = null;
    const line = onPage.find((passage) => passage.cardIds.includes(reveal.cardId))?.lines[0];
    if (!line) return;
    const top = box.top + line.y * box.height;
    const inView = top >= container.scrollTop + 24 && top <= container.scrollTop + container.clientHeight - 120;
    if (!inView) container.scrollTo({ top: Math.max(0, top - container.clientHeight / 3) });
  }, [pageBoxes, passages]);

  // ── A dragged area ──────────────────────────────────────────────────────
  const leaveAreaMode = useCallback(() => {
    setAreaMode(false);
    setArea(null);
    setDragBox(null);
    dragRef.current = null;
  }, []);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const target = event.target as Element;
      if (target.closest(".dsv-menu, .dsv-marks")) return;
      pointerDownRef.current = true;
      if (!areaMode || event.button !== 0) {
        setPick(null);
        return;
      }
      const pageEl = target.closest<HTMLElement>(".page");
      if (!pageEl) return;
      event.preventDefault();
      const origin = toContentBox({ left: event.clientX, top: event.clientY, width: 0, height: 0 });
      dragRef.current = {
        page: Number(pageEl.dataset.pageNumber) || 1,
        pageEl,
        origin: { x: origin.left, y: origin.top },
        bounds: toContentBox(pageEl.getBoundingClientRect()),
      };
      setArea(null);
      setDragBox({ left: origin.left, top: origin.top, width: 0, height: 0 });
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    [areaMode, toContentBox],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      const point = toContentBox({ left: event.clientX, top: event.clientY, width: 0, height: 0 });
      setDragBox(boxBetween(drag.origin, { x: point.left, y: point.top }, drag.bounds));
    },
    [toContentBox],
  );

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      const point = toContentBox({ left: event.clientX, top: event.clientY, width: 0, height: 0 });
      const box = boxBetween(drag.origin, { x: point.left, y: point.top }, drag.bounds);
      setDragBox(null);
      if (box.width < 12 || box.height < 12) return;
      const pieces = [...drag.pageEl.querySelectorAll<HTMLElement>(".textLayer span")]
        .filter((span) => span.childElementCount === 0 && span.getAttribute("role") !== "img")
        .map((span) => ({ text: span.textContent ?? "", box: toContentBox(span.getBoundingClientRect()) }));
      setArea({
        page: drag.page,
        box,
        share: {
          x: (box.left - drag.bounds.left) / drag.bounds.width,
          y: (box.top - drag.bounds.top) / drag.bounds.height,
          width: box.width / drag.bounds.width,
          height: box.height / drag.bounds.height,
        },
        text: textInsideBox(pieces, box),
      });
    },
    [toContentBox],
  );

  /** Cut the dragged area out of its page as a picture, sharper than the screen shows it. */
  const cropArea = useCallback(async (picked: AreaPick): Promise<Blob> => {
    const pageView = viewerRef.current?.getPageView(picked.page - 1);
    const pdfPage = pageView?.pdfPage;
    if (!pageView || !pdfPage) throw new Error("That page isn't ready yet.");
    const rotation = pageView.viewport.rotation;
    const flat = pdfPage.getViewport({ scale: 1, rotation });
    const renderScale = cropRenderScale(
      { width: flat.width, height: flat.height },
      { width: picked.share.width * flat.width, height: picked.share.height * flat.height },
    );
    const viewport = pdfPage.getViewport({ scale: renderScale, rotation });
    const full = document.createElement("canvas");
    full.width = Math.ceil(viewport.width);
    full.height = Math.ceil(viewport.height);
    await pdfPage.render({ canvas: full, viewport }).promise;

    const cut = document.createElement("canvas");
    cut.width = Math.max(1, Math.round(picked.share.width * full.width));
    cut.height = Math.max(1, Math.round(picked.share.height * full.height));
    const context = cut.getContext("2d");
    if (!context) throw new Error("The picture couldn't be drawn.");
    context.drawImage(
      full,
      Math.round(picked.share.x * full.width),
      Math.round(picked.share.y * full.height),
      cut.width,
      cut.height,
      0,
      0,
      cut.width,
      cut.height,
    );
    full.width = 0;
    full.height = 0;
    return new Promise<Blob>((resolve, reject) =>
      cut.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The picture couldn't be saved."))), "image/png"),
    );
  }, []);

  const occludeArea = useCallback(async () => {
    if (!area || working || !onCreateOcclusionFromImage) return;
    setWorking(true);
    setNotice(null);
    try {
      const blob = await cropArea(area);
      const form = new FormData();
      form.append("file", blob, `page-${area.page}-figure.png`);
      const res = await fetch(`/api/sources/${sourceId}/media`, { method: "POST", credentials: "include", body: form });
      if (!res.ok) throw new Error("upload");
      const data = (await res.json()) as { url?: string };
      if (!data.url) throw new Error("upload");
      await onCreateOcclusionFromImage({ imageUrl: data.url, sourceRef: pageSourceRef(sourceType, area.page) });
      leaveAreaMode();
    } catch {
      setNotice("That figure couldn't be prepared. Try again.");
    } finally {
      setWorking(false);
    }
  }, [area, cropArea, leaveAreaMode, onCreateOcclusionFromImage, sourceId, sourceType, working]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // ── Make cards from, or ask about, what is picked ───────────────────────
  const makeCards = useCallback(() => {
    if (!onGenerateFromSelection) return;
    const text = area ? area.text : (pick?.text ?? "");
    if (text.length < MIN_PROMPT_CHARS) {
      setNotice(area ? "There isn't enough text in this area to make cards from." : "Select a sentence or more to make cards.");
      return;
    }
    onGenerateFromSelection(text);
    if (area) leaveAreaMode();
    else clearSelection();
  }, [area, clearSelection, leaveAreaMode, onGenerateFromSelection, pick]);

  /** Attach the passage to the chat box under the pages, where the question is typed. */
  const askAbout = useCallback(() => {
    if (!onAskAboutSelection) return;
    const text = area ? area.text : (pick?.text ?? "");
    if (!text) {
      if (area) setNotice("There is no text in this area to ask about.");
      return;
    }
    onAskAboutSelection(text);
    if (area) leaveAreaMode();
    else clearSelection();
  }, [area, clearSelection, leaveAreaMode, onAskAboutSelection, pick]);

  // The same keys as the text view: Mod+Shift+G makes cards, Mod+Shift+A asks.
  // They work wherever the focus is while a passage or an area is picked.
  useEffect(() => {
    if (!pick && !area) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key !== "g" && key !== "a") return;
      if (isTypingTarget(event.target)) return;
      if (key === "g" ? !onGenerateFromSelection : !onAskAboutSelection) return;
      event.preventDefault();
      if (key === "g") makeCards();
      else askAbout();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [area, askAbout, makeCards, onAskAboutSelection, onGenerateFromSelection, pick]);

  // ── Keys ────────────────────────────────────────────────────────────────
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openFind();
        return;
      }
      if (event.key !== "Escape") return;
      if (findOpen) closeFind();
      else if (contentsOpen) setContentsOpen(false);
      else if (areaMode) leaveAreaMode();
      else if (pick) clearSelection();
      else return;
      event.stopPropagation();
    },
    [areaMode, clearSelection, closeFind, contentsOpen, findOpen, leaveAreaMode, openFind, pick],
  );

  const canGenerate = Boolean(onGenerateFromSelection);
  const canAsk = Boolean(onAskAboutSelection);
  const mod = useModKeyLabel();
  const keys = (key: string) => (mod === "⌘" ? `⌘⇧${key}` : `Ctrl+Shift+${key}`);
  const areaHasText = (area?.text.length ?? 0) >= MIN_PROMPT_CHARS;
  const zoomLabel = `${Math.round(scale * 100)}%`;
  const hint = notice ?? (areaMode && !area && !dragBox ? "Drag over a figure, table or passage" : null);

  return (
    // Keys from anywhere in the viewer: find, and Escape to back out.
    <div className={`dsv${areaMode ? " dsv--area" : ""}`} onKeyDown={onKeyDown}>
      <div
        ref={containerRef}
        className="dsv-scroll"
        // A scrolling region has to be reachable by keyboard.
        tabIndex={0}
        role="document"
        aria-label="Source document"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <div ref={pagesRef} className="pdfViewer" />

        {[...pageBoxes].map(([pageNumber, box]) => {
          const marks = cardsByPage.get(pageNumber) ?? [];
          if (marks.length === 0) return null;
          const pageCardIds = marks.map((mark) => mark.cardId);
          return (
            <div key={pageNumber} className="dsv-marks" style={box}>
              {(passages.get(pageNumber) ?? []).map((passage) => {
                const active = Boolean(activeCardId) && passage.cardIds.includes(activeCardId!);
                const last = passage.lines[passage.lines.length - 1]!;
                const count = passage.cardIds.length;
                const label = count === 1 ? "Open the card made from this passage" : `Open the ${count} cards made from this passage, one after another`;
                return (
                  <Fragment key={passage.key}>
                    {passage.lines.map((line, index) => (
                      <span key={index} className={`dsv-mark${active ? " is-active" : ""}`} style={stripStyle(line)} />
                    ))}
                    {onOpenCard ? (
                      <button
                        type="button"
                        className={`dsv-mark__count${active ? " is-active" : ""}`}
                        style={{ left: percent(Math.min(0.97, last.x + last.width)), top: percent(last.y + last.height / 2) }}
                        aria-label={label}
                        title={label}
                        onClick={() => openNextCard(passage.cardIds)}
                      >
                        <CardIcon />
                        {count}
                      </button>
                    ) : null}
                  </Fragment>
                );
              })}
              {marks.length > 0 && onOpenCard ? (
                <button
                  type="button"
                  className="dsv-page-cards"
                  aria-label={`${marks.length} ${marks.length === 1 ? "card" : "cards"} made from this page. Open ${marks.length === 1 ? "it" : "the next one"}`}
                  title={`${marks.length} ${marks.length === 1 ? "card" : "cards"} made from this page`}
                  onClick={() => openNextCard(pageCardIds)}
                >
                  <CardIcon />
                  {marks.length}
                </button>
              ) : null}
            </div>
          );
        })}

        {dragBox ? <div className="dsv-area" style={dragBox} /> : null}
        {area ? <div className="dsv-area" style={area.box} /> : null}

        {pick && !areaMode && (canGenerate || canAsk) ? (
          <FloatingMenu containerRef={containerRef} start={pick.start} end={pick.end} prefer="above" label="Selected text">
            {canGenerate ? (
              <HintButton
                brand
                icon="ri-sparkling-2-line"
                text="Make cards"
                hint="Make cards from this"
                shortcut={keys("G")}
                disabled={pick.text.length < MIN_PROMPT_CHARS}
                disabledTitle="Select a sentence or more"
                onClick={makeCards}
              />
            ) : null}
            {canAsk ? (
              <HintButton icon="ri-chat-quote-line" hint="Ask about this in the chat" shortcut={keys("A")} onClick={askAbout} />
            ) : null}
          </FloatingMenu>
        ) : null}

        {area ? (
          <FloatingMenu containerRef={containerRef} start={area.box} end={area.box} prefer="below" label="Selected area">
            {canGenerate && areaHasText ? (
              <HintButton
                brand
                icon="ri-sparkling-2-line"
                text="Make cards"
                hint="Make cards from the text in this area"
                shortcut={keys("G")}
                onClick={makeCards}
              />
            ) : null}
            {canAsk && area.text ? (
              <HintButton
                icon="ri-chat-quote-line"
                hint="Ask about this area in the chat"
                shortcut={keys("A")}
                onClick={askAbout}
              />
            ) : null}
            {onCreateOcclusionFromImage ? (
              <button
                type="button"
                className={`dsv-menu__btn${canGenerate && areaHasText ? "" : " dsv-menu__btn--primary"}`}
                disabled={working}
                title="Hide labels on this figure and learn them one by one"
                onClick={() => void occludeArea()}
              >
                <i className={working ? "ri-loader-4-line icon-spin" : "ri-shape-line"} aria-hidden />
                Image occlusion
              </button>
            ) : null}
            <button
              type="button"
              className="dsv-menu__btn dsv-menu__btn--icon"
              aria-label="Clear the area"
              title="Clear"
              onClick={() => setArea(null)}
            >
              <i className="ri-close-line" aria-hidden />
            </button>
          </FloatingMenu>
        ) : null}
      </div>

      {!ready ? (
        <div className="dsv-status" role="status">
          <i className="ri-loader-4-line icon-spin" aria-hidden />
          Opening the document…
        </div>
      ) : null}

      {hint ? (
        <div className="dsv-hint" role="status">
          {hint}
        </div>
      ) : null}

      {findOpen ? (
        <div className="dsv-find" role="search">
          <i className="ri-search-line" aria-hidden />
          <input
            ref={findInputRef}
            className="dsv-find__input"
            type="text"
            value={query}
            placeholder="Find in this document"
            aria-label="Find in this document"
            spellCheck={false}
            onChange={(event) => {
              setQuery(event.target.value);
              runFind(event.target.value, "new");
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              runFind(query, event.shiftKey ? "previous" : "next");
            }}
          />
          {query ? (
            <span className="dsv-find__count" data-none={matches.searched && matches.total === 0} aria-live="polite">
              {matches.total > 0 ? `${matches.current} of ${matches.total}` : matches.searched ? "No matches" : "…"}
            </span>
          ) : null}
          <button
            type="button"
            className="dsv-btn"
            aria-label="Previous match"
            title="Previous match"
            disabled={matches.total === 0}
            onClick={() => runFind(query, "previous")}
          >
            <i className="ri-arrow-up-s-line" aria-hidden />
          </button>
          <button
            type="button"
            className="dsv-btn"
            aria-label="Next match"
            title="Next match"
            disabled={matches.total === 0}
            onClick={() => runFind(query, "next")}
          >
            <i className="ri-arrow-down-s-line" aria-hidden />
          </button>
          <button type="button" className="dsv-btn" aria-label="Close find" title="Close" onClick={closeFind}>
            <i className="ri-close-line" aria-hidden />
          </button>
        </div>
      ) : null}

      {contentsOpen && contents.length > 0 ? (
        <div className="dsv-contents" role="dialog" aria-label="Contents">
          <div className="dsv-contents__title">Contents</div>
          {contents.map((item, index) => (
            <button
              key={`${index}-${item.title}`}
              type="button"
              className="dsv-contents__item"
              data-level={item.level}
              onClick={() => {
                void linkServiceRef.current?.goToDestination(item.dest as Parameters<LinkService["goToDestination"]>[0]);
                setContentsOpen(false);
              }}
            >
              <span>{item.title}</span>
              <span>{item.page ?? ""}</span>
            </button>
          ))}
        </div>
      ) : null}

      {ready ? (
        <div className="dsv-pill" role="toolbar" aria-label="Document controls">
          <button
            type="button"
            className="dsv-btn"
            aria-label="Previous page"
            title="Previous page"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
            <i className="ri-arrow-left-s-line" aria-hidden />
          </button>
          <input
            className="dsv-pill__page"
            type="text"
            inputMode="numeric"
            aria-label="Page"
            value={pageText}
            style={{ width: `${Math.max(2, String(pages).length) + 1.4}ch` }}
            onChange={(event) => setPageText(event.target.value)}
            onFocus={(event) => event.target.select()}
            onBlur={() => setPageText(String(page))}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              const next = parsePageInput(pageText, pages);
              if (next) goToPage(next);
              else setPageText(String(page));
            }}
          />
          <span className="dsv-pill__of">/ {pages}</span>
          <button
            type="button"
            className="dsv-btn"
            aria-label="Next page"
            title="Next page"
            disabled={page >= pages}
            onClick={() => goToPage(page + 1)}
          >
            <i className="ri-arrow-right-s-line" aria-hidden />
          </button>

          <span className="dsv-pill__sep" aria-hidden />
          <button
            type="button"
            className="dsv-btn"
            aria-label="Zoom out"
            title="Zoom out"
            disabled={scale <= MIN_ZOOM + 0.005}
            onClick={() => zoomBy(-1)}
          >
            <i className="ri-subtract-line" aria-hidden />
          </button>
          <button
            type="button"
            className="dsv-pill__zoom"
            aria-pressed={fit}
            aria-label={fit ? `Fitted to the pane, ${zoomLabel}` : `${zoomLabel}. Fit to the pane`}
            title={fit ? "Fitted to the pane" : "Fit to the pane"}
            onClick={fitWidth}
          >
            {zoomLabel}
          </button>
          <button
            type="button"
            className="dsv-btn"
            aria-label="Zoom in"
            title="Zoom in"
            disabled={scale >= MAX_ZOOM - 0.005}
            onClick={() => zoomBy(1)}
          >
            <i className="ri-add-line" aria-hidden />
          </button>

          <span className="dsv-pill__sep" aria-hidden />
          <button
            type="button"
            className="dsv-btn"
            aria-label="Find in this document"
            title="Find"
            aria-pressed={findOpen}
            onClick={() => (findOpen ? closeFind() : openFind())}
          >
            <i className="ri-search-line" aria-hidden />
          </button>
          {contents.length > 0 ? (
            <button
              type="button"
              className="dsv-btn"
              aria-label="Contents"
              title="Contents"
              aria-pressed={contentsOpen}
              onClick={() => setContentsOpen((open) => !open)}
            >
              <i className="ri-list-unordered" aria-hidden />
            </button>
          ) : null}
          {onGenerateFromSelection || onAskAboutSelection || onCreateOcclusionFromImage ? (
            <button
              type="button"
              className="dsv-btn"
              aria-label="Select an area"
              title="Select an area, such as a figure"
              aria-pressed={areaMode}
              onClick={() => {
                if (areaMode) leaveAreaMode();
                else {
                  clearSelection();
                  setContentsOpen(false);
                  setAreaMode(true);
                }
              }}
            >
              <i className="ri-crop-line" aria-hidden />
            </button>
          ) : null}
          {onDownload ? (
            <button
              type="button"
              className="dsv-btn dsv-pill__optional"
              aria-label="Download the original file"
              title="Download the original"
              onClick={onDownload}
            >
              <i className="ri-download-2-line" aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A menu that sits by a passage or an area inside the scrolling pages. It goes
 * above the first line or below the last, whichever is in view, and otherwise
 * rides at the top of what is showing, so it never scrolls out of reach.
 */
/** The small card beside a count of cards, so it isn't taken for a cloze number. */
function CardIcon() {
  return (
    <svg className="dh-card-icon" viewBox={CARD_ICON_VIEWBOX} aria-hidden focusable="false">
      <rect {...CARD_ICON_FRAME} />
      {CARD_ICON_LINES.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** A menu button whose shortcut shows in its hover label, as in the editor's toolbar. */
function HintButton({
  icon,
  text,
  hint,
  shortcut,
  brand = false,
  disabled = false,
  disabledTitle,
  onClick,
}: {
  icon: string;
  /** Words beside the icon; without them it is a small icon button. */
  text?: string;
  hint: string;
  shortcut: string;
  /** Teal like the editor's Make cards. */
  brand?: boolean;
  disabled?: boolean;
  /** Why it can't be used yet; a disabled button gets no hover label. */
  disabledTitle?: string;
  onClick: () => void;
}) {
  const label = useHoverHint<HTMLButtonElement>();
  return (
    <>
      <button
        ref={label.ref}
        type="button"
        className={`dsv-menu__btn${brand ? " dsv-menu__btn--brand" : ""}${text ? "" : " dsv-menu__btn--icon"}`}
        disabled={disabled}
        title={disabled ? disabledTitle : undefined}
        aria-label={`${hint} (${shortcut})`}
        aria-keyshortcuts={shortcut.replace("⌘", "Meta+").replace("⇧", "Shift+").replace("Ctrl+Shift+", "Control+Shift+")}
        onClick={onClick}
        {...(disabled ? {} : label.bind)}
      >
        <i className={icon} aria-hidden />
        {text}
      </button>
      <HoverHint at={disabled ? null : label.at} label={hint} shortcut={shortcut} />
    </>
  );
}

function FloatingMenu({
  containerRef,
  start,
  end,
  prefer,
  label,
  children,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  start: Box;
  end: Box;
  prefer: "above" | "below";
  label: string;
  children: React.ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const menu = menuRef.current;
    if (!container || !menu) return;
    const place = () => {
      const size = { width: menu.offsetWidth, height: menu.offsetHeight };
      const frame: Box = {
        left: container.scrollLeft,
        top: container.scrollTop,
        width: container.clientWidth,
        height: container.clientHeight,
      };
      const gap = 8;
      const above = placeMenu(start, size, frame, gap);
      const belowTop = end.top + end.height + gap;
      const belowFits = belowTop + size.height <= frame.top + frame.height - 56 && belowTop >= frame.top;
      const aboveFits = above.above && above.top + size.height <= frame.top + frame.height;
      let top: number;
      if (prefer === "above") top = aboveFits ? above.top : belowFits ? belowTop : frame.top + gap;
      else top = belowFits ? belowTop : aboveFits ? above.top : frame.top + gap;
      const anchor = prefer === "below" || !aboveFits ? end : start;
      menu.style.left = `${placeMenu(anchor, size, frame, gap).left}px`;
      menu.style.top = `${top}px`;
    };
    place();
    let frameId = 0;
    const onScroll = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(place);
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frameId);
      container.removeEventListener("scroll", onScroll);
    };
  }, [containerRef, start, end, prefer, children]);

  return (
    <div
      ref={menuRef}
      className="dsv-menu"
      role="toolbar"
      aria-label={label}
      // Pressing a button must not drop the selection the menu is about.
      onMouseDown={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
}
