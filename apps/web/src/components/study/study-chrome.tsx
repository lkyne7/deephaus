"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { parseCardContent, parseImageOcclusionData } from "@deephaus/shared";
import { FadeIn } from "@/components/motion/fade-in";
import { OcclusionRenderer } from "@/components/image-occlusion/occlusion-renderer";
import { CardContentRenderer } from "@/components/rich-text/card-content-renderer";
import {
  STUDY_ACTION_SHORTCUTS,
  STUDY_GRADES,
  type StudyGradeId,
} from "@/components/study-review-chrome";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { BenchResizer, usePanelWidth } from "@/components/workbench/bench-resizer";
import { motionTransition } from "@/lib/motion";
import {
  clampStudyTextScaleIndex,
  STUDY_TEXT_SCALE_STEPS,
  studySessionTextVars,
} from "@/lib/study/text-scale";
import "@/components/rich-text/rich-text.css";
import "./study.css";

export type StudyPanelMode = "edit" | "explain";

/** Session frame: header, card area, dock and optional side panel. */
export function StudyFrame({
  header,
  notices,
  card,
  dock,
  meta,
  panel,
  busy = false,
}: {
  header: ReactNode;
  notices?: ReactNode;
  card: ReactNode;
  dock: ReactNode;
  meta: ReactNode;
  panel?: ReactNode;
  /** Cards are still loading. */
  busy?: boolean;
}) {
  // Hint, Explain and Edit share one width, dragged from the panel's left edge like
  // the Cards and Decks panels, and kept for every session in this browser.
  const panelWidth = usePanelWidth("dh.study-panel-width");
  const style =
    panelWidth.width != null
      ? ({ "--dh-study-panel-width": `${panelWidth.width}px` } as CSSProperties)
      : undefined;
  return (
    <div className="dh-study" data-panel={panel ? "open" : undefined} style={style} aria-busy={busy || undefined}>
      <div className="dh-study__main">
        {header}
        {notices}
        <div className="dh-study__mid">{card}</div>
        <div className="dh-study__dock-wrap">
          <div className="dh-study__dock">{dock}</div>
          {meta}
        </div>
      </div>
      {panel}
      {panel ? <BenchResizer panel={panelWidth} className="dh-study__resizer" /> : null}
    </div>
  );
}

export function StudyHeader({
  backHref,
  backLabel,
  title,
  progress,
  panelMode,
  onPanelChange,
  revealed = true,
  more,
}: {
  backHref: string;
  backLabel: string;
  title: string;
  /** 0-100; the bar in the middle of the header. */
  progress: number;
  panelMode: StudyPanelMode | null;
  onPanelChange: (mode: StudyPanelMode | null) => void;
  /** Before the answer is shown the AI button offers a Hint instead of Explain. */
  revealed?: boolean;
  more: ReactNode;
}) {
  const aiLabel = revealed ? "Explain" : "Hint";
  return (
    <header className="dh-study__top">
      <div className="dh-study__bar">
        <div className="dh-study__where">
          <Link href={backHref} className="dh-study__icon-btn" aria-label={backLabel} title={backLabel}>
            <i className="ri-arrow-left-line" aria-hidden />
          </Link>
          <div className="dh-study__heading">
            <span className="dh-study__title" title={title}>
              {title}
            </span>
          </div>
        </div>
        <div
          className="dh-study__progress"
          role="progressbar"
          aria-label="Session progress"
          aria-valuenow={Math.round(progress)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${progress}%` }} />
        </div>
        <div className="dh-study__tools">
          <div className="dh-seg" role="group" aria-label="Side panel">
            <PanelButton
              label={aiLabel}
              icon={revealed ? "ri-sparkling-2-line" : "ri-lightbulb-line"}
              shortcut={STUDY_ACTION_SHORTCUTS.explain}
              active={panelMode === "explain"}
              onClick={() => onPanelChange(panelMode === "explain" ? null : "explain")}
            />
            <PanelButton
              label="Edit"
              icon="ri-pencil-line"
              shortcut={STUDY_ACTION_SHORTCUTS.edit}
              active={panelMode === "edit"}
              onClick={() => onPanelChange(panelMode === "edit" ? null : "edit")}
            />
          </div>
          {more}
        </div>
      </div>
    </header>
  );
}

/** One side of the header's panel switch; its shortcut shows on hover. */
export function PanelButton({
  label,
  icon,
  shortcut,
  active,
  onClick,
}: {
  label: string;
  icon: string;
  shortcut: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="dh-study__switch"
      onClick={onClick}
      aria-pressed={active}
      aria-label={label}
      aria-keyshortcuts={shortcut}
    >
      <i className={icon} aria-hidden />
      <span className="dh-study__switch-label">{label}</span>
      <span className="dh-study__tip" aria-hidden>
        {label}
        <kbd>{shortcut}</kbd>
      </span>
    </button>
  );
}

/** A More button and its menu. Escape closes the menu and leaves the side panel open. */
export function StudyPopMenu({
  label,
  disabled,
  children,
}: {
  label: string;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="dh-study__more" data-study-keys={open ? "ignore" : undefined}>
      <button
        type="button"
        className="dh-study__icon-btn"
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More"
        disabled={disabled}
        onClick={() => setOpen((value) => !value)}
      >
        <i className="ri-more-line" aria-hidden />
      </button>
      {open ? (
        <div className="dh-study__menu" role="menu" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

/** Suspend, text size and audio autoplay, behind the header's More button. */
export function StudyMoreMenu({
  onSuspend,
  suspendDisabled,
  textScaleIndex,
  onTextScaleChange,
  audioAutoplay,
  onAudioAutoplayChange,
  onFlag,
  onDiscuss,
}: {
  onSuspend: () => void;
  suspendDisabled: boolean;
  textScaleIndex: number;
  onTextScaleChange: (index: number) => void;
  audioAutoplay: boolean;
  onAudioAutoplayChange: (enabled: boolean) => void;
  /** For a card from a shared deck: tell its maintainers something is wrong. */
  onFlag?: () => void;
  /** For a card from a shared deck: open its discussion. */
  onDiscuss?: () => void;
}) {
  return (
    <StudyPopMenu label="Session options">
      {(close) => (
        <>
          {onFlag ? (
            <button
              type="button"
              role="menuitem"
              className="dh-menu-row"
              onClick={() => {
                close();
                onFlag();
              }}
            >
              <i className="ri-flag-line" aria-hidden />
              Flag this card
            </button>
          ) : null}
          {onDiscuss ? (
            <button
              type="button"
              role="menuitem"
              className="dh-menu-row"
              onClick={() => {
                close();
                onDiscuss();
              }}
            >
              <i className="ri-chat-3-line" aria-hidden />
              Discuss this card
            </button>
          ) : null}
          {onFlag || onDiscuss ? <div className="dh-menu-sep" /> : null}
          <button
            type="button"
            role="menuitem"
            className="dh-menu-row"
            disabled={suspendDisabled}
            onClick={() => {
              close();
              onSuspend();
            }}
          >
            <i className="ri-pause-circle-line" aria-hidden />
            Suspend card
            <kbd className="dh-menu-kbd">{STUDY_ACTION_SHORTCUTS.suspend}</kbd>
          </button>
          <div className="dh-menu-sep" />
          <div className="dh-study__menu-row">
            <span id="dh-study-text-size">Text size</span>
            <span className="dh-spacer" />
            <div className="dh-seg dh-seg--compact" role="group" aria-labelledby="dh-study-text-size">
              <button
                type="button"
                onClick={() => onTextScaleChange(clampStudyTextScaleIndex(textScaleIndex - 1))}
                disabled={textScaleIndex <= 0}
                aria-label={`Decrease text size (${STUDY_ACTION_SHORTCUTS.zoomOut})`}
                title={`Smaller (${STUDY_ACTION_SHORTCUTS.zoomOut})`}
              >
                A−
              </button>
              <button
                type="button"
                onClick={() => onTextScaleChange(clampStudyTextScaleIndex(textScaleIndex + 1))}
                disabled={textScaleIndex >= STUDY_TEXT_SCALE_STEPS.length - 1}
                aria-label={`Increase text size (${STUDY_ACTION_SHORTCUTS.zoomIn})`}
                title={`Larger (${STUDY_ACTION_SHORTCUTS.zoomIn})`}
              >
                A+
              </button>
            </div>
          </div>
          <div className="dh-study__menu-row">
            <span id="dh-study-audio">Auto-play audio</span>
            <span className="dh-spacer" />
            <button
              type="button"
              role="switch"
              className="dh-toggle"
              aria-checked={audioAutoplay}
              aria-labelledby="dh-study-audio"
              onClick={() => onAudioAutoplayChange(!audioAutoplay)}
            />
          </div>
        </>
      )}
    </StudyPopMenu>
  );
}

export type StudyFaceCard = {
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  occlusion_data?: unknown;
  cloze_ord: number | null;
};

/** A one-by-one card part way through: blanks shown so far, and how to show the next. */
export type StudyFaceSteps = { shown: number; onRevealNext: () => void };

function StudyQuestion({
  card,
  revealed,
  steps,
}: {
  card: StudyFaceCard;
  revealed: boolean;
  steps?: StudyFaceSteps;
}) {
  if (card.type === "image-occlusion") {
    const caption = parseCardContent(card.front ?? "")
      .filter((segment) => segment.type === "text")
      .map((segment) => segment.value)
      .join("\n")
      .trim();
    return (
      <div className="dh-study__occlusion">
        {caption ? <CardContentRenderer content={caption} studyView /> : null}
        <OcclusionRenderer
          data={parseImageOcclusionData(card.occlusion_data)}
          activeOrd={card.cloze_ord}
          revealed={revealed}
          studyView
        />
      </div>
    );
  }
  if (card.type === "cloze" && card.cloze_text) {
    const content = (
      <CardContentRenderer
        content={card.cloze_text}
        clozeMode={revealed ? "revealed" : "hidden"}
        activeClozeOrd={card.cloze_ord}
        clozeRevealed={revealed ? undefined : steps?.shown}
        studyView
      />
    );
    if (revealed || !steps) return content;
    return (
      // Clicking any blank still hidden shows the next one, as Space does.
      // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
      <div
        onClick={(event) => {
          const blank = (event.target as HTMLElement).closest(".dh-cloze");
          if (blank && !blank.hasAttribute("data-cloze-revealed")) steps.onRevealNext();
        }}
      >
        {content}
      </div>
    );
  }
  return <CardContentRenderer content={card.front} studyView />;
}

/** Card text straight on the canvas: the question, then a rule and the answer. */
export function StudyCardFace({
  card,
  cardKey,
  revealed,
  textScaleIndex,
  steps,
}: {
  card: StudyFaceCard;
  cardKey: string;
  revealed: boolean;
  textScaleIndex: number;
  /** One-by-one cards still uncovering their blanks. */
  steps?: StudyFaceSteps;
}) {
  const reducedMotion = useReducedMotion();
  const transition = motionTransition(undefined, undefined, reducedMotion ?? false);
  const answer = card.type === "cloze" ? card.extra : card.back || card.extra;
  const answerIsExtra = card.type === "cloze" || !card.back;
  // A basic card can have both; the notes go under the answer, as on the phone.
  const notes = card.type === "basic" && card.back ? card.extra : null;

  return (
    // The next card replaces the graded one at once, with no slide or fade between them.
    <div
      key={cardKey}
      className="dh-study__card"
      style={studySessionTextVars(STUDY_TEXT_SCALE_STEPS[textScaleIndex])}
    >
      <div className="dh-study__question">
        <StudyQuestion card={card} revealed={revealed} steps={steps} />
      </div>
      <AnimatePresence>
        {revealed && answer ? (
          <m.div
            key="answer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={transition}
          >
            <div className="dh-study__rule" />
            <div className={answerIsExtra ? "dh-study__extra" : "dh-study__answer"}>
              <CardContentRenderer content={answer} studyView />
            </div>
            {notes ? (
              <div className="dh-study__extra">
                <CardContentRenderer content={notes} studyView />
              </div>
            ) : null}
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Show answer, then the four grades, in the one dock at the bottom. */
export function StudyDock({
  revealed,
  onReveal,
  onGrade,
  intervals,
  disabled = false,
  steps,
}: {
  revealed: boolean;
  onReveal: () => void;
  onGrade: (grade: StudyGradeId) => void;
  intervals?: Partial<Record<StudyGradeId, string>> | null;
  disabled?: boolean;
  /** One-by-one cards: Space shows the next blank; "Show all" jumps to the answer. */
  steps?: { shown: number; total: number; onRevealAll: () => void };
}) {
  if (!revealed && steps) {
    return (
      <div className="dh-study__reveal-row">
        <button type="button" className="dh-study__show" onClick={onReveal}>
          Reveal next
          <span className="dh-study__show-count">
            {steps.shown + 1} of {steps.total}
          </span>
          <kbd className="dh-kbd">Space</kbd>
        </button>
        <button
          type="button"
          className="dh-study__show-all"
          onClick={steps.onRevealAll}
          title="Show every blank and the answer"
        >
          Show all
          <kbd className="dh-kbd">,</kbd>
        </button>
      </div>
    );
  }
  if (!revealed) {
    return (
      <button type="button" className="dh-study__show" onClick={onReveal}>
        Show answer
        <kbd className="dh-kbd">Space</kbd>
      </button>
    );
  }
  return (
    <div className="dh-study__grades">
      {STUDY_GRADES.map((grade) => {
        // Space/Enter grade Good. Say so in the tooltip rather than shading the button,
        // which reads as a suggested answer and nudges the grade.
        const hint = grade.id === "good" ? `${grade.hint}. Space or Enter` : grade.hint;
        return (
          <button
            key={grade.id}
            type="button"
            className="dh-study__grade"
            title={hint}
            aria-label={`${grade.label}. ${hint}`}
            onClick={() => onGrade(grade.id)}
            disabled={disabled}
          >
            <em aria-hidden>{grade.rating}</em>
            {grade.label}
            <small>{intervals?.[grade.id] ?? " "}</small>
            <u style={{ background: grade.color }} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

export function StudyMeta({
  left,
  center,
  right,
  spread = false,
}: {
  left?: ReactNode;
  center?: ReactNode;
  right?: ReactNode;
  /** Lets a long left note take the room it needs, rather than a third of the row. */
  spread?: boolean;
}) {
  return (
    <div className={`dh-study__meta${spread ? " dh-study__meta--spread" : ""}`}>
      <div>{left}</div>
      <div className="dh-study__meta-center">{center}</div>
      <div className="dh-study__meta-right">{right}</div>
    </div>
  );
}

export function StudyError({ message }: { message: string | null }) {
  const reducedMotion = useReducedMotion();
  const transition = motionTransition(undefined, undefined, reducedMotion ?? false);
  return (
    <AnimatePresence>
      {message ? (
        <m.div
          key="study-error"
          className="dh-study__error"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={transition}
          role="alert"
        >
          {message}
        </m.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * The session while cards load. With `panelOpen` (more cards loading mid-session
 * with Hint, Explain or Edit open) the panel's column and frame stay where they
 * are, at the dragged width, so nothing jumps before the next card fills it.
 */
export function StudySkeleton({ panelOpen = false }: { panelOpen?: boolean } = {}) {
  return (
    <StudyFrame
      busy
      header={
        <div className="dh-study__top">
          <div className="dh-study__bar">
            <SkeletonBar width={180} height={12} />
            <div className="dh-study__progress" />
          </div>
        </div>
      }
      card={
        <div className="dh-study__card dh-study__card--skeleton">
          <SkeletonBar width="72%" height={26} radius={8} />
          <SkeletonBar width="48%" height={26} radius={8} />
        </div>
      }
      dock={<SkeletonBar width="100%" height={56} radius={13} />}
      meta={<div className="dh-study__meta" />}
      panel={
        panelOpen ? (
          <aside className="dh-panel dh-panel--float dh-study__panel" data-carried aria-hidden />
        ) : undefined
      }
    />
  );
}

/** A centred full-screen state: load failures, plan closed, budget reached. */
export function StudyMessage({
  icon,
  title,
  body,
  children,
}: {
  icon?: string;
  title?: string;
  body?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="dh-study">
      <FadeIn className="dh-study__done">
        {icon ? <i className={`${icon} dh-study__done-icon`} aria-hidden /> : null}
        {title ? <h1 className="dh-title">{title}</h1> : null}
        {body ? <p className="dh-study__done-sub">{body}</p> : null}
        <div className="dh-study__done-actions">{children}</div>
      </FadeIn>
    </div>
  );
}
