"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import useSWR from "swr";
import { SidebarHoverLabel } from "@/components/sidebar";
import { fetchJson, sharedKeys } from "@/lib/community/shared-client";
import "@/components/shared-deck/shared-deck.css";

/** The inbox, as a bell in the sidebar header, with the unread count. */
export function InboxBell() {
  const pathname = usePathname();
  const { data } = useSWR<{ unread: number }>(sharedKeys.unread, fetchJson, {
    refreshInterval: 60_000,
    revalidateOnFocus: true,
  });
  const unread = data?.unread ?? 0;
  const here = pathname === "/inbox";
  return (
    <Link
      href="/inbox"
      className="dh-inbox-bell"
      aria-current={here ? "page" : undefined}
      aria-label={unread > 0 ? `Inbox, ${unread} unread` : "Inbox"}
    >
      <SidebarHoverLabel collapsed={false} showWhenExpanded label="Inbox" />
      <i className={here ? "ri-notification-3-fill" : "ri-notification-3-line"} aria-hidden />
      {unread > 0 ? <span className="dh-inbox-bell__count">{unread > 99 ? "99+" : unread}</span> : null}
    </Link>
  );
}
