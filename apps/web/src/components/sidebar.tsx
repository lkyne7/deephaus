"use client";

import { foldedRecentState, type RecentRow } from "@deephaus/shared";
import Link from "next/link";
import { m, useReducedMotion } from "motion/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { formatShortcut, isTypingTarget, useModKeyLabel } from "@/lib/keyboard-shortcuts";
import { BrandLockup } from "@/components/brand-mark";
import { InboxBell } from "@/components/inbox/inbox-bell";
import { SidebarPanelIcon } from "@/components/ui/sidebar-panel-icon";
import { useCardSearch } from "@/lib/card-search/context";
import { prefetchRouteData } from "@/lib/client-cache/prefetch";
import { SidebarAccountMenu } from "@/components/sidebar-account-menu";
import { useCreateRecents } from "@/lib/client-cache/hooks/use-create-recents";
import { pinDeck } from "@/lib/create-agent/deck-activity";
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

/** An on/off choice kept in this browser and shared between its tabs. */
function storedFlag(key: string) {
  const changeEvent = `${key}.change`;
  return {
    subscribe(onStoreChange: () => void) {
      const onStorage = (event: StorageEvent) => {
        if (event.key === key || event.key === null) onStoreChange();
      };
      window.addEventListener(changeEvent, onStoreChange);
      window.addEventListener("storage", onStorage);
      return () => {
        window.removeEventListener(changeEvent, onStoreChange);
        window.removeEventListener("storage", onStorage);
      };
    },
    get() {
      try {
        return window.localStorage.getItem(key) === "true";
      } catch {
        return false;
      }
    },
    set(next: boolean) {
      try {
        window.localStorage.setItem(key, String(next));
      } catch {
        // ignore
      }
      window.dispatchEvent(new Event(changeEvent));
    },
  };
}

const sidebarCollapsed = storedFlag("deephaus.sidebar.collapsed");
const recentsCollapsed = storedFlag("deephaus.sidebar.recents.collapsed");
const pinnedCollapsed = storedFlag("deephaus.sidebar.pinned.collapsed");

function getCollapsedServerSnapshot() {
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

/** What a Recents row's dot says, for its label. */
function recentLabel({ name, state, cards }: RecentRow) {
  if (state === "running") return `${name}, working${cards ? `, ${cards} cards so far` : ""}`;
  if (state === "ready") return `${name}, ${cards ? `${cards} new cards` : "finished"}`;
  if (state === "failed") return `${name}, didn't finish`;
  return name;
}

/** One deck in the sidebar: opens it in Create, with a pin button on hover or keyboard focus. */
function SidebarRecentRow({ deck, active }: { deck: RecentRow; active: boolean }) {
  const [failed, setFailed] = useState(false);
  const label = recentLabel(deck);
  const pinLabel = failed ? "Couldn't save. Try again" : deck.pinned ? "Unpin" : "Pin";
  return (
    <div
      className={`notion-sidebar-recent${active ? " is-active" : ""}${deck.state === "ready" ? " is-ready" : ""}`}
    >
      <Link
        href={`/create?deck=${deck.id}`}
        className="notion-sidebar-recent-link"
        onMouseEnter={() => prefetchRouteData("/create")}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        title={label}
      >
        <span className="notion-sidebar-recent-name">{deck.name}</span>
        {deck.state === "running" && deck.cards > 0 ? (
          <span className="notion-sidebar-recent-count" aria-hidden>
            {deck.cards}
          </span>
        ) : null}
      </Link>
      <button
        type="button"
        className="notion-sidebar-recent-pin"
        aria-label={`${pinLabel}: ${deck.name}`}
        title={pinLabel}
        onClick={() => {
          setFailed(false);
          pinDeck(deck.id, !deck.pinned).catch(() => setFailed(true));
        }}
      >
        <i className={deck.pinned ? "ri-unpin-line" : "ri-pushpin-line"} aria-hidden />
      </button>
      {deck.state ? <span className={`notion-sidebar-recent-dot is-${deck.state}`} aria-hidden /> : null}
    </div>
  );
}

/** A section heading that folds its list; folded, it carries one dot for the whole list. */
function SidebarSectionToggle({
  label,
  closed,
  rows,
  onToggle,
}: {
  label: string;
  closed: boolean;
  rows: RecentRow[];
  onToggle: () => void;
}) {
  const foldedState = closed ? foldedRecentState(rows) : null;
  return (
    <button type="button" className="notion-sidebar-recents-toggle" aria-expanded={!closed} onClick={onToggle}>
      {label}
      <i className="ri-arrow-down-s-line" aria-hidden />
      {foldedState ? <span className={`notion-sidebar-recent-dot is-${foldedState}`} aria-hidden /> : null}
    </button>
  );
}

/**
 * Pinned decks, then every deck worked on in Create, like Claude's chats: the
 * one last asked for something or edited is on top, and opening a deck moves
 * nothing. A dot at the end of a row says its work is going on (pulsing),
 * finished and not looked at yet (solid) or failed (red). Both headings fold
 * their lists; + starts a new deck. It stays mounted while the sidebar is an
 * icon rail and fades with the menu's labels, so opening and closing the
 * sidebar moves it with everything else.
 */
function SidebarRecents({
  closed,
  pinnedClosed,
  hidden,
}: {
  closed: boolean;
  pinnedClosed: boolean;
  hidden: boolean;
}) {
  const decks = useCreateRecents();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const openDeckId = pathname === "/create" ? searchParams.get("deck") : null;
  const pinned = decks?.filter((deck) => deck.pinned) ?? [];
  const recent = decks?.filter((deck) => !deck.pinned) ?? [];
  const row = (deck: RecentRow) => <SidebarRecentRow key={deck.id} deck={deck} active={openDeckId === deck.id} />;

  return (
    <div className="notion-sidebar-recents" inert={hidden} aria-hidden={hidden || undefined}>
      {pinned.length > 0 ? (
        <div role="group" aria-label="Pinned" className="notion-sidebar-pinned">
          <div className="notion-sidebar-recents-head">
            <SidebarSectionToggle
              label="Pinned"
              closed={pinnedClosed}
              rows={pinned}
              onToggle={() => pinnedCollapsed.set(!pinnedClosed)}
            />
          </div>
          {pinnedClosed ? null : pinned.map(row)}
        </div>
      ) : null}
      <div className="notion-sidebar-recents-head">
        <SidebarSectionToggle
          label="Recents"
          closed={closed}
          rows={recent}
          onToggle={() => recentsCollapsed.set(!closed)}
        />
        <Link
          href="/create?new=1"
          className="notion-sidebar-recents-add"
          onMouseEnter={() => prefetchRouteData("/create")}
          aria-label="New deck"
          title="New deck"
        >
          <i className="ri-add-line" aria-hidden />
        </Link>
      </div>
      {/* Nothing until the decks are known: "no decks yet" is wrong while they load. */}
      {closed || !decks ? null : decks.length === 0 ? (
        <p className="notion-sidebar-recents-empty">Decks you make in Create show up here.</p>
      ) : (
        recent.map(row)
      )}
    </div>
  );
}

export function Sidebar({ user }: { user: SidebarUser }) {
  const pathname = usePathname();
  const { openSearch } = useCardSearch();
  const reducedMotion = useReducedMotion();
  const transition = sidebarTransition(reducedMotion ?? false);
  const modKey = useModKeyLabel();
  const sidebarShortcut = formatShortcut(modKey, ".");
  const searchShortcut = formatShortcut(modKey, "K");

  const storedCollapsed = useSyncExternalStore(
    sidebarCollapsed.subscribe,
    sidebarCollapsed.get,
    getCollapsedServerSnapshot,
  );
  const recentsClosed = useSyncExternalStore(
    recentsCollapsed.subscribe,
    recentsCollapsed.get,
    getCollapsedServerSnapshot,
  );
  const pinnedClosed = useSyncExternalStore(
    pinnedCollapsed.subscribe,
    pinnedCollapsed.get,
    getCollapsedServerSnapshot,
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

  // Recents on screen take over generation progress from the floating banner,
  // which takes it back while the list is folded away.
  useEffect(() => {
    setSidebarRecentsVisible(!collapsed && !narrow && !recentsClosed);
    return () => setSidebarRecentsVisible(false);
  }, [collapsed, narrow, recentsClosed]);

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

  const toggleCollapsed = useCallback(() => {
    if (getNarrowSnapshot()) {
      setOverlayOpen((open) => !open);
      return;
    }
    if (inStudySession) {
      setStudyOpen((open) => !open);
      return;
    }
    sidebarCollapsed.set(!sidebarCollapsed.get());
  }, [inStudySession]);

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
          <SidebarRecents closed={recentsClosed} pinnedClosed={pinnedClosed} hidden={collapsed} />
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
