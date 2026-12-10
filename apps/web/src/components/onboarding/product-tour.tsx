"use client";

import { analytics } from "@/lib/analytics/client";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ONBOARDING_EVENTS } from "@deephaus/shared";
import { finishProductTourAction } from "@/lib/onboarding/actions";
import {
  PRODUCT_TOUR_HOME_PATH,
  placePopover,
  productTourSteps,
  productTourStorageKey,
  type ProductTourOutcome,
  type ProductTourStep,
  type Rect,
} from "@/lib/onboarding/product-tour";
import { formatShortcut, useModKeyLabel } from "@/lib/keyboard-shortcuts";
import { createClient } from "@/lib/supabase/client";
import "./product-tour.css";

/** How long to wait for Home and the sidebar to be on screen before starting. */
const TARGET_WAIT_MS = 3000;
/** Home's day card is left out sooner: a new account with no cards has none. */
const OPTIONAL_WAIT_MS = 1200;
const OPTIONAL_TARGETS = new Set(["home-today"]);
const AUTO_START_DELAY_MS = 600;
const SPOTLIGHT_PADDING = 6;

type Source = "auto" | "replay";

function findTarget(target: string | undefined): HTMLElement | null {
  if (!target) return null;
  const nodes = document.querySelectorAll<HTMLElement>(`[data-tour="${target}"]`);
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return node;
  }
  return null;
}

function readDone(userId: string): boolean {
  try {
    return window.localStorage.getItem(productTourStorageKey(userId)) !== null;
  } catch {
    return false;
  }
}

function writeDone(userId: string, outcome: ProductTourOutcome) {
  try {
    window.localStorage.setItem(productTourStorageKey(userId), outcome);
  } catch {
    // Private mode: the account flag still covers it.
  }
}

function sameRect(a: Rect | null, b: Rect | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

/**
 * The guided tour of the app. It starts on its own the first time someone
 * reaches Home after setup (`autoStart`), and again whenever the address asks
 * for it with ?tour=1 (the account menu's "Take the tour").
 */
export function ProductTour({ autoStart, userId }: { autoStart: boolean; userId: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const modKey = useModKeyLabel();
  const searchShortcut = formatShortcut(modKey, "K");

  const [steps, setSteps] = useState<ProductTourStep[] | null>(null);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const sourceRef = useRef<Source>("auto");
  const startingRef = useRef(false);
  const savedRef = useRef(!autoStart);
  const open = steps !== null;

  const start = useCallback(
    (source: Source) => {
      if (startingRef.current || open) return;
      startingRef.current = true;
      sourceRef.current = source;
      // Every step there is, to wait for; which ones are shown is settled below.
      const all = productTourSteps(searchShortcut, { hasCards: true });
      const startedAt = Date.now();
      // Home loads its numbers after the shell, so wait (briefly) for every
      // target, then leave out the steps whose element is not on this page.
      const tick = () => {
        const missing = all.filter((step) => step.target && !findTarget(step.target));
        const elapsed = Date.now() - startedAt;
        const onlyOptionalMissing = missing.every((step) => OPTIONAL_TARGETS.has(step.target ?? ""));
        const keepWaiting =
          missing.length > 0 && elapsed < TARGET_WAIT_MS && !(onlyOptionalMissing && elapsed >= OPTIONAL_WAIT_MS);
        if (keepWaiting) {
          window.setTimeout(tick, 150);
          return;
        }
        startingRef.current = false;
        const hasCards = findTarget("home-today") !== null;
        const available = productTourSteps(searchShortcut, { hasCards }).filter(
          (step) => !step.target || findTarget(step.target),
        );
        setIndex(0);
        setSteps(available);
        analytics.capture(ONBOARDING_EVENTS.tourStarted, { source, steps: available.length, platform: "web" });
      };
      tick();
    },
    [open, searchShortcut],
  );

  // First visit to Home after setup.
  useEffect(() => {
    if (!autoStart || savedRef.current || pathname !== PRODUCT_TOUR_HOME_PATH) return;
    if (readDone(userId)) return;
    const timer = window.setTimeout(() => start("auto"), AUTO_START_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [autoStart, pathname, start, userId]);

  // "Take the tour": /dashboard?tour=1. Each request starts the tour once: this
  // effect runs again when the tour closes, and must not reopen it.
  const replayRequested = searchParams.get("tour") === "1";
  const replayHandledRef = useRef(false);
  useEffect(() => {
    if (!replayRequested) {
      replayHandledRef.current = false;
      return;
    }
    if (replayHandledRef.current) return;
    replayHandledRef.current = true;
    // Drop the query so a reload does not repeat the tour. The state must be
    // null: Next ignores calls that carry its own history state, and would go
    // on reporting ?tour=1, so the menu item could not ask for the tour again.
    const url = new URL(window.location.href);
    url.searchParams.delete("tour");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    start("replay");
  }, [replayRequested, start]);

  const finish = useCallback(
    (outcome: ProductTourOutcome) => {
      const atStep = steps?.[index]?.id ?? null;
      setSteps(null);
      setRect(null);
      // The tour of an empty account ends on the box to type in, so leave the cursor there.
      if (atStep === "first-cards" && outcome === "completed") {
        findTarget("home-composer")?.querySelector("textarea")?.focus();
      }
      writeDone(userId, outcome);
      analytics.capture(outcome === "completed" ? ONBOARDING_EVENTS.tourCompleted : ONBOARDING_EVENTS.tourSkipped, {
        source: sourceRef.current,
        step: atStep,
        step_index: index,
        platform: "web",
      });
      if (savedRef.current) return;
      savedRef.current = true;
      void finishProductTourAction(outcome).then((result) => {
        if (result.error) {
          console.error("[product-tour] not saved:", result.error);
          return;
        }
        // Keep this browser's session in step with the saved flag.
        void createClient().auth.refreshSession().catch(() => undefined);
      });
    },
    [index, steps, userId],
  );

  const step = steps?.[index] ?? null;
  const target = step?.target;

  // Follow the highlighted element: the sidebar animates its width and Home
  // can scroll or reflow while its numbers load.
  useEffect(() => {
    if (!open) return;
    const element = findTarget(target);
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
    let frame = 0;
    const measure = () => {
      const node = findTarget(target);
      const box = node?.getBoundingClientRect();
      const next = box ? { top: box.top, left: box.left, width: box.width, height: box.height } : null;
      setRect((current) => (sameRect(current, next) ? current : next));
      frame = window.requestAnimationFrame(measure);
    };
    measure();
    return () => window.cancelAnimationFrame(frame);
  }, [open, target]);

  if (!open || !step || !steps) return null;
  return createPortal(
    <TourLayer
      step={step}
      index={index}
      count={steps.length}
      rect={target ? rect : null}
      onBack={() => setIndex((value) => Math.max(0, value - 1))}
      onNext={() => (index >= steps.length - 1 ? finish("completed") : setIndex((value) => value + 1))}
      onSkip={() => finish("skipped")}
    />,
    document.body,
  );
}

function TourLayer({
  step,
  index,
  count,
  rect,
  onBack,
  onNext,
  onSkip,
}: {
  step: ProductTourStep;
  index: number;
  count: number;
  rect: Rect | null;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
}) {
  const titleId = useId();
  const bodyId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({ width: 320, height: 160 });
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const isFirst = index === 0;
  const isLast = index === count - 1;

  // The box's size changes with each step's text; placement needs it.
  useLayoutEffect(() => {
    const node = popoverRef.current;
    if (!node) return;
    const measure = () => {
      const box = node.getBoundingClientRect();
      setSize((current) =>
        current.width === box.width && current.height === box.height ? current : { width: box.width, height: box.height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    primaryRef.current?.focus({ preventScroll: true });
  }, [step.id]);

  // While the tour is open the page underneath gets no keys: Home's Enter
  // would start a review and the sidebar's shortcuts would move things.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        onSkip();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onNext();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        onBack();
      } else if (event.key === "Tab") {
        const node = popoverRef.current;
        if (!node) return;
        const focusable = Array.from(node.querySelectorAll<HTMLElement>("button:not(:disabled)"));
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!node.contains(active)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onBack, onNext, onSkip]);

  const spotlight = useMemo(
    () =>
      rect
        ? {
            top: rect.top - SPOTLIGHT_PADDING,
            left: rect.left - SPOTLIGHT_PADDING,
            width: rect.width + SPOTLIGHT_PADDING * 2,
            height: rect.height + SPOTLIGHT_PADDING * 2,
          }
        : null,
    [rect],
  );
  const position = placePopover(spotlight, size, viewport);

  return (
    <div className="dh-tour" data-testid="product-tour">
      {/* Takes clicks meant for the page: the tour moves only with its own buttons. */}
      <div className={`dh-tour-blocker${spotlight ? "" : " dh-tour-blocker--dim"}`} aria-hidden />
      {spotlight ? <div className="dh-tour-spotlight" style={spotlight} aria-hidden /> : null}
      <div
        ref={popoverRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className={`dh-tour-popover dh-tour-popover--${position.side}`}
        style={{ top: position.top, left: position.left }}
      >
        <div key={step.id} className="dh-tour-popover__content">
          {isFirst ? null : (
            <div className="dh-tour-popover__count" aria-live="polite">
              {index} of {count - 1}
            </div>
          )}
          <h2 id={titleId} className="dh-tour-popover__title">
            {step.title}
          </h2>
          <p id={bodyId} className="dh-tour-popover__body">
            {step.body}
          </p>
        </div>
        <div className="dh-tour-popover__actions">
          <button type="button" className="dh-tour-popover__skip" onClick={onSkip}>
            {isFirst ? "Not now" : "Skip tour"}
          </button>
          <span className="dh-tour-popover__spacer" />
          {isFirst ? null : (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>
              Back
            </button>
          )}
          <button ref={primaryRef} type="button" className="btn btn-primary btn-sm" onClick={onNext}>
            {isFirst ? "Show me around" : isLast ? "Done" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
