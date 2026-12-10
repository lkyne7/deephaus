"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  DOW_LABELS,
  addDays,
  addMonths,
  formatDateKey,
  localDateKey,
  monthCells,
  monthIndex,
} from "@/lib/calendar-month";
import "./date-picker.css";

type Props = {
  /** YYYY-MM-DD, or null when nothing is picked. */
  value: string | null;
  onChange: (value: string) => void;
  /** Earliest date that can be picked, YYYY-MM-DD. */
  min: string;
  disabled?: boolean;
  placeholder?: string;
  /** Line the calendar up with the field's left or right edge. */
  align?: "start" | "end";
  /** Accessible name; the picked date is read after it. */
  "aria-label": string;
};

/** A date field with Dekki's own calendar, in place of the browser's. */
export function DatePicker({
  value,
  onChange,
  min,
  disabled = false,
  placeholder = "Pick a date",
  align = "end",
  "aria-label": label,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [above, setAbove] = useState(false);
  // The day the keyboard is on; its month is the one shown.
  const [cursor, setCursor] = useState(value ?? min);
  // Arrow keys carry focus with the cursor; the month buttons keep it.
  const focusDayRef = useRef(false);

  const shown = monthIndex(cursor);
  const cells = useMemo(() => monthCells(shown), [shown]);
  const today = localDateKey(new Date());
  const clampToMin = (key: string) => (key < min ? min : key);

  function openCalendar() {
    setCursor(clampToMin(value ?? min));
    setAbove(false);
    focusDayRef.current = true;
    setOpen(true);
  }

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  // Open upwards when the calendar would run off the bottom and fits above.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !popoverRef.current) return;
    const trigger = triggerRef.current.getBoundingClientRect();
    const height = popoverRef.current.offsetHeight + 14;
    setAbove(trigger.bottom + height > window.innerHeight && trigger.top > height);
  }, [open]);

  useEffect(() => {
    if (!open || !focusDayRef.current) return;
    focusDayRef.current = false;
    popoverRef.current?.querySelector<HTMLElement>(`[data-date="${cursor}"]`)?.focus();
  }, [open, cursor]);

  function onGridKeyDown(event: KeyboardEvent) {
    const weekday = new Date(`${cursor}T12:00:00Z`).getUTCDay();
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      Home: () => addDays(cursor, -weekday),
      End: () => addDays(cursor, 6 - weekday),
      PageUp: () => addMonths(cursor, event.shiftKey ? -12 : -1),
      PageDown: () => addMonths(cursor, event.shiftKey ? 12 : 1),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    const next = clampToMin(move());
    if (next === cursor) return;
    focusDayRef.current = true;
    setCursor(next);
  }

  return (
    <div
      ref={rootRef}
      className="dh-date"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.stopPropagation();
        close();
      }}
      onBlur={(event) => {
        // Tabbing out closes it; a click on blank calendar space has no new target.
        if (event.relatedTarget && !rootRef.current?.contains(event.relatedTarget as Node)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`dh-date__trigger${open ? " is-open" : ""}${value ? "" : " is-empty"}`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-label={`${label}: ${value ? formatDateKey(value, { dateStyle: "full" }) : placeholder}`}
        onClick={() => (open ? close() : openCalendar())}
      >
        <i className="ri-calendar-line" aria-hidden />
        <span>
          {value ? formatDateKey(value, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : placeholder}
        </span>
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={popoverId}
          role="dialog"
          aria-label={label}
          className={`dh-date__popover${above ? " is-above" : ""}${align === "start" ? " is-start" : ""}`}
        >
          <div className="dh-date__head">
            <span className="dh-date__month" aria-live="polite">
              {formatDateKey(cursor, { month: "long", year: "numeric" })}
            </span>
            <button
              type="button"
              className="dh-date__nav"
              aria-label="Previous month"
              disabled={shown <= monthIndex(min)}
              onClick={() => setCursor(clampToMin(addMonths(cursor, -1)))}
            >
              <i className="ri-arrow-left-s-line" aria-hidden />
            </button>
            <button
              type="button"
              className="dh-date__nav"
              aria-label="Next month"
              onClick={() => setCursor(addMonths(cursor, 1))}
            >
              <i className="ri-arrow-right-s-line" aria-hidden />
            </button>
          </div>
          <div className="dh-date__grid" role="group" aria-label="Days" onKeyDown={onGridKeyDown}>
            {DOW_LABELS.map((day, index) => (
              <span key={index} className="dh-date__dow" aria-hidden>
                {day}
              </span>
            ))}
            {cells.map((cell) =>
              cell.inMonth ? (
                <button
                  key={cell.key}
                  type="button"
                  data-date={cell.key}
                  className={`dh-date__day${cell.key === today ? " is-today" : ""}`}
                  tabIndex={cell.key === cursor ? 0 : -1}
                  disabled={cell.key < min}
                  aria-pressed={cell.key === value}
                  aria-label={formatDateKey(cell.key, { dateStyle: "full" })}
                  onClick={() => {
                    onChange(cell.key);
                    close();
                  }}
                >
                  {cell.day}
                </button>
              ) : (
                <span key={cell.key} aria-hidden />
              ),
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
