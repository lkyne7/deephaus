"use client";
import { clearAccountPageCaches } from "@/lib/auth/sign-out-cleanup";
// This identifier only selects a local replica. It is never a server credential.
const KEY = "deephaus:offline-owner";
export function rememberOfflineUser(userId: string) {
  try {
    const last = localStorage.getItem(KEY);
    // Pages saved for offline use were rendered for the last account.
    if (last && last !== userId) void clearAccountPageCaches();
    localStorage.setItem(KEY, userId);
  } catch {
    /* Storage failures are shown by offline readiness. */
  }
}
export function getOfflineUserId(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
export function clearOfflineUser() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* The database is still cleared by explicit sign-out. */
  }
}
