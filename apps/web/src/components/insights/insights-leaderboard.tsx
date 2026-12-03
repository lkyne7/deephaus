"use client";

import { useState } from "react";
import { ChartCard } from "@/components/insights/insights-charts";
import { OfflineNotice } from "@/components/offline-gate";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { useLeaderboard } from "@/lib/client-cache/hooks/use-leaderboard";
import { useOnline } from "@/lib/offline/use-online";
import {
  RETENTION_MIN_REVIEWS,
  type LeaderboardCategory,
  type LeaderboardData,
  type LeaderboardEntry,
  type LeaderboardPeriod,
} from "@/lib/stats/leaderboard";

const PERIODS: Array<{ id: LeaderboardPeriod; label: string; phrase: string }> = [
  { id: "week", label: "This week", phrase: "this week" },
  { id: "month", label: "This month", phrase: "this month" },
  { id: "all", label: "All time", phrase: "so far" },
];

type CategoryInfo = {
  id: LeaderboardCategory;
  label: string;
  icon: string;
  /** How the value reads on its own: "1,240 reviews". */
  format: (value: number) => string;
  /** How a difference reads: "14 reviews". */
  gap: (diff: number) => string;
  /** What to do to pass someone. */
  pass: (diff: number, name: string) => string;
  join: (period: string) => string;
  foot: string;
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`;
}

function points(share: number): string {
  return `${(Math.round(share * 1000) / 10).toLocaleString(undefined, { maximumFractionDigits: 1 })}`;
}

const CATEGORIES: CategoryInfo[] = [
  {
    id: "reviews",
    label: "Reviews",
    icon: "ri-stack-line",
    format: (v) => plural(v, "review"),
    gap: (d) => plural(d, "review"),
    pass: (d, name) => `${plural(d, "more review")} to pass ${name}`,
    join: (period) => `Review a card ${period} to get on the board.`,
    foot: "Cards reviewed. Undone reviews don’t count.",
  },
  {
    id: "streak",
    label: "Streak",
    icon: "ri-fire-line",
    format: (v) => plural(v, "day"),
    gap: (d) => plural(d, "day"),
    pass: (d, name) => `Keep going ${plural(d, "more day")} to pass ${name}`,
    join: () => "Study today to start a streak.",
    foot: "Current run of days with at least one review, in each person’s own timezone.",
  },
  {
    id: "retention",
    label: "Retention",
    icon: "ri-focus-3-line",
    format: (v) => `${points(v)}%`,
    gap: (d) => `${points(d)} points`,
    pass: (d, name) => `${points(d)} points of retention behind ${name}`,
    join: (period) =>
      `Do ${RETENTION_MIN_REVIEWS} study reviews ${period === "so far" ? "" : `${period} `}to qualify.`,
    foot: `Share of study reviews remembered (anything but Again). Needs ${RETENTION_MIN_REVIEWS} study reviews in the period.`,
  },
  {
    id: "learned",
    label: "Cards learned",
    icon: "ri-seedling-line",
    format: (v) => plural(v, "card"),
    gap: (d) => plural(d, "card"),
    pass: (d, name) => `${plural(d, "more new card")} to pass ${name}`,
    join: (period) => `Learn a new card ${period} to get on the board.`,
    foot: "New cards studied for the first time.",
  },
];

function infoFor(category: LeaderboardCategory): CategoryInfo {
  return CATEGORIES.find((option) => option.id === category) ?? CATEGORIES[0];
}

function nameOf(entry: { username: string; isMe?: boolean }): string {
  return entry.isMe ? "You" : `@${entry.username}`;
}

/** Difference to beat someone: whole units need one more; retention is a plain gap. */
function passGap(category: LeaderboardCategory, theirs: number, mine: number): number {
  return category === "retention" ? theirs - mine : theirs - mine + 1;
}

function Standing({ data, info, phrase }: { data: LeaderboardData; info: CategoryInfo; phrase: string }) {
  const { me, ahead, behind, leader, total } = data;

  if (!me) {
    return (
      <div className="dh-board-me dh-board-me--out">
        <span className="dh-board-me__eyebrow">Your standing</span>
        <b className="dh-board-me__rank">–</b>
        <p className="dh-board-me__line">{info.join(phrase)}</p>
        {leader ? (
          <p className="dh-board-me__line dh-board-me__line--muted">
            <i className="ri-trophy-line" aria-hidden /> @{leader.username} leads with {info.format(leader.value)}
          </p>
        ) : null}
      </div>
    );
  }

  const first = me.rank === 1;
  const share = leader && leader.value > 0 ? Math.min(1, me.value / leader.value) : 1;

  return (
    <div className={`dh-board-me${first ? " is-first" : ""}`}>
      <span className="dh-board-me__eyebrow">Your standing</span>
      <div className="dh-board-me__head">
        <b className="dh-board-me__rank">
          {first ? <i className="ri-trophy-fill" aria-hidden /> : null}#{me.rank}
        </b>
        <span className="dh-board-me__of">
          {total ? `of ${total.toLocaleString()}` : null}
          {me.percentile && me.percentile <= 50 && !first ? <em>Top {me.percentile}%</em> : null}
        </span>
      </div>
      <p className="dh-board-me__value">{info.format(me.value)}</p>

      {first ? (
        <p className="dh-board-me__line">
          <i className="ri-vip-crown-line" aria-hidden />
          {behind
            ? behind.value === me.value
              ? `Number one, tied with @${behind.username}`
              : `Number one, ${info.gap(me.value - behind.value)} ahead of @${behind.username}`
            : "Number one. Nobody else is on the board yet."}
        </p>
      ) : null}

      {!first && ahead ? (
        <p className="dh-board-me__line">
          <i className="ri-arrow-up-line" aria-hidden />
          {info.pass(passGap(data.category, ahead.value, me.value), `@${ahead.username}`)}
        </p>
      ) : null}

      {!first && behind ? (
        <p className="dh-board-me__line dh-board-me__line--muted">
          <i className="ri-arrow-down-line" aria-hidden />
          {behind.value === me.value
            ? `@${behind.username} is level with you`
            : `@${behind.username} is ${info.gap(me.value - behind.value)} behind you`}
        </p>
      ) : null}

      {!first && leader ? (
        <div className="dh-board-me__race">
          <div className="dh-board-me__race-labels">
            <span>You</span>
            <span>
              <i className="ri-trophy-line" aria-hidden /> @{leader.username} · {info.format(leader.value)}
            </span>
          </div>
          <div
            className="dh-board-me__track"
            role="img"
            aria-label={`You have ${info.format(me.value)}; first place has ${info.format(leader.value)}`}
          >
            <span style={{ width: `${Math.max(3, share * 100)}%` }} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

const PODIUM_ORDER = [1, 0, 2];

/** Up to three people ranked in the top three (ties can push a fourth out). */
function podiumOf(entries: LeaderboardEntry[]): LeaderboardEntry[] {
  return entries.filter((entry) => entry.rank <= 3).slice(0, 3);
}

function Podium({ top, info }: { top: LeaderboardEntry[]; info: CategoryInfo }) {
  if (top.length === 0) return null;
  return (
    <ol className="dh-podium" aria-label="Top three">
      {PODIUM_ORDER.map((index) => {
        const entry = top[index];
        if (!entry) return <li key={index} className="dh-podium__spot is-empty" aria-hidden />;
        const medal = entry.rank === 1 ? "gold" : entry.rank === 2 ? "silver" : "bronze";
        return (
          <li
            key={`${entry.rank}-${entry.username}`}
            className={`dh-podium__spot dh-podium__spot--${index + 1}${entry.isMe ? " is-me" : ""}`}
          >
            <span className={`dh-podium__medal dh-podium__medal--${medal}`}>
              {entry.rank === 1 ? <i className="ri-trophy-fill" aria-hidden /> : entry.rank}
            </span>
            <span className="dh-podium__name">{nameOf(entry)}</span>
            <span className="dh-podium__value">{info.format(entry.value)}</span>
            <span className="dh-podium__block" aria-hidden>
              {entry.rank}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Row({ entry, info }: { entry: LeaderboardEntry; info: CategoryInfo }) {
  return (
    <div className={`dh-board__row${entry.isMe ? " is-me" : ""}`}>
      <span className="dh-board__rank">{entry.rank}</span>
      <span className="dh-board__name">{nameOf(entry)}</span>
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
  const { data, error, isLoading, mutate } = useLeaderboard(effectivePeriod, category, online);

  const info = infoFor(category);
  const phrase = PERIODS.find((option) => option.id === period)?.phrase ?? "";
  // While a new board loads the previous one stays, dimmed, in its own units.
  const view = data;
  const viewInfo = view ? infoFor(view.category) : info;
  const current = view !== undefined && view.category === category && view.period === effectivePeriod;
  const podium = view ? podiumOf(view.entries) : [];
  const rest = view ? view.entries.filter((entry) => !podium.includes(entry)) : [];

  return (
    <ChartCard
      title="Leaderboard"
      className="dh-insights__wide dh-board-card"
      aside={
        category === "streak" ? (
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
        )
      }
    >
      <div className="dh-seg dh-board-tabs" role="tablist" aria-label="Leaderboard category">
        {CATEGORIES.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={option.id === category}
            onClick={() => setCategory(option.id)}
          >
            <i className={option.icon} aria-hidden />
            {option.label}
          </button>
        ))}
      </div>

      {!online && !data ? (
        <OfflineNotice feature="The leaderboard" />
      ) : !view && error ? (
        <LoadErrorState label="the leaderboard" onRetry={() => void mutate()} compact />
      ) : !view ? (
        <div className="dh-board-layout">
          <SkeletonBar height={180} radius={12} />
          <SkeletonBar height={180} radius={12} />
        </div>
      ) : error && !current ? (
        <LoadErrorState label="this leaderboard" onRetry={() => void mutate()} compact />
      ) : (
        <div className={`dh-board-layout${!current || isLoading ? " is-loading" : ""}`}>
          <Standing data={view} info={viewInfo} phrase={phrase} />
          <div className="dh-board-main">
            {view.entries.length === 0 ? (
              <p className="dh-chart__empty">
                {view.category === "retention"
                  ? `Nobody has ${RETENTION_MIN_REVIEWS} study reviews ${phrase} yet.`
                  : "Nobody is on this board yet. Be the first."}
              </p>
            ) : (
              <>
                <Podium top={podium} info={viewInfo} />
                {rest.length > 0 || view.around.length > 0 ? (
                  <div className="dh-board">
                    {rest.map((entry) => (
                      <Row key={`${entry.rank}-${entry.username}`} entry={entry} info={viewInfo} />
                    ))}
                    {view.around.length > 0 ? (
                      <>
                        <div className="dh-board__gap" aria-hidden>
                          <i className="ri-more-line" />
                        </div>
                        {view.around.map((entry) => (
                          <Row key={`${entry.rank}-${entry.username}`} entry={entry} info={viewInfo} />
                        ))}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      )}
      <p className="dh-chart__foot">{info.foot}</p>
    </ChartCard>
  );
}
