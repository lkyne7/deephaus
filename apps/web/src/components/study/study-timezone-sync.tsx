"use client";

import { useEffect } from "react";
import { apiFetch } from "@/lib/api/fetch";
import { invalidateStudyCaches } from "@/lib/client-cache/prefetch";
import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";

let checkedThisLoad = false;

function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Gives a student with no saved timezone this browser's. Study days (the
 * new-card limit, "reviewed today", the streak, the heatmap) are counted in
 * the saved timezone and fall back to UTC without one, which is only saved
 * with Study settings, so most students never had it: their day rolled over
 * at 4 am UTC, mid-afternoon in Sydney. The server keeps a timezone that is
 * already saved, and once it has one this browser stops asking.
 */
export function StudyTimezoneSync() {
  const userId = useOptionalAppShellUser()?.id;
  useEffect(() => {
    if (checkedThisLoad || !userId) return;
    const timezone = browserTimeZone();
    if (!timezone) return;
    const storageKey = `dekki:study-timezone-saved:${userId}`;
    try {
      if (window.localStorage.getItem(storageKey)) return;
    } catch {
      // Without storage it asks once per load.
    }
    checkedThisLoad = true;
    void (async () => {
      try {
        const res = await apiFetch("/api/fsrs/settings", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ timezone, onlyIfUnset: true }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const saved = (await res.json()) as {
          timezone?: string | null;
          timezoneChanged?: boolean;
        };
        if (!saved.timezone) return;
        try {
          window.localStorage.setItem(storageKey, "1");
        } catch {
          // Asked again on the next load.
        }
        // Counts loaded a moment ago were for the UTC day. Nothing to redo when
        // the account already had a timezone, which is every load in a new browser.
        if (saved.timezoneChanged) invalidateStudyCaches();
      } catch {
        // Tried again on the next load.
        checkedThisLoad = false;
      }
    })();
  }, [userId]);
  return null;
}
