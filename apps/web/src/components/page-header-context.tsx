"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { PageHeader, type Breadcrumb } from "@/components/page-header";
import type { TopbarMenuItem } from "@/components/topbar-more-menu";

type BackLink = { href: string; label: string };

export type PageHeaderOverride = {
  title?: string;
  back?: BackLink;
  action?: ReactNode;
  breadcrumbs?: Breadcrumb[];
  menuItems?: TopbarMenuItem[];
};

type PageHeaderContextValue = {
  override: PageHeaderOverride | null;
  setOverride: (value: PageHeaderOverride | null) => void;
};

const PageHeaderContext = createContext<PageHeaderContextValue | null>(null);

function usePageHeaderContext() {
  const ctx = useContext(PageHeaderContext);
  if (!ctx) throw new Error("PageHeaderProvider required");
  return ctx;
}

const ROOT_CRUMB: Breadcrumb = { label: "Dekki", href: "/dashboard" };

function resolveRouteBreadcrumbs(pathname: string): Breadcrumb[] | null {
  if (pathname === "/dashboard" || pathname === "/") {
    return [{ label: "Dashboard" }];
  }
  if (pathname === "/decks") {
    return [{ label: "Decks" }];
  }
  if (pathname === "/cards") {
    return [{ label: "Cards" }];
  }
  if (pathname === "/create") {
    return [{ label: "Create", href: "/create" }];
  }
  if (pathname === "/create/import") {
    return [
      { label: "Create", href: "/create" },
      { label: "Import deck" },
    ];
  }
  if (pathname === "/exams") {
    return [{ label: "Exams" }];
  }
  if (pathname === "/exams/new") {
    return [
      { label: "Exams", href: "/exams" },
      { label: "Add exam" },
    ];
  }
  if (/^\/exams\/[^/]+\/study$/.test(pathname)) {
    return [
      { label: "Exams", href: "/exams" },
      { label: "Exam" },
      { label: "Study" },
    ];
  }
  if (/^\/exams\/[^/]+$/.test(pathname)) {
    return [
      { label: "Exams", href: "/exams" },
      { label: "Exam" },
    ];
  }
  if (pathname === "/community") {
    return [{ label: "Community" }];
  }
  if (pathname === "/feedback") {
    return [{ label: "Feedback" }];
  }
  if (/^\/decks\/[^/]+$/.test(pathname)) {
    return [
      { label: "Decks", href: "/decks" },
      { label: "Deck" },
    ];
  }
  if (/^\/decks\/[^/]+\/study$/.test(pathname)) {
    return [
      { label: "Decks", href: "/decks" },
      { label: "Deck" },
      { label: "Study" },
    ];
  }

  return [{ label: "Dekki" }];
}

const NEW_DECK_ITEM: TopbarMenuItem = {
  id: "new-deck",
  label: "New deck",
  icon: "ri-add-line",
  href: "/create?new=1",
};

const IMPORT_ANKI_ITEM: TopbarMenuItem = {
  id: "import-anki",
  label: "Import from Anki",
  icon: "ri-folder-download-line",
  href: "/create?import=anki",
};

const IMPORT_QUIZLET_ITEM: TopbarMenuItem = {
  id: "import-quizlet",
  label: "Import from Quizlet",
  icon: "ri-file-copy-2-line",
  href: "/create?import=quizlet",
};

function resolveRouteMenuItems(pathname: string): TopbarMenuItem[] {
  if (pathname === "/dashboard" || pathname === "/") {
    return [NEW_DECK_ITEM, IMPORT_ANKI_ITEM, IMPORT_QUIZLET_ITEM];
  }
  if (pathname === "/decks" || pathname === "/cards") {
    return [NEW_DECK_ITEM, IMPORT_ANKI_ITEM, IMPORT_QUIZLET_ITEM];
  }
  if (pathname === "/exams") {
    return [
      {
        id: "add-exam",
        label: "Add exam",
        icon: "ri-add-line",
        href: "/exams/new",
      },
    ];
  }
  if (pathname === "/create") {
    return [
      {
        id: "import-apkg",
        label: "Import from Anki",
        icon: "ri-folder-download-line",
        href: "/create?import=anki",
      },
      {
        id: "import-quizlet",
        label: "Import from Quizlet",
        icon: "ri-file-copy-2-line",
        href: "/create?import=quizlet",
      },
    ];
  }
  if (pathname === "/create/import") {
    return [{ id: "back-to-create", label: "Back to create", icon: "ri-arrow-go-back-line", href: "/create" }];
  }
  if (pathname === "/community") {
    return [NEW_DECK_ITEM];
  }
  return [];
}

function mergeBreadcrumbs(
  route: Breadcrumb[] | null,
  override: PageHeaderOverride | null,
): Breadcrumb[] | null {
  if (override?.breadcrumbs?.length) {
    return override.breadcrumbs;
  }

  if (route === null) return null;

  if (override?.back && override?.title) {
    return [
      { label: override.back.label, href: override.back.href },
      { label: override.title },
    ];
  }

  if (override?.title) {
    if (route.length === 0) return [{ label: override.title }];
    const last = route[route.length - 1];
    if (last?.label === "Deck" || last?.label === override.title) {
      return [...route.slice(0, -1), { label: override.title }];
    }
    return [...route, { label: override.title }];
  }

  return route;
}

export function PageHeaderProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [override, setOverrideState] = useState<PageHeaderOverride | null>(null);

  useEffect(() => {
    setOverrideState(null);
  }, [pathname]);

  const setOverride = useCallback((value: PageHeaderOverride | null) => {
    setOverrideState(value);
  }, []);

  const value = useMemo(
    () => ({ override, setOverride }),
    [override, setOverride],
  );

  return <PageHeaderContext.Provider value={value}>{children}</PageHeaderContext.Provider>;
}

export function PageHeaderSlot({
  title,
  back,
  action,
  breadcrumbs,
  menuItems,
}: PageHeaderOverride) {
  const { setOverride } = usePageHeaderContext();

  useEffect(() => {
    setOverride({ title, back, action, breadcrumbs, menuItems });
  }, [title, back, action, breadcrumbs, menuItems, setOverride]);

  useEffect(() => {
    return () => setOverride(null);
  }, [setOverride]);

  return null;
}

export function AppChrome() {
  const pathname = usePathname();
  const { override } = usePageHeaderContext();
  const routeCrumbs = resolveRouteBreadcrumbs(pathname);
  const crumbs = mergeBreadcrumbs(routeCrumbs, override);

  const menuItems = useMemo(() => {
    if (override?.menuItems?.length) return override.menuItems;
    return resolveRouteMenuItems(pathname);
  }, [override?.menuItems, pathname]);

  if (!crumbs) return null;

  return (
    <PageHeader
      breadcrumbs={[ROOT_CRUMB, ...crumbs]}
      action={override?.action}
      menuItems={menuItems}
    />
  );
}
