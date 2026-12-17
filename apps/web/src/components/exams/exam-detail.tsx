"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import type { ExamDeckBreakdownDto, ExamDetailDto, ExamSummaryDto } from "@deephaus/shared";
import { AnimatedModal } from "@/components/motion/animated-modal";
import { ExamCurve } from "./exam-curve";
import { ExamForm } from "./exam-form";
import {
  blanksNote,
  cardsLabel,
  curveChoices,
  formatExamLong,
  heavyPlanNote,
  isCramExam,
  nextSessionLabel,
  percentLabel,
  recallPercent,
  stagePillLabel,
  studyNowLabel,
  timeLeftLabel,
  trackSummary,
} from "./exam-helpers";
import { ExamPlanCalendar } from "./exam-plan-calendar";
import { ExamReminderPrompt } from "./exam-reminder-prompt";
import { ExamDetailSkeleton } from "./exam-skeletons";
import { deleteExam, runExamAction, updateExam, useExamDetail } from "./use-exams";
import "./exams.css";
import { deckHref } from "@/lib/decks/deck-link";

type Busy = "archive" | "unarchive" | "suspend_cards" | "delete" | "cap" | "score";
type Confirm = "delete" | "suspend_cards";

export function ExamDetail({
  examId,
  editing = false,
}: {
  examId: string;
  /** The page was opened at `?edit=1`: the edit form, with a link of its own. */
  editing?: boolean;
}) {
  const router = useRouter();
  const { data, error, isLoading, mutate: reload } = useExamDetail(examId);
  // Edit is part of the address, so Back leaves it and a refresh keeps it.
  // Leaving goes back over our own step when there is one; a form opened
  // from a link or a refresh has none, so it is replaced instead.
  const openedEdit = useRef(false);
  const openEdit = () => {
    openedEdit.current = true;
    router.push(`/exams/${examId}?edit=1`);
  };
  const closeEdit = () => {
    if (openedEdit.current) {
      openedEdit.current = false;
      router.back();
    } else {
      router.replace(`/exams/${examId}`);
    }
  };
  const [busy, setBusy] = useState<Busy | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Deleting empties the cache before the list takes over; keep the page quiet meanwhile.
  const [leaving, setLeaving] = useState(false);

  async function run(kind: Busy, work: () => Promise<unknown>) {
    setBusy(kind);
    setActionError(null);
    try {
      await work();
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Could not update the exam.");
    } finally {
      setBusy(null);
    }
  }

  if (editing && data) {
    return (
      <ExamForm
        exam={data.exam}
        // The decks' names are already here, so their chips need not wait for the picker's list.
        deckNames={new Map(data.decks.flatMap((deck) => (deck.name ? [[deck.project_id, deck.name]] : [])))}
        onDone={closeEdit}
      />
    );
  }

  return (
    <div className="dh-page dh-page--narrow">
      {leaving || (isLoading && !data) ? (
        <ExamDetailSkeleton />
      ) : !data ? (
        <div className="dh-empty">
          <h2>Couldn&apos;t load this exam</h2>
          <p>
            {error instanceof Error && error.message !== "Exam not found"
              ? error.message
              : "This exam doesn't exist. It may have been deleted."}
          </p>
          <div className="exam-dialog-actions">
            <Link href="/exams" className="btn btn-secondary btn-sm">
              Back to Exams
            </Link>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>
              Try again
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="dh-crumb">
            <Link href="/exams">Exams</Link>
            <i className="ri-arrow-right-s-line" aria-hidden />
          </div>
          <ExamHeader
            exam={data.exam}
            stage={data.snapshot.stage}
            busy={busy}
            onEdit={openEdit}
            // Archiving is undone with one click on Unarchive, so it does not ask first.
            onArchive={() => void run("archive", () => runExamAction(examId, "archive"))}
            onUnarchive={() => void run("unarchive", () => runExamAction(examId, "unarchive"))}
            onDelete={() => setConfirm("delete")}
          />
          {actionError ? <p className="exam-field-error exam-detail-error" role="alert">{actionError}</p> : null}
          <ExamBody
            detail={data}
            busy={busy}
            onSelectCap={(minutes) =>
              void run("cap", () => updateExam(examId, { daily_minutes_cap: minutes }))
            }
            onSaveScore={(score) => run("score", () => updateExam(examId, { result_score: score }))}
            onArchive={() => void run("archive", () => runExamAction(examId, "archive"))}
            onSuspend={() => setConfirm("suspend_cards")}
          />

          {confirm === "delete" ? (
            <ConfirmDialog
              title="Delete this exam?"
              body="The exam and its plan are removed. Your cards and their review history stay as they are. This can't be undone."
              action="Delete"
              danger
              onClose={() => setConfirm(null)}
              onConfirm={() =>
                void run("delete", async () => {
                  setLeaving(true);
                  try {
                    await deleteExam(examId);
                  } catch (caught) {
                    setLeaving(false);
                    throw caught;
                  }
                  router.push("/exams");
                })
              }
            />
          ) : null}
          {confirm === "suspend_cards" ? (
            <ConfirmDialog
              title="Let these cards go?"
              body={`${
                data.snapshot.total === 1
                  ? "The 1 card this exam covers is suspended and stops"
                  : `All ${data.snapshot.total.toLocaleString()} cards this exam covers are suspended and stop`
              } coming up for review, and the exam is archived. You can unsuspend cards one at a time in Cards.`}
              action="Let them go"
              onClose={() => setConfirm(null)}
              onConfirm={() => void run("suspend_cards", () => runExamAction(examId, "suspend_cards"))}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

function ExamHeader({
  exam,
  stage,
  busy,
  onEdit,
  onArchive,
  onUnarchive,
  onDelete,
}: {
  exam: ExamSummaryDto;
  stage: ExamDetailDto["snapshot"]["stage"];
  busy: Busy | null;
  onEdit: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
}) {
  const archived = exam.status === "archived";
  const active = exam.status === "active";
  const stagePill = stagePillLabel(stage);
  return (
    <>
      <div className="dh-page-head exam-detail-head">
        <h1 className="dh-title">{exam.name}</h1>
        {archived ? (
          <span className="dh-pill dh-pill--outline">Archived</span>
        ) : stagePill ? (
          <span className={active ? "dh-pill dh-pill--accent" : "dh-pill"}>
            {active ? <span className="exam-dot" aria-hidden /> : null}
            {stagePill}
          </span>
        ) : null}
        {active && isCramExam(exam.exam_at) ? <span className="dh-pill exam-pill--cram">Cram</span> : null}
        <span className="dh-spacer" />
        {archived ? (
          <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={onUnarchive}>
            {busy === "unarchive" ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            Unarchive
          </button>
        ) : null}
        <ExamMenu
          archived={archived}
          disabled={busy !== null}
          onEdit={onEdit}
          onArchive={onArchive}
          onDelete={onDelete}
        />
      </div>
      <p className="exam-detail-when">
        {[
          formatExamLong(exam.exam_at, { timezone: exam.timezone, hasTime: exam.has_time }),
          active ? timeLeftLabel(exam.exam_at, { timezone: exam.timezone, hasTime: exam.has_time }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
    </>
  );
}

function ExamMenu({
  archived,
  disabled,
  onEdit,
  onArchive,
  onDelete,
}: {
  archived: boolean;
  disabled: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const rows = () =>
      [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])].filter(
        (row) => !row.disabled,
      );
    // Keyboard users land on the first action, as in a native menu.
    rows()[0]?.focus();
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === "Tab") {
        setOpen(false);
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const list = rows();
        if (list.length === 0) return;
        event.preventDefault();
        const at = list.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        list[(at + step + list.length) % list.length]?.focus();
      }
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // An archived exam has its own Unarchive button beside this menu.
  const items: Array<{ label: string; icon: string; danger?: boolean; run: () => void }> = [
    { label: "Edit", icon: "ri-pencil-line", run: onEdit },
    ...(archived ? [] : [{ label: "Archive", icon: "ri-archive-line", run: onArchive }]),
    { label: "Delete", icon: "ri-delete-bin-line", danger: true, run: onDelete },
  ];

  return (
    <div ref={rootRef} className="exam-menu-root">
      <button
        ref={triggerRef}
        type="button"
        className="exam-icon-btn"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <i className="ri-more-line" aria-hidden />
      </button>
      {open ? (
        <div ref={menuRef} className="exam-menu" role="menu" aria-label="Exam actions">
          {items.map((item) => (
            <div key={item.label}>
              {item.danger ? <div className="dh-menu-sep" /> : null}
              <button
                type="button"
                role="menuitem"
                className={item.danger ? "dh-menu-row dh-menu-row--danger" : "dh-menu-row"}
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  item.run();
                }}
              >
                <i className={item.icon} aria-hidden />
                {item.label}
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ExamBody({
  detail,
  busy,
  onSelectCap,
  onSaveScore,
  onArchive,
  onSuspend,
}: {
  detail: ExamDetailDto;
  busy: Busy | null;
  onSelectCap: (minutes: number | null) => void;
  onSaveScore: (score: number | null) => Promise<void>;
  onArchive: () => void;
  onSuspend: () => void;
}) {
  const { exam, snapshot, plan, decks } = detail;
  const active = exam.status === "active";
  const over = snapshot.stage === "done";
  const [showCurve, setShowCurve] = useState(false);

  if (over) {
    return (
      <>
        <section className="dh-surface exam-hero">
          <div className="exam-hero__numbers">
            <HeroNumber
              value={percentLabel(snapshot.total > 0 ? snapshot.recall_now : null)}
              label="Predicted at the exam"
              title="What your cards' memory predicted you would recall when the exam began"
            />
            <HeroNumber
              value={exam.result_score === null ? "—" : `${Math.round(exam.result_score)}%`}
              label="Your score"
            />
            <div className="exam-hero__copy">
              <div className="exam-hero__headline">This exam is over</div>
              <div className="exam-muted">
                {cardsLabel(snapshot.total)} · target {percentLabel(exam.target_recall)}
              </div>
            </div>
          </div>
        </section>
        {exam.status === "completed" ? (
          <ExamOutcome
            exam={exam}
            busy={busy}
            onSaveScore={onSaveScore}
            onArchive={onArchive}
            onSuspend={onSuspend}
          />
        ) : null}
        <DeckStanding decks={decks} target={exam.target_recall} over />
      </>
    );
  }

  const singleDay = plan.days.length <= 1;
  const track = trackSummary({
    onTrack: plan.on_track,
    projected: plan.projected.recall_at_exam,
    target: exam.target_recall,
    cap: exam.daily_minutes_cap,
    typicalMinutes: plan.needed.typical_minutes,
    peakMinutes: plan.needed.peak_minutes,
    uncapped: plan.curve.find((point) => point.minutes_per_day === null)?.recall_at_exam ?? null,
    singleDay,
  });
  const empty = snapshot.total === 0;
  const archived = exam.status === "archived";
  const target = percentLabel(exam.target_recall);
  const choices = curveChoices(
    plan.curve,
    exam.daily_minutes_cap,
    plan.projected.recall_at_exam,
    exam.target_recall,
  );
  // Every daily time reaching the same score: the list has nothing to choose between.
  const flatCurve =
    exam.daily_minutes_cap === null &&
    choices.length > 1 &&
    new Set(choices.map((choice) => recallPercent(choice.recall))).size === 1;

  // One answer first: where the plan ends up against the target, then today's job.
  const headline = empty
    ? "No cards match this exam yet"
    : archived
      ? "This exam is archived"
      : track.onTrack
        ? `On track for your ${target} target`
        : `Below your ${target} target`;
  const detailText = empty
    ? "Cards added to the decks, sources or tags it covers join the exam."
    : archived
      ? "Unarchive it to plan and study for it again."
      : track.detail;
  const heavy =
    !empty && !archived && track.onTrack && exam.daily_minutes_cap === null
      ? heavyPlanNote({
          typicalMinutes: plan.needed.typical_minutes,
          peakMinutes: plan.needed.peak_minutes,
          singleDay,
        })
      : null;
  const blanks = blanksNote(snapshot);

  return (
    <>
      <section className="dh-surface exam-hero" aria-label="Where you're heading">
        <div className="exam-hero__numbers">
          {archived ? (
            <HeroNumber
              value={percentLabel(empty ? null : snapshot.recall_now)}
              label="If the exam were now"
              title="What you would recall if you sat the exam this minute"
            />
          ) : (
            <HeroNumber
              value={percentLabel(empty ? null : plan.projected.recall_at_exam)}
              label="Expected at the exam"
              title="Where you will be at the exam if you follow the plan"
            />
          )}
          <div className="exam-hero__copy">
            <div className="exam-hero__headline">{headline}</div>
            <div className="exam-muted">{detailText}</div>
            {/* The headline already names the target of a planned exam. */}
            <div className="exam-muted exam-hero__target">
              {!archived && !empty ? (
                <span title="What you would recall if you sat the exam this minute">
                  {percentLabel(snapshot.recall_now)} if the exam were now
                </span>
              ) : (
                <>Target {target}</>
              )}
            </div>
          </div>
        </div>
        {heavy ? (
          <div className="dh-note exam-hero__note" role="status">
            <i className="ri-time-line" aria-hidden />
            <span>{heavy}</span>
          </div>
        ) : null}
        {active && !empty ? (
          <div className="exam-hero__today" aria-label="Study session">
            <div className="exam-session__text">
              <div className="exam-session__title">
                {exam.ready_now > 0 ? "Ready to study" : "Done for now"}
              </div>
              <div className="exam-session__meta">
                {exam.ready_now > 0
                  ? studyNowLabel(exam)
                  : (nextSessionLabel(exam) ?? "Nothing more is needed right now.")}
              </div>
            </div>
            {exam.ready_now > 0 ? (
              <Link href={`/exams/${exam.id}/study`} className="btn btn-primary">
                Study now
              </Link>
            ) : null}
          </div>
        ) : null}
      </section>

      {active ? <ExamReminderPrompt /> : null}

      <section className="dh-surface exam-stats" aria-label="Where the cards stand">
        <Stat value={snapshot.total.toLocaleString()} label="Cards" />
        <Stat value={snapshot.locked_in.toLocaleString()} label="At target" />
        <Stat
          value={snapshot.at_risk.toLocaleString()}
          label="Need review"
          title="Studied cards that would slip below your target without another review before the exam"
        />
        <Stat value={snapshot.unseen.toLocaleString()} label="Not yet seen" />
      </section>
      {blanks ? <p className="exam-field-hint exam-stats__note">{blanks}</p> : null}

      {active && !empty ? (
        <>
          <h2 className="dh-section-label">Daily time and score</h2>
          {flatCurve && !showCurve ? (
            <section className="dh-surface exam-panel exam-curve-flat">
              <p>
                Any {singleDay ? "time limit" : "daily time"} reaches{" "}
                {recallPercent(choices[0].recall)}%, so the plan needs no limit.
              </p>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowCurve(true)}>
                Set a daily limit
              </button>
            </section>
          ) : (
            <section className="dh-surface exam-panel">
              <ExamCurve
                choices={choices}
                target={exam.target_recall}
                singleDay={singleDay}
                onSelect={onSelectCap}
                disabled={busy !== null}
                dimmed={busy === "cap"}
              />
            </section>
          )}

          <h2 className="dh-section-label">Day by day</h2>
          <ExamPlanCalendar days={plan.days} examAt={exam.exam_at} timezone={exam.timezone} />
        </>
      ) : null}

      <DeckStanding decks={decks} target={exam.target_recall} />
    </>
  );
}

function HeroNumber({ value, label, title }: { value: string; label: string; title?: string }) {
  return (
    <div title={title}>
      <div className="exam-hero-num">{value}</div>
      <div className="exam-muted exam-hero__label">{label}</div>
    </div>
  );
}

function Stat({ value, label, title }: { value: string; label: string; title?: string }) {
  return (
    <div title={title}>
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

/** Per-deck standing, weakest deck first (the order the planner returns). */
/**
 * The recall column is where each deck would be on exam day with no more
 * study, which is far below the plan's own figure at the top of the page
 * while cards are unseen. It says so, so the two numbers don't read as a
 * contradiction. Once the exam is over there is only one figure.
 */
function DeckStanding({
  decks,
  target,
  over = false,
}: {
  decks: ExamDeckBreakdownDto[];
  target: number;
  over?: boolean;
}) {
  const keyId = useId();
  if (decks.length === 0) return null;
  const recallHeading = over ? "Recall at the exam" : "If you stopped now";
  return (
    <>
      <h2 className="dh-section-label">Where you stand</h2>
      <section
        className="dh-surface exam-decks"
        role="table"
        aria-label="Where you stand, by deck"
        aria-describedby={keyId}
      >
        <div className="exam-deck exam-deck--head" role="row">
          <span role="columnheader">Deck</span>
          <span role="columnheader">{recallHeading}</span>
          <span role="columnheader">Not yet seen</span>
          <span role="columnheader">Need review</span>
        </div>
        {decks.map((deck) => {
          const recall = recallPercent(deck.recall_at_exam) ?? 0;
          // Nothing studied yet: a 0% bar reads as failing, when the deck simply hasn't started.
          const notStarted = deck.total > 0 && deck.unseen >= deck.total;
          return (
            <div key={deck.project_id} className="exam-deck" role="row">
              <span className="exam-deck__main" role="cell">
                <Link href={deckHref(deck.project_id)} className="exam-deck__name">
                  {deck.name ?? "Untitled deck"}
                </Link>
                <span className="exam-deck__sub">{cardsLabel(deck.total)}</span>
              </span>
              <span className="exam-deck__recall" role="cell">
                {notStarted ? (
                  <span className="exam-deck__fresh">Not started</span>
                ) : (
                  <>
                    <span className="dh-meter" aria-hidden>
                      <span style={{ width: `${recall}%` }} />
                    </span>
                    <b>{recall}%</b>
                  </>
                )}
              </span>
              <span className="exam-deck__count" role="cell">{deck.unseen.toLocaleString()}</span>
              <span className="exam-deck__count" role="cell">{deck.at_risk.toLocaleString()}</span>
            </div>
          );
        })}
      </section>
      <p id={keyId} className="exam-field-hint exam-decks__key">
        {over
          ? "Recall at the exam is the share of each deck your cards predicted you would remember when the exam began."
          : "If you stopped now is the share of each deck you would remember on exam day with no more study; following the plan raises it."}{" "}
        Need review counts studied cards that would slip below your {percentLabel(target)} target
        without another review. Cards not yet seen are counted on their own.
      </p>
    </>
  );
}

function ExamOutcome({
  exam,
  busy,
  onSaveScore,
  onArchive,
  onSuspend,
}: {
  exam: ExamSummaryDto;
  busy: Busy | null;
  onSaveScore: (score: number | null) => Promise<void>;
  onArchive: () => void;
  onSuspend: () => void;
}) {
  const inputId = useId();
  const saved = exam.result_score === null ? "" : String(Math.round(exam.result_score));
  const [score, setScore] = useState(saved);
  const [invalid, setInvalid] = useState(false);

  function save() {
    const trimmed = score.trim();
    const value = trimmed === "" ? null : Number(trimmed);
    if (value !== null && !(Number.isFinite(value) && value >= 0 && value <= 100)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void onSaveScore(value);
  }

  return (
    <section className="dh-surface exam-outcome" aria-label="After the exam">
      <h2>How did it go?</h2>
      <div className="exam-outcome__score">
        <label htmlFor={inputId}>Your score, 0 to 100</label>
        <input
          id={inputId}
          className="input"
          type="text"
          inputMode="numeric"
          value={score}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "" || /^\d{1,3}$/.test(next)) setScore(next);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") save();
          }}
        />
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy !== null || score.trim() === saved}
          onClick={save}
        >
          {busy === "score" ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
          Save
        </button>
      </div>
      {invalid ? (
        <p className="exam-field-error" role="alert">Enter a score from 0 to 100.</p>
      ) : (
        <p className="exam-field-hint">
          Your score is kept with the exam, next to what your cards predicted.
        </p>
      )}

      <div className="exam-outcome__choices">
        <div className="exam-choice">
          <h3>Keep studying these cards</h3>
          <p>They stay on their long-term schedule. Archive the exam to move it out of the way.</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={onArchive}>
            {busy === "archive" ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            Archive exam
          </button>
        </div>
        <div className="exam-choice">
          <h3>Let these cards go</h3>
          <p>Every card this exam covers is suspended, and the exam is archived.</p>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={onSuspend}>
            {busy === "suspend_cards" ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
            Let them go
          </button>
        </div>
      </div>
    </section>
  );
}

function ConfirmDialog({
  title,
  body,
  action,
  danger = false,
  onClose,
  onConfirm,
}: {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <AnimatedModal title={title} onClose={onClose} maxWidth={420} closeOnEscape>
      <p className="exam-dialog-copy">{body}</p>
      <div className="exam-dialog-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={danger ? "btn btn-danger" : "btn btn-primary"}
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {action}
        </button>
      </div>
    </AnimatedModal>
  );
}
