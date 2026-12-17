"use client";

import { useMemo, useState } from "react";
import type { ExamPlanDayDto } from "@deephaus/shared";
import { DOW_LABELS, formatDateKey, localDateKey, monthCells, monthIndex } from "@/lib/calendar-month";
import {
  dateKeyInZone,
  minutesLabel,
  percentLabel,
  planDayLabel,
  planDayLevel,
  planTotals,
} from "./exam-helpers";
import "./exams.css";

/** A day with any reviews counts as at least a minute, as in {@link planDayLabel}. */
function dayMinutes(day: ExamPlanDayDto): number {
  return day.reviews > 0 ? Math.max(1, day.minutes) : day.minutes;
}

/** The day-by-day plan up to the exam: minutes, new cards and reviews for each day. */
export function ExamPlanCalendar({
  days,
  examAt,
  timezone,
}: {
  days: ExamPlanDayDto[];
  examAt: string;
  timezone: string;
}) {
  const byDate = useMemo(() => new Map(days.map((day) => [day.date, day])), [days]);
  const totals = useMemo(() => planTotals(days), [days]);
  const examKey = dateKeyInZone(new Date(examAt), timezone);
  // The plan's first day is today as the student's study day has it (their
  // own timezone, and a day that starts at 4 AM by default). The browser's
  // date can be a day off from that late at night or in another timezone.
  const todayKey = days[0]?.date ?? localDateKey(new Date());
  const firstKey = todayKey;
  const firstMonth = monthIndex(firstKey);
  const lastMonth = Math.max(firstMonth, monthIndex(examKey));

  const [month, setMonth] = useState(firstMonth);
  const shownMonth = Math.min(lastMonth, Math.max(firstMonth, month));
  const [picked, setPicked] = useState<string | null>(null);
  const selectedKey = picked && byDate.has(picked) ? picked : firstKey;
  const selected = byDate.get(selectedKey) ?? null;

  const cells = useMemo(() => monthCells(shownMonth), [shownMonth]);
  const monthLabel = new Date(Date.UTC(Math.floor(shownMonth / 12), shownMonth % 12, 1)).toLocaleDateString(
    undefined,
    {
      month: "long",
      year: Math.floor(shownMonth / 12) === new Date().getFullYear() ? undefined : "numeric",
      timeZone: "UTC",
    },
  );

  if (days.length === 0) {
    return <p className="exam-none">No study is planned before this exam.</p>;
  }

  return (
    <section className="dh-surface exam-plan" aria-label="Day-by-day plan">
      <div className="exam-cal">
        <div className="exam-cal__head">
          <span className="exam-cal__month">{monthLabel}</span>
          <span className="dh-spacer" />
          <button
            type="button"
            className="exam-cal__nav"
            aria-label="Previous month"
            disabled={shownMonth <= firstMonth}
            onClick={() => setMonth(shownMonth - 1)}
          >
            <i className="ri-arrow-left-s-line" aria-hidden />
          </button>
          <button
            type="button"
            className="exam-cal__nav"
            aria-label="Next month"
            disabled={shownMonth >= lastMonth}
            onClick={() => setMonth(shownMonth + 1)}
          >
            <i className="ri-arrow-right-s-line" aria-hidden />
          </button>
        </div>

        <div className="exam-cal__grid">
          {DOW_LABELS.map((label, index) => (
            <span key={index} className="exam-cal__dow" aria-hidden>
              {label}
            </span>
          ))}
          {cells.map((cell) => {
            if (!cell.inMonth) return <span key={cell.key} aria-hidden />;
            const day = byDate.get(cell.key);
            const isExam = cell.key === examKey;
            const classes = [
              "exam-cal__day",
              cell.key < todayKey ? "is-past" : "",
              cell.key === todayKey ? "is-today" : "",
              day ? `is-level-${planDayLevel(dayMinutes(day), totals.peak)}` : "",
              isExam ? "has-exam" : "",
              day && cell.key === selectedKey ? "is-selected" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const dateText = formatDateKey(cell.key, { weekday: "short", month: "short", day: "numeric" });
            if (!day) {
              return (
                <span key={cell.key} className={classes} title={isExam ? `${dateText}: exam` : undefined}>
                  {cell.day}
                </span>
              );
            }
            const summary = `${dateText}: ${isExam ? "exam day, " : ""}${planDayLabel(day, cell.key === todayKey)}`;
            return (
              <button
                key={cell.key}
                type="button"
                className={classes}
                aria-pressed={cell.key === selectedKey}
                aria-label={summary}
                title={summary}
                onClick={() => setPicked(cell.key)}
              >
                {cell.day}
                {dayMinutes(day) > 0 ? <small>{dayMinutes(day)}m</small> : null}
              </button>
            );
          })}
        </div>
        {/* The exam day may sit in a later month than the one shown. */}
        <div className="exam-cal__legend">
          <span className="exam-cal__swatch" aria-hidden />
          {monthIndex(examKey) === shownMonth ? (
            <span>Exam day, {formatDateKey(examKey, { weekday: "short", month: "short", day: "numeric" })}</span>
          ) : (
            <button type="button" className="exam-cal__jump" onClick={() => setMonth(monthIndex(examKey))}>
              Exam day, {formatDateKey(examKey, { weekday: "short", month: "short", day: "numeric" })}
              <i className="ri-arrow-right-s-line" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="exam-plan__side">
        {selected ? (
          <div className="exam-plan__day" aria-live="polite">
            <div className="exam-plan__date">
              {formatDateKey(selected.date, { weekday: "long", month: "short", day: "numeric" })}
              {selected.date === examKey ? <span className="dh-pill">Exam day</span> : null}
            </div>
            <dl className="exam-kv-list">
              <div className="exam-kv">
                <dt>Time</dt>
                <dd>
                  {dayMinutes(selected) > 0
                    ? minutesLabel(dayMinutes(selected))
                    : selected.date === todayKey
                      ? "Nothing more today"
                      : "Rest day"}
                </dd>
              </div>
              <div className="exam-kv">
                <dt>New cards</dt>
                <dd>{selected.new_cards.toLocaleString()}</dd>
              </div>
              <div className="exam-kv">
                <dt>Reviews</dt>
                <dd>{selected.reviews.toLocaleString()}</dd>
              </div>
              <div className="exam-kv">
                <dt title="Your expected score on exam day if you studied up to the end of this day and then stopped">
                  If you stopped after this day
                </dt>
                <dd>{percentLabel(selected.recall_at_exam)}</dd>
              </div>
            </dl>
          </div>
        ) : null}
        <p className="exam-plan__total">
          {totals.studyDays.toLocaleString()} study {totals.studyDays === 1 ? "day" : "days"} ·{" "}
          {minutesLabel(totals.minutes)} in total · {totals.newCards.toLocaleString()} new{" "}
          {totals.newCards === 1 ? "card" : "cards"}
        </p>
        <p className="exam-field-hint">
          Gaps between reviews tighten as the exam nears, which favours exam day over long-term
          recall.
        </p>
      </div>
    </section>
  );
}
