"use client";

import { useEffect, useState } from "react";
import { useSWRConfig } from "swr";
import { ChartCard } from "@/components/insights/insights-charts";
import { OfflineNotice } from "@/components/offline-gate";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { OptionMenu } from "@/components/ui/option-menu";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { swrFetcher } from "@/lib/client-cache/fetcher";
import { useLeaderboard } from "@/lib/client-cache/hooks/use-leaderboard";
import { leaderboardKey } from "@/lib/client-cache/keys";
import { useOnline } from "@/lib/offline/use-online";
import {
  RETENTION_MIN_REVIEWS,
  type LeaderboardCategory,
  type LeaderboardEntry,
  type LeaderboardPeriod,
} from "@/lib/stats/leaderboard";

const PERIODS: Array<{ id: LeaderboardPeriod; label: string; phrase: string }> = [
  { id: "week", label: "This week", phrase: "this week" },
  { id: "month", label: "This month", phrase: "this month" },
  { id: "all", label: "All time", phrase: "yet" },
];

type CategoryInfo = {
  value: LeaderboardCategory;
  label: string;
  format: (value: number) => string;
  empty: (phrase: string) => string;
  foot: string;
};

const CATEGORIES: CategoryInfo[] = [
  {
    value: "reviews",
    label: "Reviews",
    format: (v) => v.toLocaleString(),
    empty: (phrase) => `No reviews ${phrase}.`,
    foot: "Ranked by cards reviewed.",
  },
  {
    value: "streak",
    label: "Streak",
    format: (v) => `${v.toLocaleString()} ${v === 1 ? "day" : "days"}`,
    empty: () => "Nobody has a streak going yet.",
    foot: "Ranked by current streak.",
  },
  {
    value: "retention",
    label: "Retention",
    format: (v) =>
      `${(Math.round(v * 1000) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`,
    empty: (phrase) => `Nobody has ${RETENTION_MIN_REVIEWS} study reviews ${phrase}.`,
    foot: `Ranked by study reviews remembered. Needs ${RETENTION_MIN_REVIEWS} in the period.`,
  },
  {
    value: "learned",
    label: "Cards learned",
    format: (v) => v.toLocaleString(),
    empty: (phrase) => `No new cards learned ${phrase}.`,
    foot: "Ranked by new cards learned.",
  },
];

function infoFor(category: LeaderboardCategory): CategoryInfo {
  return CATEGORIES.find((option) => option.value === category) ?? CATEGORIES[0];
}

/** Every board the card can show: each category by period, and streaks once. */
const BOARDS: Array<[LeaderboardPeriod, LeaderboardCategory]> = CATEGORIES.flatMap((option) =>
  option.value === "streak"
    ? [["all", "streak"] as [LeaderboardPeriod, LeaderboardCategory]]
    : PERIODS.map((p) => [p.id, option.value] as [LeaderboardPeriod, LeaderboardCategory]),
);

function LeaderboardRow({ entry, info }: { entry: LeaderboardEntry; info: CategoryInfo }) {
  return (
    <div className={`dh-board__row${entry.isMe ? " is-me" : ""}`}>
      <span className="dh-board__rank">{entry.rank}</span>
      <span className="dh-board__name">{entry.isMe ? "You" : `@${entry.username}`}</span>
      <span className="dh-board__value">{info.format(entry.value)}</span>
    </div>
  );
}

export function InsightsLeaderboard() {
  const [period, setPeriod] = useState<LeaderboardPeriod>("week");
  const [category, setCategory] = useState<LeaderboardCategory>("reviews");
  const online = useOnline();
  // Streaks are current runs, so the period does not apply to them.
  const effectivePeriod = category === "streak" ? "all" : period;
  const { data, error, mutate } = useLeaderboard(effectivePeriod, category, online);

  // Once the first board is in, fetch the rest quietly (ten small requests)
  // so switching period or category shows its rows at once.
  const { cache, mutate: mutateKey } = useSWRConfig();
  const firstLoaded = data !== undefined;
  useEffect(() => {
    if (!firstLoaded || !online) return;
    for (const [p, c] of BOARDS) {
      const key = leaderboardKey(p, c);
      if (cache.get(key)?.data !== undefined) continue;
      void mutateKey(key, () => swrFetcher(key).catch(() => undefined), { revalidate: false }).catch(
        () => undefined,
      );
    }
  }, [firstLoaded, online, cache, mutateKey]);

  const info = infoFor(category);
  const phrase = PERIODS.find((option) => option.id === effectivePeriod)?.phrase ?? "yet";
  // Another category's numbers never show under this one. Another period's
  // stay up, dimmed, until this one comes. A board being refreshed in the
  // background is not dimmed: its rows are the right ones.
  const board = data && data.category === category ? data : undefined;
  const stale = board !== undefined && board.period !== effectivePeriod;
  const entries = board?.entries ?? [];
  const meVisible = entries.some((entry) => entry.isMe);
  // Below the top: the people around you, or just your own row.
  const below: LeaderboardEntry[] =
    !board || meVisible
      ? []
      : board.around.length > 0
        ? board.around
        : board.me
          ? [{ rank: board.me.rank, username: "you", reviews: board.me.reviews, value: board.me.value, isMe: true }]
          : [];

  return (
    <ChartCard
      title="Leaderboard"
      className="dh-insights__wide dh-board-card"
      aside={
        <>
          <OptionMenu
            aria-label="Leaderboard category"
            value={category}
            options={CATEGORIES}
            triggerClassName="dh-board-pick"
            onChange={setCategory}
          />
          {category === "streak" ? (
            <span className="dh-board-card__note">Current streaks</span>
          ) : (
            <span className="dh-seg dh-seg--compact" role="tablist" aria-label="Leaderboard period">
              {PERIODS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={option.id === period}
                  onClick={() => setPeriod(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </span>
          )}
        </>
      }
    >
      {!online && !board ? (
        <OfflineNotice feature="The leaderboard" />
      ) : !board && error ? (
        <LoadErrorState label="the leaderboard" onRetry={() => void mutate()} compact />
      ) : !board ? (
        <SkeletonBar height={38} radius={9} />
      ) : entries.length === 0 ? (
        <p className="dh-chart__empty">{info.empty(phrase)}</p>
      ) : (
        <div className={`dh-board${stale ? " is-loading" : ""}`}>
          {entries.map((entry) => (
            <LeaderboardRow key={`${entry.rank}-${entry.username}`} entry={entry} info={info} />
          ))}
          {below.length > 0 ? (
            <>
              <div className="dh-board__gap">…</div>
              {below.map((entry) => (
                <LeaderboardRow key={`${entry.rank}-${entry.username}`} entry={entry} info={info} />
              ))}
            </>
          ) : null}
        </div>
      )}
      <p className="dh-chart__foot">{info.foot}</p>
    </ChartCard>
  );
}
