"use client";

import { useCallback, useEffect, useState } from "react";
import { FIRST_SESSION_CARDS } from "@deephaus/shared";
import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";
import { createClient } from "@/lib/supabase/client";

/** This browser's note that the first session's plan was shown, per account. */
export function firstSessionStorageKey(userId: string): string {
  return `dekki:first-session:v1:${userId}`;
}

function planSeen(userId: string): boolean {
  try {
    return window.localStorage.getItem(firstSessionStorageKey(userId)) !== null;
  } catch {
    return false;
  }
}

export type FirstSession = {
  /** Nothing has ever been graded, so the grades need explaining. */
  neverGraded: boolean;
};

/**
 * Whether this study session is the account's first: it went through setup
 * and has graded fewer cards than a first session holds. It goes by the
 * reviews, not by how the session was opened, so it works for any deck from
 * any page, and someone who brings their history from Anki never gets it.
 */
export function useFirstSession(active: boolean): [session: FirstSession | null, markPlanSeen: () => void] {
  const user = useOptionalAppShellUser();
  const userId = user?.setup ? user.id : undefined;
  const [session, setSession] = useState<FirstSession | null>(null);

  useEffect(() => {
    if (!active || !userId || planSeen(userId)) return;
    let cancelled = false;
    void (async () => {
      try {
        const { data, error } = await createClient()
          .from("review_logs")
          .select("id")
          .eq("user_id", userId)
          .limit(FIRST_SESSION_CARDS);
        if (cancelled || error || !data || data.length >= FIRST_SESSION_CARDS) return;
        setSession({ neverGraded: data.length === 0 });
      } catch {
        // Offline: an ordinary session.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, userId]);

  const markPlanSeen = useCallback(() => {
    if (!userId) return;
    try {
      window.localStorage.setItem(firstSessionStorageKey(userId), "1");
    } catch {
      // Private windows: the review count still ends it.
    }
  }, [userId]);

  return [session, markPlanSeen];
}
