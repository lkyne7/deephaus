"use client";

import { analytics } from "@/lib/analytics/client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_ONBOARDING_MINUTES,
  ONBOARDING_EVENTS,
  ONBOARDING_GOALS,
  ONBOARDING_MINUTE_OPTIONS,
  goalHasDate,
  targetExamSchema,
  TARGET_EXAM_OPTIONS,
  newCardsForMinutes,
  workloadRamp,
} from "@deephaus/shared";
import { BrandMark } from "@/components/brand-mark";
import { CardStackIllustration } from "@/components/onboarding/card-stack-illustration";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { ThemeToggle } from "@/components/theme-provider";
import { DatePicker } from "@/components/ui/date-picker";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { addDays, localDateKey } from "@/lib/calendar-month";
import { clearAccountCaches } from "@/lib/auth/sign-out-cleanup";
import { releaseThisDeviceBeforeSignOut } from "@/lib/notifications/client";
import { teardownPowerSync, waitForPowerSyncUploads } from "@/lib/offline/db";
import { completeOnboardingAction } from "@/lib/onboarding/actions";
import { isOnboardingCompleted } from "@/lib/onboarding/metadata";
import {
  AFTER_SETUP_PATH,
  ONBOARDING_OPTIONAL_STEPS,
  ONBOARDING_STEPS,
  ONBOARDING_TRACKED_STEPS,
  type OnboardingPreferences,
  type OnboardingStepId,
} from "@/lib/onboarding/types";
import { clearReviewQueueCache } from "@/lib/study/review-cache";
import { createClient } from "@/lib/supabase/client";
import "./onboarding.css";

const GOAL_ICONS: Record<OnboardingPreferences["goal"], string> = {
  exam: "ri-graduation-cap-line",
  cert: "ri-medal-line",
  school: "ri-book-open-line",
  lang: "ri-translate-2",
  hobby: "ri-compass-3-line",
  curious: "ri-sparkling-line",
};

const DEFAULT_PREFERENCES: OnboardingPreferences = {
  goal: "exam",
  minutes: DEFAULT_ONBOARDING_MINUTES,
  examDate: null,
  targetExam: null,
};

function progressFor(step: OnboardingStepId) {
  if (!ONBOARDING_TRACKED_STEPS.includes(step)) return null;
  return { i: ONBOARDING_TRACKED_STEPS.indexOf(step) + 1, n: ONBOARDING_TRACKED_STEPS.length };
}

/** Tomorrow as YYYY-MM-DD in this browser's zone: the earliest exam date accepted. */
function tomorrowDate(): string {
  return addDays(localDateKey(new Date()), 1);
}

type OnboardingFlowProps = {
  initialStep?: number;
  /** Dev preview: nothing is saved and finishing goes nowhere. */
  previewMode?: boolean;
};

export function OnboardingFlow({ initialStep = 0, previewMode = false }: OnboardingFlowProps = {}) {
  const router = useRouter();
  const [stepIndex, setStepIndex] = useState(initialStep);
  const [prefs, setPrefs] = useState<OnboardingPreferences>(DEFAULT_PREFERENCES);
  const [unsureOfDate, setUnsureOfDate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const step = ONBOARDING_STEPS[stepIndex]!;
  const progress = progressFor(step);
  const dated = goalHasDate(prefs.goal);

  useEffect(() => {
    analytics.capture(ONBOARDING_EVENTS.stepViewed, { step, platform: "web" });
  }, [step]);

  const go = useCallback((delta: number) => {
    setStepIndex((i) => Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, i + delta)));
    setError(null);
  }, []);

  async function finish(answers: OnboardingPreferences) {
    setBusy(true);
    setError(null);
    const saved: OnboardingPreferences = {
      ...answers,
      examDate: goalHasDate(answers.goal) && !unsureOfDate ? answers.examDate : null,
    };

    if (previewMode) {
      router.push(AFTER_SETUP_PATH);
      return;
    }

    try {
      const result = await completeOnboardingAction(saved);
      if (result.error) {
        setError(result.error);
        setBusy(false);
        return;
      }

      const supabase = createClient();
      const { error: refreshError } = await supabase.auth.refreshSession();
      if (refreshError) {
        setError("Setup was saved, but your session could not be refreshed. Please try again.");
        setBusy(false);
        return;
      }

      const {
        data: { user },
        error: userError,
      } = await supabase.auth.getUser();
      if (userError || !isOnboardingCompleted(user)) {
        setError("Setup was saved, but your account has not refreshed yet. Please try again.");
        setBusy(false);
        return;
      }

      analytics.capture(ONBOARDING_EVENTS.completed, {
        platform: "web",
        goal: saved.goal,
        minutes: saved.minutes,
        has_exam_date: saved.examDate != null,
      });
      // A page load, so the app layout sees the refreshed account.
      window.location.assign(AFTER_SETUP_PATH);
    } catch {
      setError("Could not finish setup. Please try again.");
      setBusy(false);
    }
  }

  function answer(next: OnboardingStepId) {
    if (step === "goal") {
      analytics.capture(ONBOARDING_EVENTS.answered, {
        step,
        goal: prefs.goal,
        has_exam_date: dated && !unsureOfDate && prefs.examDate != null,
        platform: "web",
      });
    }
    if (next === "minutes") go(1);
  }

  function skip() {
    analytics.capture(ONBOARDING_EVENTS.skipped, { step, platform: "web" });
    if (step === "minutes") {
      void finish({ ...prefs, minutes: DEFAULT_ONBOARDING_MINUTES });
    } else {
      go(1);
    }
  }

  async function signInToDifferentAccount() {
    setBusy(true);
    setError(null);
    try {
      const uploadsFinished = await waitForPowerSyncUploads();
      if (
        !uploadsFinished &&
        !window.confirm(
          "Your offline changes could not finish syncing. Switch accounts anyway and discard those unsynced changes?",
        )
      ) {
        setBusy(false);
        return;
      }
      // While still signed in: the server only removes a device for its owner.
      await releaseThisDeviceBeforeSignOut();
      // This browser only: the default scope signs out every device.
      const { error: signOutError } = await createClient().auth.signOut({ scope: "local" });
      if (signOutError) {
        setError(signOutError.message);
        setBusy(false);
        return;
      }
      clearReviewQueueCache();
      await teardownPowerSync();
      await clearAccountCaches();
      window.location.href = "/login";
      router.refresh();
    } catch {
      setError("Could not sign out. Please try again.");
      setBusy(false);
    }
  }

  const perDay = newCardsForMinutes(prefs.minutes);
  const ramp = workloadRamp(prefs.minutes);
  const dateMissing = dated && !unsureOfDate && !prefs.examDate;

  return (
    <div className="onboarding-root">
      <header className="onboarding-topbar">
        {stepIndex > 0 ? (
          <button type="button" className="onboarding-iconbtn" onClick={() => go(-1)} aria-label="Back">
            <i className="ri-arrow-left-line" />
          </button>
        ) : (
          <span style={{ width: 32 }} />
        )}

        <BrandMark size={24} title={null} />

        <div className="dh-spacer" />

        {progress ? (
          <div className="onboarding-progress">
            <span className="label">
              Step {progress.i} of {progress.n}
            </span>
            <div className="dh-meter onboarding-progress-meter">
              <span style={{ width: `${(progress.i / progress.n) * 100}%` }} />
            </div>
          </div>
        ) : null}

        {ONBOARDING_OPTIONAL_STEPS.has(step) ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={skip}>
            Skip
          </button>
        ) : null}

        <ThemeToggle />
      </header>

      <div className="onboarding-screens">
        {step === "welcome" && (
          <div className="onboarding-screen">
            <div className="onboarding-col center">
              <div className="onboarding-scene">
                <ScenePhoto name="morning" />
                <CardStackIllustration />
              </div>
              <div style={{ marginBottom: 10 }}>
                <span className="onboarding-badge">Welcome to Dekki</span>
              </div>
              <h1 className="onboarding-h1 big">
                Learn more,
                <br />
                study less.
              </h1>
              <p className="onboarding-lead" style={{ maxWidth: 410 }}>
                Dekki turns what you&apos;re studying into flashcards, then brings each one back right
                before you&apos;d forget it. Two quick questions and you&apos;ll be on your first cards.
              </p>
              <div style={{ marginTop: 32, width: "100%", display: "flex", flexDirection: "column", gap: 12 }}>
                <button type="button" className="onboarding-btn onboarding-btn-primary" onClick={() => go(1)}>
                  Get started
                </button>
                <button
                  type="button"
                  className="onboarding-txtbtn"
                  disabled={busy}
                  onClick={() => void signInToDifferentAccount()}
                >
                  Sign in to a different account
                </button>
                {error ? <div className="notice notice-error">{error}</div> : null}
              </div>
            </div>
          </div>
        )}

        {step === "goal" && (
          <div className="onboarding-screen">
            <div className="onboarding-col wide">
              <h1 className="onboarding-h1">What are you studying for?</h1>
              <p className="onboarding-lead">We&apos;ll fit the plan to it.</p>
              <div className="onboarding-grid2" role="radiogroup" aria-label="Goal" style={{ marginTop: 26 }}>
                {ONBOARDING_GOALS.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    role="radio"
                    aria-checked={prefs.goal === g.id}
                    className="onboarding-opt-card"
                    data-selected={prefs.goal === g.id}
                    onClick={() => setPrefs((p) => ({ ...p, goal: g.id }))}
                  >
                    <i className={GOAL_ICONS[g.id]} aria-hidden />
                    <span>
                      <span className="title">{g.label}</span>
                      <span className="hint">{g.hint}</span>
                    </span>
                  </button>
                ))}
              </div>
              {dated ? (
                <div className="onboarding-date-row">
                  <div className="onboarding-date-label">
                    When is it?
                    <span>Dekki plans each day so you peak on the day.</span>
                  </div>
                  <DatePicker
                    aria-label="Exam date"
                    min={tomorrowDate()}
                    value={prefs.examDate}
                    disabled={unsureOfDate}
                    onChange={(examDate) => setPrefs((p) => ({ ...p, examDate }))}
                  />
                  <label className="onboarding-date-unsure">
                    <input
                      type="checkbox"
                      checked={unsureOfDate}
                      onChange={(e) => setUnsureOfDate(e.target.checked)}
                    />
                    Not sure yet
                  </label>
                </div>
              ) : null}
              {prefs.goal === "exam" ? (
                <div className="onboarding-date-row">
                  <label className="onboarding-date-label" htmlFor="onboarding-target-exam">
                    Which exam is it?
                    <span>Dekki writes medical and health-sciences cards the way your exam asks them.</span>
                  </label>
                  <UntitledMenuSelect
                    id="onboarding-target-exam"
                    className="onboarding-exam-select"
                    aria-label="Which exam"
                    value={prefs.targetExam ?? ""}
                    options={[...TARGET_EXAM_OPTIONS, { value: "", label: "Something else" }]}
                    onChange={(value) =>
                      setPrefs((p) => ({ ...p, targetExam: targetExamSchema.safeParse(value).data ?? null }))
                    }
                    align="end"
                  />
                </div>
              ) : null}
              <button
                type="button"
                className="onboarding-btn onboarding-btn-primary"
                style={{ marginTop: 22 }}
                disabled={dateMissing}
                onClick={() => answer("minutes")}
              >
                Continue
              </button>
              {dateMissing ? (
                <p className="onboarding-foot-hint">Pick a date, or tick Not sure yet.</p>
              ) : null}
            </div>
          </div>
        )}

        {step === "minutes" && (
          <div className="onboarding-screen">
            <div className="onboarding-col wide">
              <h1 className="onboarding-h1">How much time most days?</h1>
              <p className="onboarding-lead">
                {dated && !unsureOfDate && prefs.examDate
                  ? "Your exam plan fits into this time each day."
                  : "Pick what you can keep up. You can change it any time."}
              </p>
              <div className="onboarding-minutes-grid" role="radiogroup" aria-label="Minutes a day">
                {ONBOARDING_MINUTE_OPTIONS.map((minutes) => (
                  <button
                    key={minutes}
                    type="button"
                    role="radio"
                    aria-checked={prefs.minutes === minutes}
                    aria-label={`${minutes} minutes`}
                    className="onboarding-opt-card onboarding-minutes-opt"
                    data-selected={prefs.minutes === minutes}
                    onClick={() => setPrefs((p) => ({ ...p, minutes }))}
                  >
                    <b>{minutes}</b>
                    <span>min</span>
                  </button>
                ))}
              </div>
              <div className="onboarding-ramp">
                <div className="onboarding-ramp-head">
                  <b>{perDay} new cards a day</b>
                  <span>and the reviews they bring</span>
                </div>
                {ramp.map((row) => (
                  <div key={row.id} className="onboarding-ramp-row">
                    <span className="when">{row.label}</span>
                    <span className="bar" aria-hidden>
                      <span style={{ width: `${Math.round(row.share * 100)}%` }} />
                    </span>
                    <span className="mins">~{row.minutes} min</span>
                  </div>
                ))}
                <p className="onboarding-ramp-note">
                  Reviews build up as you learn, then level off. New cards are set so the busy days
                  months from now still fit. Change it any time in Settings.
                </p>
              </div>
              <button
                type="button"
                className="onboarding-btn onboarding-btn-primary"
                style={{ marginTop: 18 }}
                disabled={busy}
                onClick={() => {
                  analytics.capture(ONBOARDING_EVENTS.answered, {
                    step,
                    minutes: prefs.minutes,
                    new_per_day: perDay,
                    platform: "web",
                  });
                  void finish(prefs);
                }}
              >
                {busy ? "Saving…" : "Continue"}
              </button>
              {error ? (
                <div className="notice notice-error" style={{ marginTop: 12 }}>
                  {error}
                </div>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
