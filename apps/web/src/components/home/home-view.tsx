"use client";

import Link from "next/link";
import { analytics } from "@/lib/analytics/client";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ONBOARDING_EVENTS,
  ONBOARDING_SAMPLES,
  examStudyOverlap,
  type ExamListResponse,
} from "@deephaus/shared";
import { BrandMark } from "@/components/brand-mark";
import { nearestActiveExam, timeLeftLabel } from "@/components/exams/exam-helpers";
import { HomeComposer, type HomeComposerHandle } from "@/components/home/home-composer";
import { useSettings } from "@/components/settings/settings-context";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { useDashboardStats } from "@/lib/client-cache/hooks/use-dashboard-stats";
import { useReviewHeatmap } from "@/lib/client-cache/hooks/use-review-heatmap";
import { cacheKeys } from "@/lib/client-cache/keys";
import { useSWRWithLastAnswer } from "@/lib/client-cache/last-answer";
import { useAppShellUser } from "@/lib/client-cache/user-context";
import { shortReviewedDate } from "@/lib/decks/deck-list";
import { toIsoDateKey } from "@/lib/fsrs/date-utils";
import {
  estimateStudyDuration,
  nextCardsLabel,
  pickContinueDecks,
  pickRecentDecks,
} from "@/lib/fsrs/home-summary";
import type { DashboardStats } from "@/lib/fsrs/stats";
import { timeOfDayGreeting } from "@/lib/user/display-name";
import "./home.css";
import { deckHref } from "@/lib/decks/deck-link";
import { newExamHref, setupExamDate } from "@/lib/onboarding/setup-exam";

const COMPOSER_PLACEHOLDER = "Make new cards: name a topic, paste notes, or add a source…";

const noSubscribe = () => () => undefined;

/** The server doesn't know the user's clock, so it renders no time of day. */
function useLocalHour(): number | null {
  return useSyncExternalStore(
    noSubscribe,
    () => new Date().getHours(),
    () => null,
  );
}

type ExamLink = { href: string; name: string | null; when: string | null };

function useExamLink(): ExamLink {
  const { data } = useSWRWithLastAnswer<ExamListResponse>(cacheKeys.exams);
  const { setup } = useAppShellUser();
  // While loading, the list: an exam that is running must not be skipped.
  if (!data) return { href: "/exams", name: null, when: null };
  const nearest = nearestActiveExam(data.exams);
  // The exam that comes first, named with its countdown, or the form when none is coming up.
  if (!nearest) {
    // The date given in setup waits here until it becomes an exam.
    const date = data.exams.length === 0 ? setupExamDate(setup) : null;
    return { href: newExamHref({ date }), name: date ? "Plan for your exam" : null, when: null };
  }
  return {
    href: `/exams/${nearest.id}`,
    name: nearest.name.trim() || "Your exam",
    when: timeLeftLabel(nearest.exam_at, { timezone: nearest.timezone, hasTime: nearest.has_time }),
  };
}

/** "Biology midterm · 14 days left" for the next exam, or plain "Exams". */
function ExamLinkLabel({ exam }: { exam: ExamLink }) {
  if (!exam.name) return <>Exams</>;
  return (
    <>
      <span className="dh-home-tool__name">{exam.name}</span>
      {exam.when ? <span>· {exam.when}</span> : null}
    </>
  );
}

function Greeting({ children }: { children: ReactNode }) {
  return (
    <h1 className="dh-home__greet dk-mark-hover">
      <BrandMark size={40} title={null} className="dh-greet-mark" />
      {children}
    </h1>
  );
}

/** Long deck lists get a filter box. */
const DECK_FILTER_MIN = 8;

type DeckRow = DashboardStats["per_deck"][number];

/** Scopes the Today card to one deck, or back to all of them. Decks with cards due come first. */
function DeckPicker({
  decks,
  selected,
  onSelect,
}: {
  decks: DeckRow[];
  selected: DeckRow | null;
  onSelect: (deckId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const showFilter = decks.length >= DECK_FILTER_MIN;

  const sorted = useMemo(
    () =>
      decks
        .filter((deck) => deck.total > 0)
        .sort((a, b) => b.due - a.due || b.new - a.new || a.name.localeCompare(b.name)),
    [decks],
  );
  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? sorted.filter((deck) => deck.name.toLowerCase().includes(needle)) : sorted;
  }, [sorted, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (showFilter) filterRef.current?.focus();
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, showFilter]);

  function choose(deckId: string | null) {
    onSelect(deckId);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="dh-home-composer__anchor">
      <button
        type="button"
        className={`dh-home-tool${selected ? " is-selected" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <i className="ri-folder-3-line" aria-hidden />
        <span className="dh-home-composer__deck-label">{selected ? selected.name : "Choose a deck"}</span>
        <i className="ri-arrow-down-s-line" aria-hidden />
      </button>
      {open ? (
        <div className="dh-home-composer__menu dh-home-deck-menu" role="menu" aria-label="Choose a deck to review">
          {showFilter ? (
            <label className="dh-home-deck-menu__filter">
              <i className="ri-search-line" aria-hidden />
              <input
                ref={filterRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a deck…"
                aria-label="Find a deck"
              />
            </label>
          ) : null}
          {query.trim() ? null : (
            <>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!selected}
                className="dh-menu-row"
                onClick={() => choose(null)}
              >
                <i className="ri-stack-line" aria-hidden />
                <span className="dh-home-list__name">All decks</span>
                {selected ? null : <i className="ri-check-line dh-home-deck-menu__check" aria-hidden />}
              </button>
              <div className="dh-menu-sep" />
            </>
          )}
          <div className="dh-home-deck-menu__list">
            {visible.map((deck) => {
              const active = deck.deck_id === selected?.deck_id;
              return (
                <button
                  key={deck.deck_id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className="dh-menu-row"
                  onClick={() => choose(deck.deck_id)}
                >
                  <i className="ri-folder-3-line" aria-hidden />
                  <span className="dh-home-list__name">{deck.name}</span>
                  {deck.due > 0 ? (
                    <span className="dh-count dh-count--due">{deck.due} due</span>
                  ) : deck.new > 0 ? (
                    <span className="dh-count">{deck.new} new</span>
                  ) : null}
                  {active ? <i className="ri-check-line dh-home-deck-menu__check" aria-hidden /> : null}
                </button>
              );
            })}
            {visible.length === 0 ? (
              <p className="dh-home-deck-menu__empty">
                {query.trim() ? `No decks match “${query.trim()}”.` : "No decks with cards yet."}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Cards the active exams add to today on top of regular study: ones they want
 * early, and new cards beyond the decks' own. Zero until the exam list loads,
 * so Home never waits on it.
 */
function useExamExtra(stats: DashboardStats | undefined): number {
  const { data } = useSWRWithLastAnswer<ExamListResponse>(cacheKeys.exams);
  return useMemo(() => {
    if (!data || !stats) return 0;
    return examStudyOverlap(
      data.exams,
      stats.per_deck.map((deck) => ({ id: deck.deck_id, due: deck.due, new: deck.new })),
    ).extra;
  }, [data, stats]);
}

function TodayCard({ stats }: { stats: DashboardStats }) {
  const router = useRouter();
  const exam = useExamLink();
  const examExtra = useExamExtra(stats);
  const [deckId, setDeckId] = useState<string | null>(null);
  const deck = deckId ? (stats.per_deck.find((row) => row.deck_id === deckId) ?? null) : null;

  const due = deck ? deck.due : stats.due_now;
  const fresh = deck ? deck.new : stats.new_today_remaining;
  // Per-deck stats don't count today's reviews, so a chosen deck shows due and new only.
  const reviewed = deck ? 0 : stats.reviewed_today;
  // The combined session studies exam cards too; one deck's session does not.
  const forExams = deck ? 0 : examExtra;
  const ready = due + fresh + forExams;
  const reviewHref = deck ? `/decks/${deck.deck_id}/study` : "/review";

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.target !== document.body) return;
      event.preventDefault();
      router.push(reviewHref);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, reviewHref]);

  const summary = [
    `${stats.streak}-day streak`,
    ...(stats.retention_pct !== null ? [`${Math.round(stats.retention_pct * 100)}% retention`] : []),
  ].join(" · ");

  return (
    <section className="dh-surface dh-surface--raised dh-home-today" data-tour="home-today">
      <div className="dh-home-today__top">
        {/* Keyed on the deck so the numbers rise in when the scope changes. */}
        <div key={deckId ?? "all"} className="dh-home-today__copy dh-home-today__swap">
          <h2>
            {ready.toLocaleString()} card{ready === 1 ? "" : "s"} ready
          </h2>
          <p>
            About {estimateStudyDuration(ready)}
            {deck ? ` · ${deck.name}` : reviewed > 0 ? ` · ${reviewed.toLocaleString()} reviewed already` : ""}
          </p>
        </div>
        <Link href={reviewHref} className="btn btn-primary dh-home-today__start">
          Start review
          <kbd className="dh-kbd">↵</kbd>
        </Link>
      </div>
      <div
        className="dh-home-today__split"
        role="img"
        aria-label={`${deck ? "" : `${reviewed} done, `}${due} due, ${fresh} new${
          forExams > 0 ? `, ${forExams} more for exams` : ""
        }`}
      >
        {/* Empty segments are left out: their gaps would stop the end segments short of the rounded ends. */}
        {reviewed > 0 ? <i className="is-done" style={{ flexGrow: reviewed }} title={`${reviewed} reviewed`} /> : null}
        {due > 0 ? <i className="is-due" style={{ flexGrow: due }} title={`${due} due`} /> : null}
        {fresh > 0 || reviewed + due + forExams === 0 ? (
          <i style={{ flexGrow: Math.max(fresh, 1) }} title={`${fresh} new`} />
        ) : null}
        {forExams > 0 ? (
          <i className="is-exam" style={{ flexGrow: forExams }} title={`${forExams} more for exams`} />
        ) : null}
      </div>
      <div key={deckId ?? "all"} className="dh-home-today__legend dh-home-today__swap">
        {deck ? null : (
          <span>
            <b>{reviewed.toLocaleString()}</b> done
          </span>
        )}
        <span>
          <b>{due.toLocaleString()}</b> due
        </span>
        <span>
          <b>{fresh.toLocaleString()}</b> new
        </span>
        {forExams > 0 ? (
          <span>
            <b>{forExams.toLocaleString()}</b> more for exams
          </span>
        ) : null}
      </div>
      <div className="dh-home-today__foot">
        <DeckPicker decks={stats.per_deck} selected={deck} onSelect={setDeckId} />
        <Link href={exam.href} className="dh-home-tool">
          <i className="ri-calendar-event-line" aria-hidden />
          <ExamLinkLabel exam={exam} />
        </Link>
        <span className="dh-spacer" />
        <Link href="/insights" className="dh-home-tool">
          <i className="ri-fire-line" aria-hidden />
          {summary}
        </Link>
      </div>
    </section>
  );
}

function CaughtUpCard({ stats }: { stats: DashboardStats }) {
  const exam = useExamLink();
  const todayKey = toIsoDateKey(new Date());
  const { data: heatmap } = useReviewHeatmap(new Date().getFullYear());
  const subline = [
    stats.reviewed_today > 0 ? `${stats.reviewed_today.toLocaleString()} reviewed today` : "Nothing due right now",
    nextCardsLabel(stats.per_deck, heatmap?.forecast ?? {}, todayKey),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className="dh-surface dh-surface--raised dh-home-today dh-home-today--done" data-tour="home-today">
      <div className="dh-home-today__top">
        <div className="dh-home-today__copy">
          <h2>You&apos;re all caught up</h2>
          <p>{subline}</p>
        </div>
        <Link href={exam.href} className="btn btn-ghost dh-home-exam-btn">
          <i className="ri-calendar-event-line" aria-hidden />
          <ExamLinkLabel exam={exam} />
        </Link>
        <Link href="/review" className="btn btn-secondary">
          Study more
        </Link>
      </div>
    </section>
  );
}

function DeckList({
  title,
  decks,
  showDue,
}: {
  title: string;
  decks: DashboardStats["per_deck"];
  showDue: boolean;
}) {
  if (decks.length === 0) return null;
  return (
    <section>
      <div className="dh-section-label dh-home-list__label">
        {title}
        <span className="dh-spacer" />
        <Link href="/decks">All decks</Link>
      </div>
      <div>
        {decks.map((deck) => (
          <Link key={deck.deck_id} href={deckHref(deck.deck_id)} className="dh-home-list__row">
            <span className="dh-home-list__name">{deck.name}</span>
            {showDue ? (
              <span className="dh-count dh-count--due dh-home-list__due">{deck.due} due</span>
            ) : null}
            <span className="dh-home-list__when">{deck.last_reviewed ? shortReviewedDate(deck.last_reviewed) : null}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function captureSource(source: string, kind?: string) {
  analytics.capture(ONBOARDING_EVENTS.sourcePicked, { source, ...(kind ? { kind } : {}), platform: "web" });
}

/** Home with no decks yet: where setup lands, and the one place the first cards start from. */
function FirstRun() {
  const { setup } = useAppShellUser();
  const composer = useRef<HomeComposerHandle>(null);
  const sample = ONBOARDING_SAMPLES[setup?.goal ?? "curious"];

  return (
    <div className="dh-home dh-home--first">
      <Greeting>What are we studying first?</Greeting>
      <HomeComposer
        ref={composer}
        variant="start"
        placeholder="Name a topic, paste your notes, or drop in a file…"
        onSend={({ attachments }) =>
          attachments.length > 0 ? captureSource("attachment", attachments[0]!.kind) : captureSource("message")
        }
      />
      <div className="dh-home__chips">
        <button type="button" className="dh-filter" onClick={() => composer.current?.pickFiles()}>
          <i className="ri-file-text-line" aria-hidden />
          Upload files
        </button>
        <button type="button" className="dh-filter" onClick={() => composer.current?.addSource("youtube")}>
          <i className="ri-youtube-line" aria-hidden />
          YouTube
        </button>
        <Link href="/create?import=anki" className="dh-filter" onClick={() => captureSource("import")}>
          <i className="ri-download-2-line" aria-hidden />
          Import Anki or Quizlet
        </Link>
        <Link href="/community" className="dh-filter" onClick={() => captureSource("community")}>
          <i className="ri-group-line" aria-hidden />
          Browse Community
        </Link>
      </div>
      <button
        type="button"
        className="dh-home-tool dh-home__sample"
        onClick={() => {
          captureSource("sample");
          composer.current?.send({
            text: "",
            attachments: [{ id: crypto.randomUUID(), kind: "text", text: sample.text }],
            deckName: sample.title,
          });
        }}
      >
        <i className="ri-sparkling-line" aria-hidden />
        Nothing to hand? Try a sample: {sample.title}
      </button>
      <UpgradeLink />
    </div>
  );
}

function UpgradeLink() {
  const { plan } = useAppShellUser();
  const { openSettings } = useSettings();
  if (plan !== "basic") return null;
  return (
    <button type="button" className="dh-home-tool dh-home__upgrade" onClick={() => openSettings("billing")}>
      <i className="ri-vip-crown-line" aria-hidden />
      Upgrade to Plus or Pro
    </button>
  );
}

export function HomeSkeleton() {
  return (
    <div className="dh-home" aria-busy>
      <div className="dh-home__greet">
        <SkeletonBar width={340} height={40} radius={10} />
      </div>
      <div className="dh-surface dh-surface--raised dh-home-today">
        <SkeletonBar width={180} height={26} radius={8} />
        <SkeletonBar width={240} height={12} style={{ marginTop: 12 }} />
        <SkeletonBar height={6} style={{ margin: "26px 0 56px" }} />
      </div>
      <div className="dh-home-composer dh-home-composer--flat">
        <SkeletonBar width="70%" height={12} style={{ margin: "8px 6px 34px" }} />
      </div>
    </div>
  );
}

export function HomeView() {
  const { displayName } = useAppShellUser();
  const { data: stats, error, mutate } = useDashboardStats();
  const examExtra = useExamExtra(stats);
  const hour = useLocalHour();

  if (!stats) {
    if (!error) return <HomeSkeleton />;
    return (
      <div className="dh-home">
        <Greeting>{hour === null ? " " : timeOfDayGreeting(displayName, hour)}</Greeting>
        <LoadErrorState label="your study overview" onRetry={() => void mutate()} />
        <HomeComposer placeholder={COMPOSER_PLACEHOLDER} />
      </div>
    );
  }

  if (stats.per_deck.length === 0) return <FirstRun />;

  const hasWork = stats.due_now + stats.new_today_remaining + examExtra > 0;
  const continueDecks = pickContinueDecks(stats.per_deck);
  const decks = stats.per_deck.map((deck) => ({ id: deck.deck_id, name: deck.name }));

  return (
    <div className="dh-home">
      <Greeting>{hour === null ? " " : timeOfDayGreeting(displayName, hour)}</Greeting>
      {hasWork ? <TodayCard stats={stats} /> : <CaughtUpCard stats={stats} />}
      <HomeComposer placeholder={COMPOSER_PLACEHOLDER} decks={decks} />
      {hasWork && continueDecks.length > 0 ? (
        <DeckList title="Pick up where you left off" decks={continueDecks} showDue />
      ) : (
        <DeckList title="Recently studied" decks={pickRecentDecks(stats.per_deck)} showDue={false} />
      )}
      <UpgradeLink />
    </div>
  );
}
