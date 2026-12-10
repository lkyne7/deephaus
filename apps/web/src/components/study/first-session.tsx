"use client";

import Link from "next/link";
import { analytics } from "@/lib/analytics/client";
import { useEffect, useState } from "react";
import useSWR from "swr";
import {
  DEFAULT_ONBOARDING_MINUTES,
  ONBOARDING_EVENTS,
  newCardsForMinutes,
  type ExamListResponse,
  type NotificationSettingsDto,
  type StudyFinishResponse,
} from "@deephaus/shared";
import { formatExamLong, nearestActiveExam } from "@/components/exams/exam-helpers";
import { useExamDetail } from "@/components/exams/use-exams";
import { apiFetch } from "@/lib/api/fetch";
import { formatDateKey } from "@/lib/calendar-month";
import { cacheKeys } from "@/lib/client-cache/keys";
import { useAppShellUser } from "@/lib/client-cache/user-context";
import { enableThisDevice, thisDeviceState } from "@/lib/notifications/client";
import { newExamHref, setupExamDate } from "@/lib/onboarding/setup-exam";
import "./first-session.css";

const REMINDER_SETTINGS_KEY = "/api/notifications/settings";

/** Shown above the grades the first time an answer is revealed. */
export function FirstSessionCoach({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="first-coach" role="note">
      <p>
        <b>Did you get it before you looked?</b> Again if not, Good if you did. The times under each grade
        show when the card comes back.
      </p>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>
        Got it
      </button>
    </div>
  );
}

/** A minute of the day near now, on the half hour: when they studied today. */
function reminderMinuteNow(now = new Date()): number {
  return (Math.round((now.getHours() * 60 + now.getMinutes()) / 30) * 30) % 1440;
}

function minuteToTime(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function timeToMinute(value: string): number | null {
  const [h, m] = value.split(":").map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h! * 60 + m! : null;
}

function PlannedExam({ examId }: { examId: string }) {
  const { data } = useExamDetail(examId);
  if (!data) return null;
  const recall = Math.round(data.plan.projected.recall_at_exam * 100);
  return (
    <li>
      <i className="ri-calendar-check-line" aria-hidden />
      <span>
        <b>{data.exam.name}</b> on {formatExamLong(data.exam.exam_at, { timezone: data.exam.timezone })}. Studying
        most days, you&apos;re on course for about {recall}% recall on the day.
      </span>
    </li>
  );
}

/** The exam already planned, or the date given in setup with a way to plan for it. */
function ExamLine({ deckId }: { deckId: string | null }) {
  const { setup } = useAppShellUser();
  const { data: list } = useSWR<ExamListResponse>(cacheKeys.exams);
  if (!list) return null;
  const exam = nearestActiveExam(list.exams);
  if (exam) return <PlannedExam examId={exam.id} />;
  const date = setupExamDate(setup);
  if (!date) return null;
  return (
    <li>
      <i className="ri-calendar-event-line" aria-hidden />
      <span>
        <b>Your exam:</b> {formatDateKey(date, { month: "long", day: "numeric" })}. Dekki can time your reviews so
        you&apos;re ready on the day.{" "}
        <Link href={newExamHref({ deckId, date })}>Plan for it</Link>
      </span>
    </li>
  );
}

type ReminderState = "hidden" | "offer" | "saving" | "on" | "blocked";

function ReminderOffer() {
  const [state, setState] = useState<ReminderState>("hidden");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [time, setTime] = useState(() => minuteToTime(reminderMinuteNow()));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch(REMINDER_SETTINGS_KEY, { cache: "no-store" });
        if (!res.ok) return;
        const settings = (await res.json()) as NotificationSettingsDto;
        const device = await thisDeviceState(settings.web_push_public_key ?? null);
        if (cancelled) return;
        setPublicKey(settings.web_push_public_key ?? null);
        // Only offered where reminders can be turned on and aren't yet.
        if (device === "off") setState("offer");
      } catch {
        // No offer; Settings has reminders.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function turnOn() {
    setState("saving");
    setError(null);
    try {
      // First, while the click still counts for the browser's permission prompt.
      const device = await enableThisDevice(publicKey);
      analytics.capture(ONBOARDING_EVENTS.reminderOptIn, { result: device, platform: "web" });
      if (device !== "on") {
        setState(device === "blocked" ? "blocked" : "offer");
        return;
      }
      const minute = timeToMinute(time);
      const res = await apiFetch(REMINDER_SETTINGS_KEY, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, daily_reviews: true, ...(minute != null ? { daily_time: minute } : {}) }),
      });
      // Said to be on, they would come at the default time, or not at all.
      if (!res.ok) throw new Error("Your reminder time could not be saved. Try again.");
      setState("on");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reminders could not be turned on.");
      setState("offer");
    }
  }

  if (state === "hidden") return null;
  if (state === "on") {
    return (
      <div className="first-reminder" data-state="on">
        <i className="ri-notification-3-line" aria-hidden />
        <span>Reminders are on. Change the time any time in Settings.</span>
      </div>
    );
  }
  if (state === "blocked") {
    return (
      <div className="first-reminder" data-state="blocked">
        <i className="ri-notification-off-line" aria-hidden />
        <span>This browser is blocking notifications. Allow them in its site settings to get reminders.</span>
      </div>
    );
  }
  return (
    <div className="first-reminder">
      <i className="ri-notification-3-line" aria-hidden />
      <div className="first-reminder-body">
        <b>Want a nudge each day?</b>
        <span>A reminder when cards are due. Coming back tomorrow is what makes this stick.</span>
        <div className="first-reminder-row">
          <label>
            At
            <input type="time" value={time} step={1800} onChange={(event) => setTime(event.target.value)} />
          </label>
          <button type="button" className="btn btn-primary btn-sm" disabled={state === "saving"} onClick={() => void turnOn()}>
            {state === "saving" ? "Turning on…" : "Remind me"}
          </button>
        </div>
        {error ? <span className="first-reminder-error">{error}</span> : null}
      </div>
    </div>
  );
}

/**
 * The end of the first session: what tomorrow looks like and what the daily
 * plan is, with the reminder offered now that there is something to come back to.
 */
export function FirstSessionFinish({
  deckId,
  studiedDeckId,
  reviewed,
  canKeepGoing,
  onKeepGoing,
}: {
  /** The deck studied, or null for a session across every deck. */
  deckId: string | null;
  /** A deck from this session, to start an exam with. */
  studiedDeckId: string | null;
  reviewed: number;
  canKeepGoing: boolean;
  onKeepGoing: () => void;
}) {
  const { setup } = useAppShellUser();
  const minutes = setup?.daily_minutes ?? DEFAULT_ONBOARDING_MINUTES;
  const [tomorrow, setTomorrow] = useState<number | null>(null);
  /** The deck's own new-card limit, which Settings may have changed since setup. */
  const [newLimit, setNewLimit] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiFetch("/api/study/finish", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<StudyFinishResponse>) : null))
      .then((finish) => {
        const decks = (finish?.decks ?? []).filter((deck) => (deckId ? deck.id === deckId : !deck.paused));
        if (cancelled || decks.length === 0) return;
        setTomorrow(decks.reduce((sum, deck) => sum + deck.tomorrow, 0));
        // Each deck has its own limit, so across several there is no one number to show.
        if (decks.length === 1) setNewLimit(decks[0]!.new_limit);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [deckId]);

  return (
    <div className="first-finish">
      <span className="first-badge">First session done</span>
      <h1>
        {reviewed} {reviewed === 1 ? "card" : "cards"} in. That&apos;s the habit started.
      </h1>
      <ul className="first-plan">
        {tomorrow != null ? (
          <li>
            <i className="ri-sun-line" aria-hidden />
            <span>
              {tomorrow > 0 ? (
                <>
                  <b>Tomorrow:</b> about {tomorrow} {tomorrow === 1 ? "card" : "cards"}.
                </>
              ) : (
                <>
                  <b>Tomorrow:</b> nothing due yet. Today&apos;s cards come back over the next few days.
                </>
              )}
            </span>
          </li>
        ) : null}
        <li>
          <i className="ri-timer-line" aria-hidden />
          <span>
            <b>Each day:</b> {newLimit ?? newCardsForMinutes(minutes)} new cards and the reviews they
            bring, planned to fit about {minutes} min. Change it any time in Settings.
          </span>
        </li>
        <ExamLine deckId={studiedDeckId} />
      </ul>
      <ReminderOffer />
      <div className="first-finish-actions">
        <Link href="/dashboard" className="btn btn-primary">
          Done for today
        </Link>
        {canKeepGoing ? (
          <button type="button" className="btn btn-secondary" onClick={onKeepGoing}>
            Keep going
          </button>
        ) : null}
      </div>
    </div>
  );
}
