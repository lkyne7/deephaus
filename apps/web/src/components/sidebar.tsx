"use client";

import Link from "next/link";
import { AnimatePresence, m, useReducedMotion, type Transition } from "motion/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatShortcut, isTypingTarget, useModKeyLabel } from "@/lib/keyboard-shortcuts";
import { BrandLockup } from "@/components/brand-mark";
import { InboxBell } from "@/components/inbox/inbox-bell";
import { SidebarPanelIcon } from "@/components/ui/sidebar-panel-icon";
import { useCardSearch } from "@/lib/card-search/context";
import { prefetchRouteData } from "@/lib/client-cache/prefetch";
import { SidebarAccountMenu } from "@/components/sidebar-account-menu";
import { useCreateRecents } from "@/lib/client-cache/hooks/use-create-recents";
import { useDeckList } from "@/lib/client-cache/hooks/use-deck-list";
import { useBackgroundTasks, type BackgroundTask } from "@/lib/background-tasks/context";
import { setSidebarRecentsVisible } from "@/lib/sidebar-recents-visibility";
import { motionTokens, motionTransition } from "@/lib/motion";

type NavItem = {
  id: string;
  label: string;
  href: string;
  icon: string;
  iconActive: string;
};

const NAV_ITEMS: NavItem[] = [
  {
    id: "home",
    label: "Home",
    href: "/dashboard",
    icon: "ri-home-5-line",
    iconActive: "ri-home-5-fill",
  },
  {
    id: "create",
    label: "Create",
    href: "/create",
    icon: "ri-add-circle-line",
    iconActive: "ri-add-circle-fill",
  },
  {
    id: "decks",
    label: "Decks",
    href: "/decks",
    icon: "ri-folder-3-line",
    iconActive: "ri-folder-3-fill",
  },
  { id: "cards", label: "Cards", href: "/cards", icon: "ri-stack-line", iconActive: "ri-stack-fill" },
  {
    id: "exams",
    label: "Exams",
    href: "/exams",
    icon: "ri-calendar-event-line",
    iconActive: "ri-calendar-event-fill",
  },
  {
    id: "community",
    label: "Community",
    href: "/community",
    icon: "ri-group-line",
    iconActive: "ri-group-fill",
  },
  {
    id: "insights",
    label: "Insights",
    href: "/insights",
    icon: "ri-bar-chart-2-line",
    iconActive: "ri-bar-chart-2-fill",
  },
];

const RECENT_DECK_COUNT = 6;

const STORAGE_KEY = "deephaus.sidebar.collapsed";
const COLLAPSE_EVENT = "deephaus.sidebar.collapsed.change";
const WIDTH_EXPANDED = 272;
const WIDTH_COLLAPSED = 55;
/** Below this width an open sidebar overlays the page instead of squeezing it. */
const NARROW_QUERY = "(max-width: 767px)";

function subscribeNarrow(onStoreChange: () => void) {
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener("change", onStoreChange);
  return () => query.removeEventListener("change", onStoreChange);
}

function getNarrowSnapshot() {
  return window.matchMedia(NARROW_QUERY).matches;
}

function getNarrowServerSnapshot() {
  return false;
}

function subscribeSidebarCollapsed(onStoreChange: () => void) {
  const handler = (event: Event) => {
    if (event.type === COLLAPSE_EVENT) {
      onStoreChange();
      return;
    }
    const storageEvent = event as StorageEvent;
    if (storageEvent.key === STORAGE_KEY || storageEvent.key === null) onStoreChange();
  };
  window.addEventListener(COLLAPSE_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(COLLAPSE_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}

function getSidebarCollapsedSnapshot() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function getSidebarCollapsedServerSnapshot() {
  return false;
}

export type SidebarUser = {
  name: string;
  email: string;
  initials: string;
  avatarUrl?: string | null;
  /** Shows the Admin link in the account menu. The admin routes check again. */
  isAdmin?: boolean;
};

function sidebarTransition(reducedMotion: boolean) {
  return motionTransition(motionTokens.duration.base, motionTokens.ease, reducedMotion);
}

export function SidebarHoverLabel({
  collapsed,
  label,
  shortcut,
  showWhenExpanded = false,
}: {
  collapsed: boolean;
  label: string;
  shortcut?: string;
  showWhenExpanded?: boolean;
}) {
  if (!collapsed && !showWhenExpanded) return null;
  return (
    <span
      className={`notion-sidebar-hover-label${showWhenExpanded ? " notion-sidebar-hover-label--always" : ""}`}
      role="tooltip"
      aria-hidden
    >
      <span className="notion-sidebar-hover-label-text">{label}</span>
      {shortcut ? <span className="notion-sidebar-hover-shortcut">{shortcut}</span> : null}
    </span>
  );
}

function SidebarNavLink({
  collapsed,
  href,
  label,
  active,
  tourId,
  children,
}: {
  collapsed: boolean;
  href: string;
  label: string;
  active?: boolean;
  tourId?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      data-tour={tourId}
      prefetch
      onMouseEnter={() => prefetchRouteData(href)}
      onFocus={() => prefetchRouteData(href)}
      aria-label={label}
      className={`notion-sidebar-item${active ? " notion-sidebar-item--active" : ""}`}
    >
      <SidebarHoverLabel collapsed={collapsed} label={label} />
      {children}
    </Link>
  );
}

function SidebarNavButton({
  collapsed,
  label,
  shortcut,
  onClick,
  children,
}: {
  collapsed: boolean;
  label: string;
  shortcut?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        onClick();
        e.currentTarget.blur();
      }}
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      className="notion-sidebar-item"
    >
      <SidebarHoverLabel collapsed={collapsed} label={label} shortcut={shortcut} />
      {children}
    </button>
  );
}

type RecentState = "running" | "ready" | "failed" | null;

/**
 * What a deck's Create work is doing, for its Recents row: a generation still
 * running, finished cards not opened yet, or a run that failed.
 */
function recentStates(tasks: BackgroundTask[], openDeckId: string | null) {
  const states = new Map<string, { state: RecentState; title: string; cards: number; progress: number }>();
  for (const task of tasks) {
    if ((task.kind !== "generation" && task.kind !== "source") || !task.projectId) continue;
    const prev = states.get(task.projectId);
    // Running beats failed beats finished, so a deck shows its most urgent state.
    const rank = (s: RecentState) => (s === "running" ? 3 : s === "failed" ? 2 : s === "ready" ? 1 : 0);
    let state: RecentState = task.status === "running" ? "running" : task.status === "failed" ? "failed" : "ready";
    // The deck open in Create shows its own results; its row needs no dot.
    if (state === "ready" && task.projectId === openDeckId) state = null;
    if (prev && rank(prev.state) >= rank(state)) continue;
    states.set(task.projectId, {
      state,
      title: task.title,
      cards: task.cardsAdded ?? 0,
      progress: Math.round(Math.min(100, Math.max(0, task.progress))),
    });
  }
  return states;
}

/**
 * Decks recently worked on in Create, like Claude's recent chats. A deck still
 * generating spins on its row and finished cards leave a dot, so a run started
 * on Create can be followed, and reopened, from anywhere.
 */
function SidebarRecents({ transition }: { transition: Transition }) {
  const { data } = useCreateRecents();
  const { data: deckList } = useDeckList();
  const { tasks, inlineProjectId } = useBackgroundTasks();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const openDeckId = pathname === "/create" ? searchParams.get("deck") : null;
  const states = useMemo(() => recentStates(tasks, inlineProjectId), [tasks, inlineProjectId]);

  // A deck whose first generation just started may not have a saved
  // conversation yet: it still belongs at the top while it runs.
  const decks = useMemo(() => {
    const listed = data?.decks ?? [];
    const known = new Set(listed.map((deck) => deck.id));
    const names = new Map((deckList?.decks ?? []).map((deck) => [deck.id, deck.name]));
    const extra = [...states.entries()]
      .filter(([id, info]) => !known.has(id) && info.state)
      .map(([id, info]) => ({ id, name: names.get(id) ?? info.title }));
    return [...extra, ...listed.map((deck) => ({ id: deck.id, name: names.get(deck.id) ?? deck.name }))].slice(
      0,
      RECENT_DECK_COUNT,
    );
  }, [data, deckList, states]);

  return (
    <m.div
      className="notion-sidebar-recents"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={transition}
    >
      <div className="notion-sidebar-section-label">Recents</div>
      {/* Nothing until the decks are known: "no decks yet" is wrong while they load. */}
      {!data ? null : decks.length === 0 ? (
        <p className="notion-sidebar-recents-empty">Decks you make in Create show up here.</p>
      ) : (
        decks.map((deck) => {
          const info = states.get(deck.id);
          const state = info?.state ?? null;
          const label =
            state === "running"
              ? `${deck.name}, generating${info!.cards ? `, ${info!.cards} cards so far` : ""}`
              : state === "ready"
                ? `${deck.name}, ${info!.cards ? `${info!.cards} new cards` : "finished"}`
                : state === "failed"
                  ? `${deck.name}, generation failed`
                  : deck.name;
          return (
            <Link
              key={deck.id}
              href={`/create?deck=${deck.id}`}
              onMouseEnter={() => prefetchRouteData("/create")}
              aria-label={label}
              title={label}
              className={`notion-sidebar-recent${openDeckId === deck.id ? " is-active" : ""}${
                state ? ` is-${state}` : ""
              }`}
            >
              <span className={`notion-sidebar-recent-name${state === "running" ? " dh-shimmer-text" : ""}`}>
                {deck.name}
              </span>
              {state === "running" ? (
                <span className="notion-sidebar-recent-status" aria-hidden>
                  {info!.cards > 0 ? <span className="notion-sidebar-recent-count">{info!.cards}</span> : null}
                  <span className="dh-spinner notion-sidebar-recent-spinner" />
                </span>
              ) : state === "ready" ? (
                <span className="notion-sidebar-recent-dot" aria-hidden />
              ) : state === "failed" ? (
                <i className="ri-error-warning-line notion-sidebar-recent-failed" aria-hidden />
              ) : null}
            </Link>
          );
        })
      )}
    </m.div>
  );
}

export function Sidebar({ user }: { user: SidebarUser }) {
  const pathname = usePathname();
  const { openSearch } = useCardSearch();
  const reducedMotion = useReducedMotion();
  const transition = sidebarTransition(reducedMotion ?? false);
  const fadeTransition = motionTransition(motionTokens.duration.fast, motionTokens.ease, reducedMotion ?? false);
  const modKey = useModKeyLabel();
  const sidebarShortcut = formatShortcut(modKey, ".");
  const searchShortcut = formatShortcut(modKey, "K");

  const storedCollapsed = useSyncExternalStore(
    subscribeSidebarCollapsed,
    getSidebarCollapsedSnapshot,
    getSidebarCollapsedServerSnapshot,
  );
  const narrow = useSyncExternalStore(subscribeNarrow, getNarrowSnapshot, getNarrowServerSnapshot);
  // On narrow screens the sidebar starts as the icon rail and opens as an
  // overlay for this visit only; the saved desktop preference is untouched.
  const [overlayOpen, setOverlayOpen] = useState(false);
  const overlay = narrow && overlayOpen;
  // Study sessions start folded to the icon rail. The toggle still opens the
  // sidebar there, for this visit only, without changing the saved preference.
  const inStudySession = /^\/(?:decks|exams)\/[^/]+\/study$/.test(pathname) || pathname === "/review";
  const [studyOpen, setStudyOpen] = useState(false);
  const collapsed = narrow ? !overlayOpen : inStudySession ? !studyOpen : storedCollapsed;

  // Recents on screen take over generation progress from the floating banner.
  useEffect(() => {
    setSidebarRecentsVisible(!collapsed && !narrow);
    return () => setSidebarRecentsVisible(false);
  }, [collapsed, narrow]);

  // Following a link from the overlay closes it; a new page folds a study session again.
  useEffect(() => {
    setOverlayOpen(false);
    setStudyOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!overlay) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setOverlayOpen(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [overlay]);

  const setCollapsed = useCallback((next: boolean) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {
      // ignore
    }
    window.dispatchEvent(new Event(COLLAPSE_EVENT));
  }, []);

  const toggleCollapsed = useCallback(() => {
    if (getNarrowSnapshot()) {
      setOverlayOpen((open) => !open);
      return;
    }
    if (inStudySession) {
      setStudyOpen((open) => !open);
      return;
    }
    setCollapsed(!getSidebarCollapsedSnapshot());
  }, [inStudySession, setCollapsed]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey) || e.key !== ".") return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      toggleCollapsed();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleCollapsed]);

  function isActive(href: string) {
    if (href === "/dashboard") return pathname === "/dashboard" || pathname === "/";
    if (href === "/decks") {
      if (pathname === "/decks") return true;
      // Deck detail / study session — not create or cards.
      return /^\/decks\/[^/]+(?:\/study)?$/.test(pathname);
    }
    if (href === "/cards") return pathname === "/cards" || pathname.startsWith("/cards/");
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  return (
    <>
      {/* Holds the rail's place in the layout while the open sidebar floats over the page. */}
      {overlay ? <div style={s.railPlaceholder} aria-hidden /> : null}
      {overlay ? (
        <button
          type="button"
          className="notion-sidebar-scrim"
          aria-label="Close sidebar"
          tabIndex={-1}
          onClick={() => setOverlayOpen(false)}
        />
      ) : null}
      <m.aside
        className={`notion-sidebar${collapsed ? " notion-sidebar--collapsed" : ""}${
          overlay ? " notion-sidebar--overlay" : ""
        }`}
        style={overlay ? { ...s.root, ...s.overlay } : s.root}
        initial={false}
        animate={{ width: collapsed ? WIDTH_COLLAPSED : WIDTH_EXPANDED }}
        transition={transition}
      >
        <div
          className={`notion-sidebar-header${collapsed ? " notion-sidebar-header--collapsed" : ""}`}
        >
          <Link href="/dashboard" className="notion-sidebar-workspace dk-mark-hover" title="Dekki">
            <BrandLockup markSize={24} />
          </Link>
          <InboxBell />
          <button
            type="button"
            className="notion-sidebar-icon-btn notion-sidebar-collapse-btn"
            onClick={toggleCollapsed}
            aria-label={`${collapsed ? "Open sidebar" : "Close sidebar"} (${sidebarShortcut})`}
            aria-expanded={!collapsed}
            aria-keyshortcuts="Meta+Period Control+Period"
          >
            <SidebarHoverLabel
              collapsed={collapsed}
              showWhenExpanded
              label={collapsed ? "Open sidebar" : "Close sidebar"}
              shortcut={sidebarShortcut}
            />
            <SidebarPanelIcon />
          </button>
        </div>

        <nav className="notion-sidebar-nav" aria-label="Main">
          <SidebarNavButton
            collapsed={collapsed}
            label="Search"
            shortcut={searchShortcut}
            onClick={openSearch}
          >
            <i className="ri-search-line" aria-hidden />
            <span className="notion-sidebar-item-label">Search</span>
            <kbd className="notion-sidebar-kbd">{searchShortcut}</kbd>
          </SidebarNavButton>
          {NAV_ITEMS.map((item) => {
            const active = isActive(item.href);
            return (
              <SidebarNavLink
                key={item.id}
                collapsed={collapsed}
                href={item.href}
                label={item.label}
                active={active}
                tourId={`nav-${item.id}`}
              >
                <i className={active ? item.iconActive : item.icon} aria-hidden />
                <span className="notion-sidebar-item-label">{item.label}</span>
              </SidebarNavLink>
            );
          })}
        </nav>

        <div className="notion-sidebar-spacer">
          <AnimatePresence initial={false}>
            {collapsed ? null : <SidebarRecents transition={fadeTransition} />}
          </AnimatePresence>
        </div>

        <div className="notion-sidebar-footer">
          <SidebarAccountMenu
            user={user}
            collapsed={collapsed}
            searchShortcut={searchShortcut}
            sidebarShortcut={sidebarShortcut}
          />
        </div>
      </m.aside>
    </>
  );
}

const s: Record<string, React.CSSProperties> = {
  root: {
    height: "100vh",
    maxHeight: "100vh",
    alignSelf: "flex-start",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    position: "sticky",
    top: 0,
    overflow: "visible",
  },
  overlay: {
    position: "fixed",
    left: 0,
    maxWidth: "calc(100vw - 48px)",
    boxShadow: "var(--shadow-lg, 0 12px 32px rgba(0, 0, 0, 0.18))",
  },
  railPlaceholder: {
    width: WIDTH_COLLAPSED,
    flexShrink: 0,
  },
};
