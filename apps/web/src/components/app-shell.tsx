"use client";

import type { ReactNode } from "react";
import { AnimatedMain } from "@/components/motion/animated-main";
import { Sidebar, type SidebarUser } from "@/components/sidebar";

type Props = {
  sidebarUser: SidebarUser;
  children: ReactNode;
};

/**
 * App chrome. The sidebar mounts only after hydration (browser tooling can
 * inject attributes into server HTML and cause mismatches), so until then a
 * placeholder holds its width. Page content keeps the same place in the tree
 * either way: swapping whole shells remounted every page once it hydrated,
 * repeating its data fetches and dropping its state.
 */
export function AppShell({ sidebarUser, children, sidebarReady = true }: Props & { sidebarReady?: boolean }) {
  return (
    <div style={shell.root}>
      {sidebarReady ? (
        <Sidebar user={sidebarUser} />
      ) : (
        <aside
          style={shell.sidebarPlaceholder}
          className="notion-sidebar dh-sidebar-placeholder"
          aria-hidden
        />
      )}
      <main style={shell.main} className="dh-app-main">
        <AnimatedMain>{children}</AnimatedMain>
      </main>
    </div>
  );
}

const shell: Record<string, React.CSSProperties> = {
  root: {
    display: "flex",
    height: "100dvh",
    overflow: "hidden",
    background: "var(--bg-canvas)",
  },
  main: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    position: "relative",
    zIndex: 0,
    overflow: "auto",
  },
  sidebarPlaceholder: {
    width: 272,
    flexShrink: 0,
    height: "100dvh",
    alignSelf: "flex-start",
    position: "sticky",
    top: 0,
    borderRight: "1px solid var(--border-2)",
    background: "var(--bg-sidebar)",
  },
};
