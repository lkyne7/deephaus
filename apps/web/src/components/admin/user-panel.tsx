"use client";

import { useState } from "react";
import useSWR from "swr";
import { formatUsageReset } from "@deephaus/shared";
import {
  AdminAvatar,
  agoLabel,
  errorText,
  Facts,
  fullDate,
  isBeingDeleted,
  PanelSection,
  PLAN_NAMES,
  VISIBILITY_LABELS,
} from "@/components/admin/admin-parts";
import { VerifiedMark } from "@/components/community/community-deck-list";
import { ColumnChart, ShareChart } from "@/components/insights/insights-charts";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { BenchPanelClose } from "@/components/workbench/bench-resizer";
import { adminFetch, AdminRequestError, type AdminUser, type AdminUserDetail } from "@/lib/admin/client";
import { countLabel, learnerLabel } from "@/lib/community/labels";
import type { AdvancedStats } from "@/lib/fsrs/advanced-stats";
import { groupByWeek, shortDate } from "@/lib/stats/insights";

const RANGES = [
  { days: 7, label: "7d" },
  { days: 30, label: "30d" },
  { days: 365, label: "1y" },
] as const;

/** Decks listed before "Show all". */
const DECKS_FIRST = 5;

const STATUS_LABELS: Record<string, string> = {
  inactive: "No subscription",
  trialing: "Trial",
  active: "Active",
  grace_period: "Payment overdue",
  billing_issue: "Payment problem",
  expired: "Lapsed",
};

const STORE_LABELS: Record<string, string> = {
  app_store: "App Store",
  mac_app_store: "Mac App Store",
  play_store: "Google Play",
  stripe: "Stripe",
  rc_billing: "Web (RevenueCat)",
  promotional: "Granted by Dekki",
  test_store: "Test store",
};

const SIGN_IN_LABELS: Record<string, string> = { email: "Email", google: "Google", apple: "Apple" };

const SURFACE_LABELS: Record<string, string> = {
  web: "Web",
  desktop: "Desktop app",
  ios: "iPhone or iPad",
  android: "Android",
  mcp: "AI assistant",
};

function names(values: string[], labels: Record<string, string>): string {
  return values.map((value) => labels[value] ?? value).join(", ");
}

/** One user: who they are, how they study, their decks, plan and settings. */
export function UserPanel({
  user,
  ready,
  onDeleted,
}: {
  user: AdminUser;
  /** The list has stopped on this user, so their details are worth loading. */
  ready: boolean;
  onDeleted: () => void;
}) {
  const detail = useSWR<AdminUserDetail>(ready ? `/api/admin/users/${user.id}` : null, adminFetch, {
    revalidateOnFocus: false,
  });
  const [deleting, setDeleting] = useState(false);
  const [copied, setCopied] = useState(false);
  const data = detail.data;
  const name = user.full_name?.trim();

  async function copyId() {
    try {
      await navigator.clipboard.writeText(user.id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be refused; the id is on screen to select.
    }
  }

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">User</b>
        <span className="dh-spacer" />
        <BenchPanelClose />
      </div>
      <div className="dh-panel__body dh-community-panel__body">
        <div className="dh-admin-who">
          <AdminAvatar user={user} large />
          <div>
            <h2 className={name ? "dh-community-panel__title" : "dh-admin-who__email"}>
              {name || user.email || user.id}
            </h2>
            <p className="dh-community-panel__desc">
              {[name ? user.email : null, user.username ? `@${user.username}` : null].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>

        <StudyStats userId={user.id} ready={ready} />

        {!data && detail.error ? (
          <LoadErrorState label="this user's account" onRetry={() => void detail.mutate()} compact />
        ) : !data ? (
          <div aria-busy aria-label="Loading account details">
            <SkeletonBar width={70} height={11} />
            {[0, 1, 2, 3, 4].map((row) => (
              <SkeletonBar key={row} width={`${88 - row * 7}%`} height={13} style={{ marginTop: 12 }} />
            ))}
          </div>
        ) : (
          <>
            <PanelSection label="Plan">
              <Facts
                rows={[
                  ["Plan", PLAN_NAMES[data.billing.plan] ?? data.billing.plan],
                  ["Subscription", STATUS_LABELS[data.billing.status] ?? data.billing.status],
                  [
                    data.billing.status === "expired" ? "Ended" : data.billing.will_renew ? "Renews" : "Ends",
                    data.billing.expires_at ? fullDate(data.billing.expires_at) : null,
                  ],
                  [
                    "Bought with",
                    data.billing.source
                      ? `${STORE_LABELS[data.billing.source] ?? data.billing.source}${data.billing.sandbox ? " (test purchase)" : ""}`
                      : null,
                  ],
                  [
                    "AI usage",
                    <div key="usage" className="dh-admin-usage">
                      <div className="dh-meter" aria-hidden>
                        <span style={{ width: `${data.billing.ai_percent_used}%` }} />
                      </div>
                      {data.billing.ai_percent_used}% of this month&apos;s limit, resets{" "}
                      {formatUsageReset(data.billing.ai_resets_at)}
                    </div>,
                  ],
                ]}
              />
            </PanelSection>

            {data.publications.length > 0 ? (
              <PanelSection label="Published to Community">
                <ul className="dh-admin-list">
                  {data.publications.map((deck) => (
                    <li key={deck.id}>
                      <span>
                        {deck.title}
                        {deck.verified_at ? <VerifiedMark /> : null}
                      </span>
                      <small>
                        {VISIBILITY_LABELS[deck.visibility] ?? deck.visibility} · {learnerLabel(deck.subscriber_count)}
                      </small>
                    </li>
                  ))}
                </ul>
              </PanelSection>
            ) : null}

            <PanelSection label="Study settings">
              <Facts
                rows={[
                  ["New cards a day", data.study.new_cards_per_day ?? "Default"],
                  [
                    "Target retention",
                    data.study.desired_retention ? `${Math.round(data.study.desired_retention * 100)}%` : "Default",
                  ],
                  ["Time zone", data.study.timezone ?? "Not set"],
                  ["Studies on", data.study.surfaces.length > 0 ? names(data.study.surfaces, SURFACE_LABELS) : null],
                  ["Upcoming exams", data.study.upcoming_exams],
                  ["Community decks", `${data.study.community_decks} added`],
                ]}
              />
            </PanelSection>

            <PanelSection label="Account">
              <Facts
                rows={[
                  ["Joined", fullDate(user.created_at)],
                  ["Last active", agoLabel(user.last_active_at)],
                  ["Last studied", agoLabel(user.last_studied_at)],
                  ["Last sign-in", agoLabel(user.last_sign_in_at)],
                  ["Signs in with", data.sign_in.methods ? names(data.sign_in.methods, SIGN_IN_LABELS) : null],
                  ["Email confirmed", data.sign_in.email_confirmed == null ? null : data.sign_in.email_confirmed ? "Yes" : "No"],
                  [
                    "University",
                    user.university_name
                      ? `${user.university_name}${user.university_verified ? " (verified)" : " (not verified)"}`
                      : null,
                  ],
                  [
                    "User id",
                    <span key="id" className="dh-admin-id">
                      <code>{user.id}</code>
                      <button type="button" className="dh-community-link" onClick={() => void copyId()}>
                        {copied ? "Copied" : "Copy"}
                      </button>
                    </span>,
                  ],
                ]}
              />
            </PanelSection>
          </>
        )}
      </div>
      <div className="dh-panel__foot dh-community-foot">
        {user.is_admin ? (
          <span className="dh-community-foot__note">Admins can&apos;t be deleted here.</span>
        ) : isBeingDeleted(user) ? (
          <span className="dh-community-foot__note">This account is being deleted.</span>
        ) : (
          <button type="button" className="btn btn-ghost dh-bench-danger" onClick={() => setDeleting(true)}>
            Delete account
          </button>
        )}
      </div>
      {deleting ? (
        <DeleteUserDialog
          user={user}
          onClose={() => setDeleting(false)}
          onDeleted={() => {
            setDeleting(false);
            onDeleted();
          }}
        />
      ) : null}
    </>
  );
}

/** The numbers and charts from the user's own Insights page. */
function StudyStats({ userId, ready }: { userId: string; ready: boolean }) {
  const [range, setRange] = useState<(typeof RANGES)[number]["days"]>(30);
  const [allDecks, setAllDecks] = useState(false);
  const { data: stats, error, isValidating, mutate } = useSWR<AdvancedStats>(
    ready ? `/api/admin/users/${userId}/stats?range=${range}` : null,
    adminFetch,
    { keepPreviousData: true, revalidateOnFocus: false },
  );

  if (!stats && error) return <LoadErrorState label="study statistics" onRetry={() => void mutate()} compact />;
  if (!stats) {
    return (
      <div aria-busy aria-label="Loading study statistics">
        <SkeletonBar height={118} radius={12} />
        <SkeletonBar height={132} radius={12} style={{ marginTop: 18 }} />
      </div>
    );
  }

  const weekly = range === 365;
  const series = weekly ? groupByWeek(stats.reviews_per_day) : stats.reviews_per_day;
  const grades = stats.rating_distribution;
  const decks = allDecks ? stats.per_deck : stats.per_deck.slice(0, DECKS_FIRST);
  const tiles: Array<[string, string]> = [
    [stats.total_reviews.toLocaleString("en-US"), "Reviews"],
    [stats.streak.toLocaleString("en-US"), "Day streak"],
    [stats.total_cards.toLocaleString("en-US"), "Cards"],
    [stats.mature_cards.toLocaleString("en-US"), "Mature cards"],
    [stats.reviews_30d.toLocaleString("en-US"), `Reviews, ${weekly ? "1 year" : `${range} days`}`],
    [stats.retention_30d == null ? "–" : `${Math.round(stats.retention_30d * 100)}%`, "Retention"],
  ];

  return (
    <>
      <div className="dh-admin-tiles" data-loading={isValidating || undefined}>
        {tiles.map(([value, label]) => (
          <div key={label}>
            <b>{value}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>

      <PanelSection
        label={weekly ? "Reviews per week" : "Reviews per day"}
        aside={
          <div className="dh-seg dh-seg--compact" role="group" aria-label="Date range">
            {RANGES.map(({ days, label }) => (
              <button key={days} type="button" aria-pressed={range === days} onClick={() => setRange(days)}>
                {label}
              </button>
            ))}
          </div>
        }
      >
        <ColumnChart
          caption={weekly ? "Reviews per week" : "Reviews per day"}
          data={series}
          unit="review"
          describe={(point) => (weekly ? `Week of ${shortDate(point.date)}` : shortDate(point.date))}
          firstLabel={series[0] ? shortDate(series[0].date) : ""}
          lastLabel={series.length > 0 ? shortDate(series[series.length - 1].date) : ""}
          emptyLabel="No reviews in this period"
        />
      </PanelSection>

      {grades.again + grades.hard + grades.good + grades.easy > 0 ? (
        <PanelSection label="Answer buttons">
          <ShareChart
            caption="Answer buttons"
            unit="review"
            emptyLabel="No reviews in this period"
            rows={[
              { label: "Again", value: grades.again, color: "var(--grade-again)" },
              { label: "Hard", value: grades.hard, color: "var(--grade-hard)" },
              { label: "Good", value: grades.good, color: "var(--grade-good)" },
              { label: "Easy", value: grades.easy, color: "var(--grade-easy)" },
            ]}
          />
        </PanelSection>
      ) : null}

      {stats.per_deck.length > 0 ? (
        <PanelSection label="Largest decks">
          <ul className="dh-admin-list">
            {decks.map((deck) => (
              <li key={deck.deck_id}>
                <span>{deck.name}</span>
                <small>
                  {countLabel(deck.total_cards, "card")} · {deck.due.toLocaleString("en-US")} due
                </small>
              </li>
            ))}
          </ul>
          {stats.per_deck.length > DECKS_FIRST ? (
            <button type="button" className="dh-community-link dh-admin-more" onClick={() => setAllDecks(!allDecks)}>
              {allDecks ? "Show fewer" : `Show all ${stats.per_deck.length}`}
            </button>
          ) : null}
        </PanelSection>
      ) : null}
    </>
  );
}

function DeleteUserDialog({
  user,
  onClose,
  onDeleted,
}: {
  user: AdminUser;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [needsAck, setNeedsAck] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = Boolean(user.email) && typed.trim().toLowerCase() === user.email!.toLowerCase();
  const allowed = matches && !busy && (!needsAck || acknowledged);

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/users/${user.id}`, {
        method: "DELETE",
        body: JSON.stringify({
          confirm_email: typed,
          acknowledge_subscription_cancellation: acknowledged || undefined,
        }),
      });
      onDeleted();
    } catch (e) {
      if (e instanceof AdminRequestError && e.code === "ACTIVE_SUBSCRIPTION_RENEWS") setNeedsAck(true);
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <AnimatedModal title="Delete this account?" onClose={busy ? () => undefined : onClose} maxWidth={460} closeOnEscape>
      <form
        className="dh-admin-delete"
        onSubmit={(e) => {
          e.preventDefault();
          if (allowed) void remove();
        }}
      >
        <p>
          This removes the account with its decks, cards, files and progress. Its Community decks go too; people who
          added them keep their copies. It can&apos;t be undone.
        </p>
        <label>
          <span>
            Type <b>{user.email}</b> to confirm
          </span>
          <input
            className="input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </label>
        {needsAck ? (
          <label className="dh-admin-check">
            <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
            I understand that deleting the account doesn&apos;t cancel its subscription.
          </label>
        ) : null}
        {error ? <p className="dh-admin-error" role="alert">{error}</p> : null}
        <div className="dh-admin-delete__foot">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-danger" disabled={!allowed}>
            {busy ? "Deleting…" : "Delete account"}
          </button>
        </div>
      </form>
    </AnimatedModal>
  );
}
