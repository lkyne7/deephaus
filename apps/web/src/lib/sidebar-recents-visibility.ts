"use client";

import { useSyncExternalStore } from "react";

/**
 * Whether the sidebar's Recents list is on screen (the sidebar is open, not the
 * icon rail or hidden on a phone, and the list isn't folded). While it is, generation progress shows on
 * the deck's row there, like a Claude chat that is still answering, and the
 * floating banner leaves generation to it.
 */
let visible = false;
const listeners = new Set<() => void>();

export function setSidebarRecentsVisible(next: boolean) {
  if (visible === next) return;
  visible = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSidebarRecentsVisible(): boolean {
  return useSyncExternalStore(subscribe, () => visible, () => false);
}
