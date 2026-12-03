"use client";

import useSWR from "swr";
import { leaderboardKey } from "@/lib/client-cache/keys";
import type {
  LeaderboardCategory,
  LeaderboardData,
  LeaderboardPeriod,
} from "@/lib/stats/leaderboard";

export function useLeaderboard(
  period: LeaderboardPeriod,
  category: LeaderboardCategory,
  enabled = true,
) {
  return useSWR<LeaderboardData>(enabled ? leaderboardKey(period, category) : null, {
    keepPreviousData: true,
  });
}
