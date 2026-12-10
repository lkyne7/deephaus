"use client";

import { cacheKeys } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";
import type { DashboardStats } from "@/lib/fsrs/stats";

/**
 * Today's counts and every deck's. Shows what it showed last time while the
 * fresh numbers load. `enabled: false` asks for nothing.
 */
export function useDashboardStats(enabled = true) {
  return useSWRWithLastAnswer<DashboardStats>(enabled ? cacheKeys.dashboardStats : null);
}
