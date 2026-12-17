"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { analytics } from "@/lib/analytics/client";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  EXAM_DEFAULT_TARGET,
  EXAM_TARGET_MAX,
  EXAM_TARGET_MIN,
  type ExamInsightDto,
  type ExamSelectorOptions,
  type ExamSummaryDto,
  type PreviewExamBody,
  type UpdateExamBody,
  buildTagTree,
  hasTagHierarchy,
  tagAncestorPaths,
  tagMatchesFilter,
  type TagTreeNode,
} from "@deephaus/shared";
import { DatePicker } from "@/components/ui/date-picker";
import { UntitledSearchInput } from "@/components/ui/untitled-controls";
import { CardPickerSkeleton } from "@/components/ui/skeleton-patterns";
import { addDays, localDateKey } from "@/lib/calendar-month";
import { settingsPath } from "@/lib/settings/tabs";
import { ExamCurve } from "./exam-curve";
import {
  browserTimeZone,
  cardsLabel,
  curveChoices,
  examAtIso,
  examDateProblem,
  examLocalFields,
  formatStudyWindow,
  heavyPlanNote,
  MAX_STUDY_WINDOWS,
  minutesLabel,
  parseDailyCap,
  percentLabel,
  recallPercent,
  STUDY_WINDOW_PRESETS,
  studyWindowFromTime,
  toggleStudyWindow,
  trackSummary,
} from "./exam-helpers";
import { createExam, updateExam, useExamOptions, useExamPreview } from "./use-exams";
import "./exams.css";

type OptionGroup = "decks" | "sources" | "tags";
type SelectedOptions = Record<OptionGroup, Set<string>>;
type PickerItem = { id: string; title: string; sub: string | null; count: number };
type PickerItems = Record<OptionGroup, PickerItem[]>;

const GROUPS: Array<{ id: OptionGroup; label: string; icon: string }> = [
  { id: "decks", label: "Decks", icon: "ri-folder-3-line" },
  { id: "sources", label: "Sources", icon: "ri-file-text-line" },
  { id: "tags", label: "Tags", icon: "ri-price-tag-3-line" },
];

const NO_ITEMS: PickerItems = { decks: [], sources: [], tags: [] };
const TARGET_MIN = Math.round(EXAM_TARGET_MIN * 100);
const TARGET_MAX = Math.round(EXAM_TARGET_MAX * 100);
const DEFAULT_CAP = 30;

/** "Added Dec 3", with the year once it is not this one. */
function addedLabel(iso: string | null | undefined): string | null {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return `Added ${date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  })}`;
}

/** The keys that more than one item shares, so only those get a date to tell them apart. */
function repeated(keys: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const key of keys) (seen.has(key) ? twice : seen).add(key);
  return twice;
}

function pickerItems(payload: ExamSelectorOptions | undefined): PickerItems {
  const options = payload?.options;
  if (!options) return NO_ITEMS;
  const deckKey = (deck: { name: string }) => (deck.name || "Untitled deck").trim().toLowerCase();
  const sourceKey = (source: { name: string; deck_id: string }) =>
    `${source.deck_id}\n${(source.name || "Untitled source").trim().toLowerCase()}`;
  // Only what the picker lists counts: an empty twin is hidden, so it needs no telling apart.
  const sameNameDecks = repeated(options.decks.filter((deck) => deck.card_count > 0).map(deckKey));
  const sameNameSources = repeated(
    options.sources.filter((source) => source.card_count > 0).map(sourceKey),
  );
  return {
    decks: options.decks.map((deck) => ({
      id: deck.id,
      title: deck.name || "Untitled deck",
      // Two decks with one name are told apart by when they were made.
      sub: sameNameDecks.has(deckKey(deck)) ? addedLabel(deck.created_at) : null,
      count: deck.card_count,
    })),
    sources: options.sources.map((source) => {
      const where = source.deck_name || (source.type ? source.type.replaceAll("-", " ") : null);
      const added = sameNameSources.has(sourceKey(source)) ? addedLabel(source.created_at) : null;
      return {
        id: source.id,
        title: source.name || "Untitled source",
        sub: [where, added].filter(Boolean).join(" · ") || null,
        count: source.card_count,
      };
    }),
    tags: options.tags.map((tag) => ({ id: tag.tag, title: tag.tag, sub: null, count: tag.count })),
  };
}

/** The exam's own selection, or for a new exam the deck it was started from. */
function selectionOf(exam: ExamSummaryDto | undefined, deckId?: string): SelectedOptions {
  return {
    decks: new Set(exam?.selection_spec.deck_ids ?? (deckId ? [deckId] : [])),
    sources: new Set(exam?.selection_spec.source_ids ?? []),
    tags: new Set(exam?.selection_spec.tags ?? []),
  };
}

function inAWeek(): string {
  return addDays(localDateKey(new Date()), 7);
}

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");
}

function rangeFill(value: number, max: number) {
  return { "--exam-fill": `${(value / max) * 100}%` } as React.CSSProperties;
}

/**
 * The exam form. Without `exam` it adds one and opens it; with `exam` it
 * edits that exam in place and reports back through `onDone`.
 */
export function ExamForm({
  exam,
  onDone,
  deckId,
  date,
  deckNames,
}: {
  exam?: ExamSummaryDto;
  onDone?: () => void;
  /** Names of decks already known, shown on their chips while the full list loads. */
  deckNames?: ReadonlyMap<string, string>;
  /** For a new exam: a deck to start with, from "Add an exam" on that deck. */
  deckId?: string;
  /** For a new exam: the date to start with (YYYY-MM-DD), in place of a week from now. */
  date?: string;
}) {
  const router = useRouter();
  const editing = Boolean(exam);
  const { data: optionsPayload, error: optionsError, isLoading: optionsLoading, mutate: reloadOptions } =
    useExamOptions();
  const items = useMemo(() => pickerItems(optionsPayload), [optionsPayload]);

  // An exam made elsewhere keeps the day its student picked; a UTC one was
  // never given a zone, so it reads in this browser's time like a new exam.
  const [timezone, setTimezone] = useState(exam && exam.timezone !== "UTC" ? exam.timezone : "UTC");
  useEffect(() => {
    if (!exam || exam.timezone === "UTC") setTimezone(browserTimeZone());
  }, [exam]);

  const initial = useMemo(
    () => (exam ? examLocalFields(exam.exam_at, timezone) : null),
    [exam, timezone],
  );
  const [name, setName] = useState(exam?.name ?? "");
  const [examDate, setExamDate] = useState<string | null>(null);
  // The start time is one optional field: empty means the exam has a date only.
  const [examTime, setExamTime] = useState<string | null>(null);
  const [selected, setSelected] = useState<SelectedOptions>(() => selectionOf(exam, deckId));
  const [target, setTarget] = useState(
    Math.round((exam?.target_recall ?? EXAM_DEFAULT_TARGET) * 100),
  );
  const [cap, setCap] = useState<number | null>(exam?.daily_minutes_cap ?? null);
  const [capText, setCapText] = useState(String(exam?.daily_minutes_cap ?? DEFAULT_CAP));
  const [windows, setWindows] = useState<number[]>(exam?.study_windows ?? []);
  const [customTime, setCustomTime] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Until the student touches a field it follows the exam (or the default).
  const [defaultDate] = useState(() => date ?? inAWeek());
  const dateValue = examDate ?? initial?.date ?? defaultDate;
  const timeValue = examTime ?? (exam?.has_time ? initial?.time : null) ?? "";
  const hasTime = timeValue !== "";
  const whenChanged = !exam || examDate !== null || examTime !== null;

  const selection = useMemo(
    () => ({
      deck_ids: [...selected.decks].sort(),
      source_ids: [...selected.sources].sort(),
      tags: [...selected.tags].sort(),
    }),
    [selected],
  );
  const selectedCount = selection.deck_ids.length + selection.source_ids.length + selection.tags.length;
  const selectionChanged =
    !exam ||
    !sameMembers(selection.deck_ids, exam.selection_spec.deck_ids) ||
    !sameMembers(selection.source_ids, exam.selection_spec.source_ids) ||
    !sameMembers(selection.tags, exam.selection_spec.tags);

  const examAt = useMemo(
    () =>
      whenChanged
        ? dateValue
          ? examAtIso(dateValue, hasTime ? timeValue : null, timezone)
          : null
        : (exam?.exam_at ?? null),
    [dateValue, exam, hasTime, timeValue, timezone, whenChanged],
  );
  const passed = examAt !== null && Date.parse(examAt) <= Date.now();
  // A finished exam keeps its date, so only a date the student changed is checked.
  const dateProblem = whenChanged
    ? examDateProblem({ examAt, date: dateValue, hasTime, timezone })
    : null;
  const dateError = dateProblem !== null;

  const previewBody = useMemo<PreviewExamBody | null>(
    () =>
      examAt && !passed && selectedCount > 0
        ? {
            exam_at: examAt,
            timezone,
            target_recall: target / 100,
            daily_minutes_cap: cap,
            ...selection,
          }
        : null,
    [cap, examAt, passed, selectedCount, selection, target, timezone],
  );
  const { preview, updating, error: previewError } = useExamPreview(previewBody);

  const missing =
    selectedCount === 0
      ? "Pick what the exam covers."
      : !name.trim()
        ? "Name the exam."
        : dateProblem
          ? dateProblem.short
          : null;

  function chooseCap(next: number | null) {
    setCap(next);
    if (next !== null) setCapText(String(next));
  }

  function toggleOption(group: OptionGroup, id: string) {
    setSelected((current) => {
      const next = new Set(current[group]);
      if (next.has(id)) next.delete(id);
      else {
        next.add(id);
        // A tag covers its subtags, so any of them already chosen are dropped.
        if (group === "tags") {
          for (const other of next) if (other !== id && tagMatchesFilter(other, id)) next.delete(other);
        }
      }
      return { ...current, [group]: next };
    });
  }

  function addCustomTime() {
    const minutes = studyWindowFromTime(customTime);
    if (minutes === null) return;
    setWindows((current) => (current.includes(minutes) ? current : toggleStudyWindow(current, minutes)));
    setCustomTime("");
  }

  async function submit() {
    if (missing || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      if (!exam) {
        if (!examAt) throw new Error("Pick a date in the future.");
        const detail = await createExam({
          name: name.trim(),
          exam_at: examAt,
          timezone,
          has_time: hasTime,
          target_recall: target / 100,
          daily_minutes_cap: cap,
          study_windows: windows,
          ...selection,
        });
        analytics.capture("exam_created", { exam_id: detail.exam.id });
        // Stays busy until the exam's page takes over.
        router.push(`/exams/${detail.exam.id}`);
        return;
      }
      // Only what changed is sent, so an untouched date or selection stays exactly as stored.
      const patch: UpdateExamBody = {};
      if (name.trim() !== exam.name) patch.name = name.trim();
      if (whenChanged && examAt) {
        patch.exam_at = examAt;
        patch.timezone = timezone;
        patch.has_time = hasTime;
      }
      if (target !== Math.round(exam.target_recall * 100)) patch.target_recall = target / 100;
      if (cap !== exam.daily_minutes_cap) patch.daily_minutes_cap = cap;
      if (windows.join() !== exam.study_windows.join()) patch.study_windows = windows;
      if (selectionChanged) Object.assign(patch, selection);
      if (Object.keys(patch).length > 0) await updateExam(exam.id, patch);
      setSubmitting(false);
      onDone?.();
    } catch (caught) {
      setSubmitError(caught instanceof Error ? caught.message : "Could not save the exam.");
      setSubmitting(false);
    }
  }

  const customWindows = windows.filter(
    (minutes) => !STUDY_WINDOW_PRESETS.some((preset) => preset.minutes === minutes),
  );
  const windowsFull = windows.length >= MAX_STUDY_WINDOWS;

  return (
    <div className="exam-form-layout">
      <div>
        <div className="dh-crumb">
          <Link href="/exams">Exams</Link>
          <i className="ri-arrow-right-s-line" aria-hidden />
          {exam ? (
            <>
              <button type="button" className="exam-crumb-btn" onClick={() => onDone?.()}>
                {exam.name}
              </button>
              <i className="ri-arrow-right-s-line" aria-hidden />
            </>
          ) : null}
        </div>
        <h1 className="dh-title exam-form-title">{editing ? "Edit exam" : "Add an exam"}</h1>
        <div className="field exam-name-field">
          <label className="field-label" htmlFor="exam-name">
            Name
          </label>
          <input
            id="exam-name"
            className="input exam-name-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            placeholder="Biology midterm"
            autoFocus={!editing}
          />
        </div>

        <section className="exam-fgroup" aria-label="What it covers">
          <h2>What it covers</h2>
          <ContentPicker
            items={items}
            selected={selected}
            selectedCount={selectedCount}
            deckNames={deckNames}
            loading={optionsLoading}
            error={optionsError ? "Your decks, sources and tags did not load." : null}
            onRetry={() => void reloadOptions()}
            onToggle={toggleOption}
            onClear={() => setSelected(selectionOf(undefined))}
          />
        </section>

        <section className="exam-fgroup" aria-label="When is it?">
          <h2>When is it?</h2>
          <div className="exam-grid2">
            <div className="field">
              <span className="field-label">Date</span>
              <DatePicker
                aria-label="Exam date"
                align="start"
                min={localDateKey(new Date())}
                value={dateValue || null}
                onChange={setExamDate}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="exam-time">
                Start time <span className="exam-optional">Optional</span>
              </label>
              <div className="exam-time-row exam-time-row--field">
                <input
                  id="exam-time"
                  className="input exam-time-input"
                  type="time"
                  value={timeValue}
                  onChange={(event) => setExamTime(event.target.value)}
                />
                {hasTime ? (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExamTime("")}>
                    Clear
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <p className="exam-field-hint">
            {hasTime
              ? "The plan runs up to this time."
              : "With no start time the plan finishes by 9:00 AM that day, in time for a morning exam."}
            {timezone !== browserTimeZone() && timezone !== "UTC"
              ? ` Times are in ${timezone.replaceAll("_", " ")}.`
              : ""}
          </p>
          {dateError ? (
            <p className="exam-field-error" role="alert">{dateProblem?.message}</p>
          ) : null}
        </section>

        <section className="exam-fgroup" aria-label="Target">
          <h2>How much do you want to remember?</h2>
          <div className="exam-range-head">
            <label htmlFor="exam-target">Target recall</label>
            <b>{target}%</b>
          </div>
          <input
            id="exam-target"
            className="exam-range"
            style={rangeFill(target - TARGET_MIN, TARGET_MAX - TARGET_MIN)}
            type="range"
            min={TARGET_MIN}
            max={TARGET_MAX}
            step={1}
            value={target}
            aria-valuetext={`${target}%`}
            onChange={(event) => setTarget(Number(event.target.value))}
          />
          <p className="exam-field-hint">
            The share of these cards you want to recall on the day. A higher target takes more time.
          </p>
        </section>

        <section className="exam-fgroup" aria-label="Daily time">
          <h2>Daily time</h2>
          <div className="exam-cap-row">
            <div className="dh-seg" role="group" aria-label="Daily time limit">
              <button type="button" aria-pressed={cap === null} onClick={() => chooseCap(null)}>
                No limit
              </button>
              <button
                type="button"
                aria-pressed={cap !== null}
                onClick={() => chooseCap(parseDailyCap(capText) ?? DEFAULT_CAP)}
              >
                Set a limit
              </button>
            </div>
            {cap !== null ? (
              <span className="exam-minutes">
                <input
                  className="input"
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  aria-label="Daily limit in minutes"
                  value={capText}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next !== "" && !/^\d{1,3}$/.test(next)) return;
                    setCapText(next);
                    const parsed = parseDailyCap(next);
                    if (parsed !== null) setCap(parsed);
                  }}
                  onBlur={() => setCapText(String(cap))}
                />
                min a day
              </span>
            ) : null}
          </div>
          <p className="exam-field-hint">
            {cap === null
              ? "Each day takes as long as the plan asks for."
              : "Each day's study stops at this limit. The preview shows what that costs."}
          </p>
        </section>

        <section className="exam-fgroup" aria-label="Reminder times">
          <h2>
            Remind me at <span className="exam-optional">Optional</span>
          </h2>
          <div className="exam-cover">
            {STUDY_WINDOW_PRESETS.map((preset) => {
              const on = windows.includes(preset.minutes);
              return (
                <button
                  key={preset.minutes}
                  type="button"
                  className="dh-filter exam-add"
                  aria-pressed={on}
                  disabled={!on && windowsFull}
                  onClick={() => setWindows((current) => toggleStudyWindow(current, preset.minutes))}
                >
                  {preset.label} · {formatStudyWindow(preset.minutes)}
                </button>
              );
            })}
            {customWindows.map((minutes) => {
              const label = formatStudyWindow(minutes);
              return (
                <span key={minutes} className="dh-pill exam-chip">
                  <i className="ri-time-line" aria-hidden />
                  <span className="exam-chip__label">{label}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${label}`}
                    onClick={() => setWindows((current) => toggleStudyWindow(current, minutes))}
                  >
                    <i className="ri-close-line" aria-hidden />
                  </button>
                </span>
              );
            })}
          </div>
          {windowsFull ? null : (
            <div className="exam-time-row">
              <label htmlFor="exam-custom-time">Another time</label>
              <input
                id="exam-custom-time"
                className="input exam-time-input"
                type="time"
                value={customTime}
                onChange={(event) => setCustomTime(event.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={studyWindowFromTime(customTime) === null}
                onClick={addCustomTime}
              >
                Add
              </button>
            </div>
          )}
          <p className="exam-field-hint">
            Up to three times of day for this exam&apos;s study reminders. They don&apos;t change
            the plan, and with none picked reminders arrive at your usual time. Reminders are
            turned on in <Link href={settingsPath("reminders")}>Settings</Link>.
          </p>
        </section>
      </div>

      <aside className="exam-form-aside">
        <PlanPreview
          preview={preview}
          updating={updating}
          error={submitError ?? previewError}
          target={target / 100}
          cap={cap}
          hasSelection={selectedCount > 0}
          passed={passed}
          passedToday={dateProblem?.today ?? false}
          missing={missing}
          submitting={submitting}
          submitLabel={editing ? "Save changes" : "Add exam"}
          onSelectCap={chooseCap}
          onSubmit={() => void submit()}
          onCancel={editing ? () => onDone?.() : undefined}
        />
      </aside>
    </div>
  );
}

function ContentPicker({
  items,
  selected,
  selectedCount,
  deckNames,
  loading,
  error,
  onRetry,
  onToggle,
  onClear,
}: {
  items: PickerItems;
  selected: SelectedOptions;
  selectedCount: number;
  deckNames?: ReadonlyMap<string, string>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  onToggle: (group: OptionGroup, id: string) => void;
  onClear: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // Where the picker sits, fixed when it opens: chips added while it is open
  // wrap onto new rows, and a picker that followed them would move under the
  // pointer and the next click would land on a different row.
  const [pickerTop, setPickerTop] = useState<number | null>(null);
  const [activeGroup, setActiveGroup] = useState<OptionGroup>("decks");
  const [query, setQuery] = useState("");
  // Subtags ("Cardiology::Arrhythmia") show as a tree on the Tags tab.
  const [openTags, setOpenTags] = useState<Set<string>>(() => new Set());
  const tagTree = useMemo(() => {
    const paths = items.tags.map((item) => item.id);
    if (!hasTagHierarchy(paths)) return null;
    return buildTagTree(paths, new Map(items.tags.map((item) => [item.id, item.count])));
  }, [items.tags]);
  const showTagTree = activeGroup === "tags" && tagTree !== null && !query.trim();
  /** The chosen tag that already covers this subtag, if any. */
  const coveringTag = (path: string) =>
    tagAncestorPaths(path).slice(0, -1).find((ancestor) => selected.tags.has(ancestor)) ?? null;

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  const visibleItems = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    // A deck or source with no cards adds nothing to an exam, so it is left
    // out unless it was already picked (and can then be unpicked).
    const values = items[activeGroup].filter(
      (item) => item.count > 0 || selected[activeGroup].has(item.id),
    );
    if (!normalizedQuery) return values;
    return values.filter((item) =>
      [item.title, item.sub].some((value) => value?.toLowerCase().includes(normalizedQuery)),
    );
  }, [activeGroup, items, query, selected]);

  const chips = GROUPS.flatMap((group) =>
    [...selected[group.id]].map((id) => {
      const item = items[group.id].find((candidate) => candidate.id === id);
      // Tags are their own names; a deck or source that has gone has none to show.
      const known = group.id === "decks" ? deckNames?.get(id) : undefined;
      const title =
        item?.title ?? known ?? (group.id === "tags" ? id : loading ? "Loading…" : "No longer available");
      return { group, id, title };
    }),
  );
  const activeLabel = activeGroup.toLowerCase();

  return (
    <div ref={rootRef} className="exam-cover">
      {chips.map(({ group, id, title }) => (
        <span key={`${group.id}:${id}`} className="dh-pill exam-chip">
          <i className={group.icon} aria-hidden />
          <span className="exam-chip__label" title={title}>{title}</span>
          <button type="button" aria-label={`Remove ${title}`} onClick={() => onToggle(group.id, id)}>
            <i className="ri-close-line" aria-hidden />
          </button>
        </span>
      ))}
      <button
        type="button"
        className="dh-filter exam-add"
        aria-expanded={open}
        onClick={() => {
          if (!open) {
            setPickerTop(rootRef.current ? rootRef.current.offsetHeight + 6 : null);
            // Each opening starts clean: an old search would hide most of the list.
            setQuery("");
            setActiveGroup("decks");
          }
          setOpen(!open);
        }}
      >
        <i className="ri-add-line" aria-hidden />
        Add decks, sources or tags
      </button>

      {open ? (
        <div
          className="exam-picker"
          role="dialog"
          aria-label="Add decks, sources or tags"
          style={pickerTop === null ? undefined : { top: pickerTop }}
        >
          <div className="dh-tabs" role="tablist" aria-label="Content type">
            {GROUPS.map((group) => (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={activeGroup === group.id}
                onClick={() => {
                  setActiveGroup(group.id);
                  setQuery("");
                }}
              >
                {group.label}
                {selected[group.id].size > 0 ? <span>{selected[group.id].size}</span> : null}
              </button>
            ))}
          </div>
          <UntitledSearchInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`Search ${activeLabel}...`}
            aria-label={`Search ${activeLabel}`}
            wrapperStyle={{ width: "100%" }}
            autoFocus
          />
          {loading ? (
            <div aria-label="Loading your cards">
              <CardPickerSkeleton rows={5} />
            </div>
          ) : error ? (
            <div className="dh-empty exam-picker__state">
              <h2>Couldn&apos;t load your cards</h2>
              <p>{error}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : showTagTree ? (
            <div className="exam-options" role="tree" aria-label="Tags">
              <TagTreeRows
                nodes={tagTree}
                depth={0}
                open={openTags}
                selected={selected.tags}
                coveringTag={coveringTag}
                onOpen={(path) =>
                  setOpenTags((prev) => {
                    const next = new Set(prev);
                    if (next.has(path)) next.delete(path);
                    else next.add(path);
                    return next;
                  })
                }
                onToggle={(path) => onToggle("tags", path)}
              />
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="dh-empty exam-picker__state">
              <h2>No {activeLabel} found</h2>
              <p>{query ? "Try a different search." : "There's nothing here yet."}</p>
              {!query ? (
                <Link href="/create" className="btn btn-secondary btn-sm">
                  Create a deck first
                </Link>
              ) : null}
            </div>
          ) : (
            <div className="exam-options">
              {visibleItems.map((item) => {
                const covered = activeGroup === "tags" ? coveringTag(item.id) : null;
                return (
                <label
                  key={item.id}
                  className="exam-option"
                  title={covered ? `Included with ${covered}` : undefined}
                >
                  <input
                    type="checkbox"
                    checked={covered !== null || selected[activeGroup].has(item.id)}
                    disabled={covered !== null}
                    onChange={() => onToggle(activeGroup, item.id)}
                  />
                  <span className="exam-option__main">
                    <span className="exam-option__title">{item.title}</span>
                    {item.sub ? <span className="exam-option__sub">{item.sub}</span> : null}
                  </span>
                  <span className="exam-option__count">{cardsLabel(item.count)}</span>
                </label>
                );
              })}
            </div>
          )}
          <div className="exam-picker__foot">
            <span>{selectedCount} selected</span>
            {selectedCount > 0 ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={onClear}>
                Clear all
              </button>
            ) : null}
            <span className="dh-spacer" />
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>
              Done
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** The Tags tab as a tree: each tag opens to its subtags, and picking one covers them all. */
function TagTreeRows({
  nodes,
  depth,
  open,
  selected,
  coveringTag,
  onOpen,
  onToggle,
}: {
  nodes: TagTreeNode[];
  depth: number;
  open: ReadonlySet<string>;
  selected: ReadonlySet<string>;
  coveringTag: (path: string) => string | null;
  onOpen: (path: string) => void;
  onToggle: (path: string) => void;
}) {
  return nodes.map((node) => {
    const hasChildren = node.children.length > 0;
    const isOpen = open.has(node.path);
    const covered = coveringTag(node.path);
    return (
      <div key={node.path} role="treeitem" aria-expanded={hasChildren ? isOpen : undefined} aria-selected={selected.has(node.path)}>
        <div className="exam-tag-row" style={{ paddingLeft: depth * 16 }}>
          {hasChildren ? (
            <button
              type="button"
              className="exam-tag-row__toggle"
              aria-label={`${isOpen ? "Hide" : "Show"} tags under ${node.name}`}
              onClick={() => onOpen(node.path)}
            >
              <i className={isOpen ? "ri-arrow-down-s-line" : "ri-arrow-right-s-line"} aria-hidden />
            </button>
          ) : (
            <span className="exam-tag-row__toggle" aria-hidden />
          )}
          <label className="exam-option" title={covered ? `Included with ${covered}` : node.path}>
            <input
              type="checkbox"
              checked={covered !== null || selected.has(node.path)}
              disabled={covered !== null}
              onChange={() => onToggle(node.path)}
            />
            <span className="exam-option__main">
              <span className="exam-option__title">{node.name}</span>
            </span>
            <span className="exam-option__count">{cardsLabel(node.count ?? 0)}</span>
          </label>
        </div>
        {hasChildren && isOpen ? (
          <TagTreeRows
            nodes={node.children}
            depth={depth + 1}
            open={open}
            selected={selected}
            coveringTag={coveringTag}
            onOpen={onOpen}
            onToggle={onToggle}
          />
        ) : null}
      </div>
    );
  });
}

function PlanPreview({
  preview,
  updating,
  error,
  target,
  cap,
  hasSelection,
  passed,
  passedToday,
  missing,
  submitting,
  submitLabel,
  onSelectCap,
  onSubmit,
  onCancel,
}: {
  preview: ExamInsightDto | null;
  updating: boolean;
  error: string | null;
  target: number;
  cap: number | null;
  hasSelection: boolean;
  passed: boolean;
  /** The picked time was earlier today: a later time fixes it, not another date. */
  passedToday: boolean;
  missing: string | null;
  submitting: boolean;
  submitLabel: string;
  onSelectCap: (minutes: number | null) => void;
  onSubmit: () => void;
  onCancel?: () => void;
}) {
  const plan = preview?.plan ?? null;
  const snapshot = preview?.snapshot ?? null;
  const choices = plan ? curveChoices(plan.curve, cap, plan.projected.recall_at_exam, target) : [];
  const empty = snapshot !== null && snapshot.total === 0;
  const singleDay = plan !== null && plan.days.length <= 1;
  const track =
    plan && !empty
      ? trackSummary({
          onTrack: plan.on_track,
          projected: plan.projected.recall_at_exam,
          target,
          cap,
          typicalMinutes: plan.needed.typical_minutes,
          peakMinutes: plan.needed.peak_minutes,
          uncapped: plan.curve.find((point) => point.minutes_per_day === null)?.recall_at_exam ?? null,
          singleDay,
        })
      : null;
  const dim = updating ? " is-updating" : "";
  // Every daily time reaching the same score leaves nothing to choose
  // between, so the list stays away until it has something to say: a plan
  // below target, a limit already set, or times that really differ.
  const flatCurve =
    cap === null &&
    choices.length > 1 &&
    new Set(choices.map((choice) => recallPercent(choice.recall))).size === 1;
  const showCurve = choices.length > 0 && !empty && !(flatCurve && track?.onTrack);
  const heavy =
    plan && !empty && track?.onTrack && cap === null
      ? heavyPlanNote({
          typicalMinutes: plan.needed.typical_minutes,
          peakMinutes: plan.needed.peak_minutes,
          singleDay,
        })
      : null;
  const ready = Boolean(plan && !empty && !passed && hasSelection);

  return (
    <section
      className="dh-surface dh-surface--raised exam-preview"
      aria-label="Plan preview"
      aria-busy={updating}
    >
      <div className="exam-muted">Expected at the exam</div>
      <div className={`exam-hero-num${dim}`} aria-live="polite">
        {ready && plan ? percentLabel(plan.projected.recall_at_exam) : "—"}
      </div>
      <div className="exam-muted exam-preview__by">
        {passed
          ? passedToday
            ? "Set a start time later today to see a plan"
            : "This exam has passed, so there is no plan to preview"
          : !hasSelection
            ? "Pick what it covers to see a plan"
            : empty
              ? "No cards match yet"
              : preview && track
                ? track.onTrack
                  ? `On track for your ${percentLabel(target)} target`
                  : `Below your ${percentLabel(target)} target`
                : updating
                ? "Working it out..."
                : "No plan yet"}
      </div>
      <dl className={`exam-kv-list${dim}`}>
        <PreviewValue label="Cards covered" value={snapshot?.total.toLocaleString()} />
        <PreviewValue label="Not yet seen" value={snapshot?.unseen.toLocaleString()} />
        <PreviewValue
          label="If the exam were now"
          value={snapshot && !empty ? percentLabel(snapshot.recall_now) : null}
        />
        <PreviewValue
          label="Time needed"
          value={
            plan && !empty
              ? plan.needed.typical_minutes === 0
                ? "None"
                : `about ${minutesLabel(plan.needed.typical_minutes)}${singleDay ? "" : " a day"}`
              : null
          }
        />
        {singleDay ? null : (
          <PreviewValue
            label="Busiest day"
            value={plan && !empty ? minutesLabel(plan.needed.peak_minutes) : null}
          />
        )}
      </dl>
      {empty ? (
        <div className="dh-note exam-preview__note" role="status">
          <i className="ri-information-line" aria-hidden />
          <span>No cards match yet. Cards added to what you picked join the exam.</span>
        </div>
      ) : null}
      {showCurve ? (
        <>
          <div className="exam-preview__label">Daily time and score</div>
          <ExamCurve
            choices={choices}
            target={target}
            singleDay={singleDay}
            onSelect={onSelectCap}
            dimmed={updating}
          />
        </>
      ) : null}
      {track && !track.onTrack ? (
        <div className="dh-note exam-preview__note" role="status">
          <i className="ri-error-warning-line" aria-hidden />
          <span>
            {track.headline}. {track.detail}
          </span>
        </div>
      ) : heavy ? (
        <div className="dh-note exam-preview__note" role="status">
          <i className="ri-time-line" aria-hidden />
          <span>{heavy}</span>
        </div>
      ) : null}
      {error ? (
        <p className="exam-field-error" role="alert">{error}</p>
      ) : null}
      <div className={`exam-preview__actions${onCancel ? "" : " exam-preview__actions--single"}`}>
        {onCancel ? (
          <button type="button" className="btn btn-ghost" disabled={submitting} onClick={onCancel}>
            Cancel
          </button>
        ) : null}
        <button
          type="button"
          className="btn btn-primary"
          disabled={Boolean(missing) || submitting}
          onClick={onSubmit}
        >
          {submitting ? <i className="ri-loader-4-line icon-spin" aria-hidden /> : null}
          {submitLabel}
        </button>
      </div>
      {missing && hasSelection ? <p className="exam-preview__missing">{missing}</p> : null}
    </section>
  );
}

function PreviewValue({ label, value }: { label: string; value?: string | null }) {
  return (
    <div className="exam-kv">
      <dt>{label}</dt>
      <dd>{value ?? "—"}</dd>
    </div>
  );
}
