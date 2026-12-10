"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { creditsForCards, type AgentPickItem, type QualityLevel, type WebSource } from "@deephaus/shared";
import type { AgentOutline } from "@/lib/create-agent/events";
import { getPlanCreditAllowance } from "@/lib/billing/plans";
import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";
import { PickListCard, QuestionCard, ReviewCard, TaskList } from "@/components/create/agent-cards";
import type { ReplyRating } from "@/lib/create-agent/feedback";
import { cutShortStep, endedMidStep, summarizeSteps } from "@/lib/create-agent/steps";
import { shortTaskError } from "@/lib/background-tasks/task-error";
import {
  estimateTaskEtaMs,
  formatTaskEta,
  taskPhaseLabel,
  type BackgroundTask,
} from "@/lib/background-tasks/context";
import { isAiCreditsExhaustedMessage, usageLimitMessage } from "@/lib/credits/exhausted-message";
import { useUsageLimitCopy } from "@/lib/credits/use-usage-limit";
import { taskJobIds } from "@/lib/create/new-card-review";
import { useStickToBottom } from "@/lib/chat/use-stick-to-bottom";
import { GenerationProgress } from "@/components/create/generation-progress";
import {
  ChatActions,
  ChatCopyButton,
  ChatFeedbackButtons,
  ChatJumpButton,
  ChatSources,
  ChatText,
  ChatThinking,
} from "@/components/chat/chat-bits";

export type {
  CreateAgentChanges as AgentChanges,
  CreateAgentMessage as AgentThreadMessage,
  CreateThreadMessage as ThreadMessage,
  CreateThreadSourceRef as ThreadSourceRef,
} from "@deephaus/shared";
import { agentChangesText } from "@deephaus/shared";
import type {
  CreateAgentChanges as AgentChanges,
  CreateAgentMessage as AgentThreadMessage,
  CreateThreadMessage as ThreadMessage,
} from "@deephaus/shared";

/** About this many cards, in words: "about 40 cards". */
function aboutCards(count: number): string {
  return `about ${count} ${count === 1 ? "card" : "cards"}`;
}

/**
 * What writing `cards` cards takes out of a month's usage, in words: "about 4%
 * of your monthly usage". Empty when it rounds to nothing worth saying.
 */
export function usageShareText(cards: number, level: QualityLevel, monthlyAllowance: number): string {
  if (cards <= 0 || monthlyAllowance <= 0) return "";
  const share = (creditsForCards(cards, level) / monthlyAllowance) * 100;
  if (share < 1) return "under 1% of your monthly usage";
  if (share > 100) return "more than your monthly usage";
  return `about ${Math.round(share)}% of your monthly usage`;
}

/**
 * A long source's sections as a checklist, like the plan Claude shows before a
 * big job: tick what to cover, see roughly how many cards it makes and how
 * much of the month's usage that is, generate.
 */
function OutlineChecklist({
  outline,
  generated,
  disabled,
  qualityLevel,
  onGenerate,
  onShowSection,
}: {
  outline: AgentOutline;
  generated: number[];
  disabled?: boolean;
  /** The composer's quality level, for the usage estimate. */
  qualityLevel?: QualityLevel;
  onGenerate: (sections: number[]) => void;
  /** Open the source at a section's first passage. */
  onShowSection?: (snippet: string) => void;
}) {
  const done = new Set(generated);
  const [picked, setPicked] = useState<Set<number>>(
    () => new Set(outline.sections.map((_, index) => index).filter((index) => !done.has(index))),
  );
  const open = outline.sections.map((_, index) => index).filter((index) => !done.has(index));
  const chosen = open.filter((index) => picked.has(index));
  const cards = chosen.reduce((sum, index) => sum + outline.sections[index]!.cards, 0);
  const allPicked = open.length > 0 && chosen.length === open.length;
  const allowance = getPlanCreditAllowance(useOptionalAppShellUser()?.plan ?? "basic");
  const usage = qualityLevel ? usageShareText(cards, qualityLevel, allowance) : "";
  const toggle = (index: number) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  return (
    <div className="dhc-outline" role="group" aria-label={`Sections of ${outline.sourceTitle}`}>
      <div className="dhc-outline__head">
        <i className="ri-list-check-2" aria-hidden />
        <span className="dhc-outline__title">{outline.sourceTitle}</span>
        {open.length > 1 ? (
          <button
            type="button"
            className="dhc-link"
            onClick={() => setPicked(allPicked ? new Set() : new Set(open))}
          >
            {allPicked ? "Clear" : "Select all"}
          </button>
        ) : null}
      </div>
      <ul className="dhc-outline__list">
        {outline.sections.map((section, index) => {
          const isDone = done.has(index);
          return (
            <li key={index}>
              <label className={isDone ? "is-done" : undefined}>
                <input
                  type="checkbox"
                  checked={isDone || picked.has(index)}
                  disabled={isDone || disabled}
                  onChange={() => toggle(index)}
                />
                <span className="dhc-outline__name">
                  <span>{section.title}</span>
                  {section.where ? <span className="dhc-outline__where">{section.where}</span> : null}
                </span>
                <span className="dhc-outline__cards">{isDone ? "Generating" : `~${section.cards}`}</span>
              </label>
              {section.snippet && onShowSection ? (
                <button
                  type="button"
                  className="dhc-outline__show"
                  aria-label={`Show “${section.title}” in the source`}
                  title="Show in source"
                  onClick={() => onShowSection(section.snippet!)}
                >
                  <i className="ri-arrow-right-up-line" aria-hidden />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open.length > 0 ? (
        <div className="dhc-outline__foot">
          <span>
            {chosen.length === 0
              ? "Pick the sections to make cards from."
              : `${chosen.length} of ${outline.sections.length} sections · ${aboutCards(cards)}${usage ? ` · ${usage}` : ""}`}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={disabled || chosen.length === 0}
            onClick={() => onGenerate(chosen)}
          >
            Generate
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Tappable replies under the newest assistant message. */
function SuggestedReplies({ replies, onPick }: { replies: string[]; onPick: (text: string) => void }) {
  return (
    <div className="dhc-suggestions" aria-label="Suggested replies">
      {replies.map((reply) => (
        <button key={reply} type="button" className="dhc-suggestion" onClick={() => onPick(reply)}>
          {reply}
        </button>
      ))}
    </div>
  );
}

function cardCount(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/** "Edited 3 cards · added 2" for a finished agent message. */
export { agentChangesText };

/** What a reply changed, sources it added first: "Added 1 source · added 12 cards". */
export function agentChangesLine(message: Pick<Extract<ThreadMessage, { kind: "agent" }>, "changes" | "addedSources">): string {
  const cards = agentChangesText(message.changes);
  const count = message.addedSources?.length ?? 0;
  if (count === 0) return cards;
  const sources = `Added ${count} ${count === 1 ? "source" : "sources"}`;
  return cards ? `${sources} · ${cards.charAt(0).toLowerCase()}${cards.slice(1)}` : sources;
}

/**
 * What the assistant did, as one line like Claude: the current step while it
 * works, then a past-tense summary. Click to see every step.
 */
function AgentSteps({ steps, working, cutShort }: { steps: string[]; working: boolean; cutShort: boolean }) {
  const [open, setOpen] = useState(false);
  const label = working ? steps[steps.length - 1] : summarizeSteps(steps, { cutShort });
  return (
    <div className="dhc-agent__activity" data-open={open || undefined}>
      <button
        type="button"
        className="dhc-agent__activity-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {working ? <span className="dh-spinner" aria-hidden /> : null}
        <span className={working ? "dh-shimmer-text" : undefined}>{label}</span>
        <i className="ri-arrow-down-s-line dhc-agent__activity-chevron" aria-hidden />
      </button>
      {open ? (
        <ol className="dhc-agent__steps" aria-label="Steps">
          {steps.map((step, index) => {
            const last = index === steps.length - 1;
            const active = working && last;
            const cut = cutShort && last;
            return (
              <li key={index} className={active ? "is-active" : undefined}>
                {active ? (
                  <span className="dh-spinner" aria-hidden />
                ) : (
                  <i className={cut ? "ri-stop-circle-line" : "ri-check-line"} aria-hidden />
                )}
                <span>{cut ? cutShortStep(step) : step}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

function AgentReply({
  message,
  latest,
  undoing,
  busy,
  onUndo,
  onOpenBilling,
  onSuggestion,
  onGenerateOutline,
  onRate,
  onShowSource,
  onUsePickList,
  onAcceptProposals,
  onSkipProposals,
  applyingProposals,
  onRetry,
  qualityLevel,
  newCards,
  onReviewNew,
}: {
  message: AgentThreadMessage;
  /** The newest message in the thread: its actions stay visible. */
  latest: boolean;
  undoing?: boolean;
  /** Something is running, so new requests wait. */
  busy?: boolean;
  onUndo: () => void;
  onOpenBilling: () => void;
  onSuggestion?: (text: string) => void;
  onGenerateOutline?: (sections: number[]) => void;
  onRate?: (rating: ReplyRating) => void;
  onShowSource?: (sourceId: string, snippet: string) => void;
  onUsePickList?: (items: AgentPickItem[]) => void;
  onAcceptProposals?: (ids: string[]) => void;
  onSkipProposals?: (ids: string[]) => void;
  applyingProposals?: ReadonlySet<string>;
  /** Run the message before this reply again, replacing it. */
  onRetry?: () => void;
  qualityLevel?: QualityLevel;
  /** New cards not opened yet, shown under the newest reply that added cards. */
  newCards?: number;
  onReviewNew?: () => void;
}) {
  const running = message.status === "running";
  const changes = agentChangesLine(message);
  const asking = latest && !running && Boolean(message.question) && Boolean(onSuggestion);
  // A card under the reply is the next step; suggested replies would compete with it.
  const carded = Boolean(message.review || message.picklist || message.question);
  return (
    <div className="dhc-msg dhc-msg--assistant dhc-agent">
      {message.steps.length > 0 ? (
        <AgentSteps steps={message.steps} working={running && !message.text} cutShort={endedMidStep(message)} />
      ) : null}
      {running && !message.text && message.steps.length === 0 ? <ChatThinking /> : null}
      {message.tasks?.length ? <TaskList tasks={message.tasks} /> : null}
      {message.text ? <ChatText text={message.text} /> : null}
      {!running ? <ChatSources sources={message.sources} /> : null}
      {message.status === "error" ? (
        <Failure message={message.error ?? "The assistant ran into a problem."} onOpenBilling={onOpenBilling} />
      ) : null}
      {message.stopped ? <p className="dhc-agent__stopped">You stopped this reply.</p> : null}
      {!running && (changes || message.canUndo) ? (
        <div className="dhc-agent__changes">
          {changes ? <span className={message.undone ? "is-undone" : undefined}>{changes}</span> : null}
          {message.undone ? <span>Undone</span> : null}
          {message.canUndo ? (
            <button type="button" className="dhc-link" disabled={undoing} onClick={onUndo}>
              {undoing ? "Undoing…" : "Undo"}
            </button>
          ) : null}
        </div>
      ) : null}
      {!running && newCards && newCards > 0 && onReviewNew ? (
        <div className="dhc-chips">
          <button type="button" className="dhc-chip" onClick={onReviewNew}>
            <span className="dhc-new-dot" aria-hidden />
            {newCards} new {newCards === 1 ? "card" : "cards"}
            <span className="dhc-chip__hint">Show</span>
          </button>
        </div>
      ) : null}
      {!running && message.outline && onGenerateOutline ? (
        <OutlineChecklist
          outline={message.outline}
          generated={message.outlineGenerated ?? []}
          disabled={busy}
          qualityLevel={qualityLevel}
          onGenerate={onGenerateOutline}
          onShowSection={onShowSource ? (snippet) => onShowSource(message.outline!.sourceId, snippet) : undefined}
        />
      ) : null}
      {!running && message.review && onAcceptProposals && onSkipProposals ? (
        <ReviewCard
          review={message.review}
          state={message.reviewState ?? {}}
          applying={applyingProposals}
          onAccept={onAcceptProposals}
          onSkip={onSkipProposals}
        />
      ) : null}
      {!running && message.picklist && onUsePickList ? (
        <PickListCard list={message.picklist} used={message.picklistUsed} disabled={busy || !latest} onUse={onUsePickList} />
      ) : null}
      {asking ? <QuestionCard question={message.question!} disabled={busy} onAnswer={onSuggestion!} /> : null}
      {!running && message.exam ? (
        <a className="dhc-chip dhc-agent__exam" href={`/exams/${message.exam.id}`}>
          <i className="ri-calendar-check-line" aria-hidden />
          {message.exam.name}
          <span className="dhc-chip__hint">Open exam</span>
        </a>
      ) : null}
      {!running && !message.undone && message.addedSources?.length ? (
        <div className="dhc-agent__added">
          {message.addedSources.map((source) => (
            <button
              key={source.id}
              type="button"
              className="dhc-chip dhc-agent__source"
              title={source.url ?? source.title}
              onClick={() => onShowSource?.(source.id, "")}
            >
              <i className={source.type === "youtube" ? "ri-youtube-line" : "ri-global-line"} aria-hidden />
              <span className="dhc-agent__source-title">{source.title}</span>
              <span className="dhc-chip__hint">Open source</span>
            </button>
          ))}
        </div>
      ) : null}
      {!running && (message.text.trim() || onRetry) ? (
        <ChatActions latest={latest}>
          {message.text.trim() ? <ChatCopyButton text={message.text.trim()} /> : null}
          {onRetry ? (
            <button type="button" className="dh-chat-action" aria-label="Try again" title="Try again" onClick={onRetry}>
              <i className="ri-refresh-line" aria-hidden />
            </button>
          ) : null}
          {onRate && message.status === "done" && message.text.trim() ? (
            <ChatFeedbackButtons rating={message.feedback?.rating} onRate={onRate} />
          ) : null}
        </ChatActions>
      ) : null}
      {latest && !running && !busy && !carded && message.suggestions?.length && onSuggestion ? (
        <SuggestedReplies replies={message.suggestions} onPick={onSuggestion} />
      ) : null}
    </div>
  );
}

type Props = {
  messages: ThreadMessage[];
  /** Latest known state of every task referenced by the thread. */
  tasks: ReadonlyMap<string, BackgroundTask>;
  /** Shown above the first message (deck summary, suggestions). */
  intro?: ReactNode;
  undoing?: boolean;
  onUndoEdit: (messageId: string) => void;
  onOpenBilling: () => void;
  /** Generation runs with cards not opened yet. */
  reviewJobIds?: ReadonlySet<string>;
  /** Cards not opened yet, from runs and from the assistant's own writing. */
  newCardCount?: number;
  /** Show just the new cards in the list. */
  onReviewNew?: () => void;
  /** Something is running, so suggestions and the outline wait. */
  busy?: boolean;
  /** Send a suggested reply as the next message. */
  onSuggestion?: (text: string) => void;
  /** Generate from the picked sections of an agent message's outline. */
  onGenerateOutline?: (messageId: string, sections: number[]) => void;
  /** Thumbs up or down on an agent reply. */
  onRate?: (messageId: string, rating: ReplyRating) => void;
  /** Open a source at a passage (an outline section's start). */
  onShowSource?: (sourceId: string, snippet: string) => void;
  /** Fronts of the newest cards each running generation has saved, by task id. */
  taskPreviews?: ReadonlyMap<string, string[]>;
  /** Stop one running generation. */
  onStopTask?: (task: BackgroundTask) => void | Promise<void>;
  /** Carry on a run that ended with sections unwritten. */
  onContinueTask?: (task: BackgroundTask) => void;
  /** Send the items ticked in an agent message's pick list. */
  onUsePickList?: (messageId: string, items: AgentPickItem[]) => void;
  /** Accept or skip changes an agent message suggested. */
  onAcceptProposals?: (messageId: string, ids: string[]) => void;
  onSkipProposals?: (messageId: string, ids: string[]) => void;
  /** Suggested changes being applied right now, by proposal id. */
  applyingProposals?: ReadonlySet<string>;
  /** The newest message, when it can be edited and sent again, and its reply tried again. */
  resendable?: { userId: string; replyId: string } | null;
  onResend?: (userMessageId: string, text?: string) => void;
  /** The composer's quality level, for usage estimates. */
  qualityLevel?: QualityLevel;
};

/** Your own message, with a pencil to reword it and send it again while it is the newest. */
function UserMessage({
  message,
  onEdit,
}: {
  message: Extract<ThreadMessage, { role: "user" }>;
  onEdit?: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.text);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing) return;
    const field = fieldRef.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing]);
  const send = () => {
    const text = draft.trim();
    if (!text || !onEdit) return;
    setEditing(false);
    onEdit(text);
  };
  if (editing && onEdit) {
    return (
      <div className="dhc-msg dhc-msg--user dhc-msg--editing">
        <textarea
          ref={fieldRef}
          className="dhc-msg__edit"
          aria-label="Edit your message"
          rows={Math.min(8, Math.max(2, draft.split("\n").length))}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setEditing(false);
              setDraft(message.text);
            } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
        />
        <div className="dhc-msg__edit-actions">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              setEditing(false);
              setDraft(message.text);
            }}
          >
            Cancel
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={!draft.trim()} onClick={send}>
            Send
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="dhc-msg-row dhc-msg-row--user">
      {onEdit ? (
        <button
          type="button"
          className="dh-chat-action dhc-msg__edit-button"
          aria-label="Edit message"
          title="Edit and send again"
          onClick={() => {
            setDraft(message.text);
            setEditing(true);
          }}
        >
          <i className="ri-pencil-line" aria-hidden />
        </button>
      ) : null}
      <div className="dhc-msg dhc-msg--user">
        {message.sources.length > 0 || message.scope ? (
          <div className="dhc-msg__refs">
            {message.scope ? (
              <span className="dhc-ref dhc-ref--scope">
                <i className="ri-checkbox-multiple-line" aria-hidden />
                <span>{message.scope}</span>
              </span>
            ) : null}
            {message.sources.map((source, index) => (
              <span key={index} className="dhc-ref" title={source.label}>
                <i className={source.icon} aria-hidden />
                <span>{source.label}</span>
              </span>
            ))}
          </div>
        ) : null}
        {message.text ? <div>{message.text}</div> : null}
      </div>
    </div>
  );
}

function Working({ label, meta, progress }: { label: string; meta?: string | null; progress?: number }) {
  return (
    <div className="dhc-task dhc-task--running" role="status">
      <div className="dhc-task__body">
        <div className="dh-shimmer-text">{label}</div>
        {meta ? <div className="dhc-task__meta">{meta}</div> : null}
        {progress != null ? (
          <div className="dhc-progress" aria-hidden>
            <span style={{ width: `${Math.min(100, Math.max(4, progress))}%` }} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Done({ children, generated }: { children: ReactNode; generated?: boolean }) {
  if (!generated) return <div>{children}</div>;
  return (
    <div className="dhc-gen-done">
      <i className="ri-checkbox-circle-fill" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

function Failure({
  message,
  onOpenBilling,
  onContinue,
}: {
  message: string;
  onOpenBilling: () => void;
  /** The run kept the sections it had not written: carry on over them. */
  onContinue?: () => void;
}) {
  const limitReached = isAiCreditsExhaustedMessage(message);
  const limit = useUsageLimitCopy();
  return (
    <div className="dhc-task dhc-task--error" role="alert">
      <i className="ri-error-warning-line dhc-task__warn" aria-hidden />
      <div className="dhc-task__body">
        {limitReached ? limit.message : message}
        {limitReached ? (
          <>
            {" "}
            <button type="button" className="dhc-link" onClick={onOpenBilling}>
              {limit.actionLabel}
            </button>
          </>
        ) : null}
        {onContinue ? (
          <>
            {" "}
            <button type="button" className="dhc-link" onClick={onContinue}>
              Continue
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What a run that ended short offers: carry on over the sections it left and,
 * when the usage limit is what ended it, a way to a higher one.
 */
function RunNoteActions({
  limitReached,
  onContinue,
  onOpenBilling,
}: {
  limitReached: boolean;
  onContinue?: () => void;
  onOpenBilling: () => void;
}) {
  const limit = useUsageLimitCopy();
  if (!onContinue && !limitReached) return null;
  return (
    <>
      {onContinue ? (
        <>
          {" "}
          <button type="button" className="dhc-link" onClick={onContinue}>
            Continue
          </button>
        </>
      ) : null}
      {limitReached ? (
        <>
          {" "}
          <button type="button" className="dhc-link" onClick={onOpenBilling}>
            {limit.actionLabel}
          </button>
        </>
      ) : null}
    </>
  );
}

function TaskRow({
  task,
  label,
  topic,
  previews,
  onStop,
  onContinue,
  onOpenBilling,
}: {
  task: BackgroundTask;
  label?: string;
  topic?: boolean;
  previews?: string[];
  onStop?: () => void | Promise<void>;
  /** Carry on a run that ended with sections unwritten. */
  onContinue?: () => void;
  onOpenBilling: () => void;
}) {
  const title = label ?? task.title;
  const continueRun = task.continueJobId ? onContinue : undefined;
  if (task.status === "running") {
    return <GenerationProgress task={task} title={title} previews={previews} onStop={onStop} />;
  }
  if (task.status === "failed") {
    return (
      <Failure
        message={shortTaskError(task.error?.trim() || `${title} failed. Please try again.`)}
        onOpenBilling={onOpenBilling}
        onContinue={continueRun}
      />
    );
  }
  if (task.kind === "source") {
    return (
      <Done>
        Added <strong>{title}</strong> to this deck&apos;s sources.
      </Done>
    );
  }
  const count = task.cardsAdded ?? 0;
  if (task.stopped) {
    return (
      <Done>
        Stopped.{" "}
        {count > 0 ? (
          <>
            Kept the <strong>{count} {count === 1 ? "card" : "cards"}</strong> finished so far.
          </>
        ) : (
          "No cards were added."
        )}
        <RunNoteActions limitReached={false} onContinue={continueRun} onOpenBilling={onOpenBilling} />
      </Done>
    );
  }
  // What the run left out (sections the model failed on, or the usage limit
  // came before), so it isn't read as full coverage, and the way to finish it.
  const note =
    task.note || continueRun ? (
      <>
        {task.note ? <> {task.note}</> : null}
        <RunNoteActions
          limitReached={isAiCreditsExhaustedMessage(task.note)}
          onContinue={continueRun}
          onOpenBilling={onOpenBilling}
        />
      </>
    ) : null;
  if (count === 0) {
    return <Done>No new cards. This deck already covers everything here.{note}</Done>;
  }
  // Titles can already end in "…" or a full stop; the sentence adds its own.
  const subject = title.trim().replace(/[.…\s]+$/, "");
  return (
    <Done generated>
      Generated <strong>{count} {count === 1 ? "card" : "cards"}</strong>
      {subject ? (
        <>
          {topic ? " on " : " from "}
          {subject}
        </>
      ) : null}
      .{note}
    </Done>
  );
}

/** Conversation column of the Create page. */
export function CreateThread({
  messages,
  tasks,
  intro,
  undoing,
  onUndoEdit,
  onOpenBilling,
  reviewJobIds,
  newCardCount = 0,
  onReviewNew,
  busy,
  onSuggestion,
  onGenerateOutline,
  onRate,
  onShowSource,
  taskPreviews,
  onStopTask,
  onContinueTask,
  onUsePickList,
  onAcceptProposals,
  onSkipProposals,
  applyingProposals,
  resendable,
  onResend,
  qualityLevel,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const last = messages[messages.length - 1];
  const lastId = last?.id;
  // Follows replies while you're at the bottom; scroll up and it stays put.
  const { atBottom, scrollToBottom } = useStickToBottom(scrollRef);
  /** The newest reply that added cards, where the count of cards not opened yet sits. */
  const addedReplyId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!;
      if (message.role === "assistant" && message.kind === "agent" && (message.changes?.added ?? 0) > 0 && !message.undone) {
        return message.id;
      }
    }
    return null;
  }, [messages]);

  // Sending a message brings you back to the newest, like Claude.
  useEffect(() => {
    if (last?.role === "user") scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId]);

  return (
    <div ref={scrollRef} className="dhc-thread" aria-live="polite">
      {intro}
      {messages.map((message) => {
        if (message.role === "user") {
          return (
            <UserMessage
              key={message.id}
              message={message}
              onEdit={onResend && resendable?.userId === message.id ? (text) => onResend(message.id, text) : undefined}
            />
          );
        }

        if (message.kind === "agent") {
          return (
            <AgentReply
              key={message.id}
              message={message}
              latest={message.id === lastId}
              undoing={undoing}
              busy={busy}
              onUndo={() => onUndoEdit(message.id)}
              onOpenBilling={onOpenBilling}
              onSuggestion={onSuggestion}
              onGenerateOutline={onGenerateOutline ? (sections) => onGenerateOutline(message.id, sections) : undefined}
              onRate={onRate ? (rating) => onRate(message.id, rating) : undefined}
              onShowSource={onShowSource}
              onUsePickList={onUsePickList ? (items) => onUsePickList(message.id, items) : undefined}
              onAcceptProposals={onAcceptProposals ? (ids) => onAcceptProposals(message.id, ids) : undefined}
              onSkipProposals={onSkipProposals ? (ids) => onSkipProposals(message.id, ids) : undefined}
              applyingProposals={applyingProposals}
              onRetry={onResend && resendable?.replyId === message.id ? () => onResend(resendable.userId) : undefined}
              qualityLevel={qualityLevel}
              newCards={message.id === addedReplyId ? newCardCount : 0}
              onReviewNew={onReviewNew}
            />
          );
        }

        if (message.kind === "note") {
          return (
            <div key={message.id} className="dhc-msg dhc-msg--assistant">
              {message.tone === "error" ? (
                <Failure message={message.text} onOpenBilling={onOpenBilling} />
              ) : (
                message.text
              )}
            </div>
          );
        }

        if (message.kind === "edit") {
          return (
            <div key={message.id} className="dhc-msg dhc-msg--assistant">
              {message.status === "running" ? (
                <Working label={`Editing ${message.scopeLabel}…`} />
              ) : message.status === "error" ? (
                <Failure
                  message={message.error ?? "The assistant could not edit these cards."}
                  onOpenBilling={onOpenBilling}
                />
              ) : (
                <Done>
                  {message.updated === 0 ? (
                    "No cards needed changes."
                  ) : (
                    <>
                      Updated{" "}
                      <strong>
                        {message.updated} {message.updated === 1 ? "card" : "cards"}
                      </strong>
                      .
                    </>
                  )}
                  {message.summary ? <> {message.summary}</> : null}
                  {message.canUndo ? (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="dhc-link"
                        disabled={undoing}
                        onClick={() => onUndoEdit(message.id)}
                      >
                        {undoing ? "Undoing…" : "Undo"}
                      </button>
                    </>
                  ) : null}
                </Done>
              )}
            </div>
          );
        }

        const rows = message.taskIds
          .map((id) => tasks.get(id))
          .filter((task): task is BackgroundTask => Boolean(task));
        const settled = rows.length > 0 && rows.every((task) => task.status !== "running");
        const wroteCards = rows.some(
          (task) => task.kind === "generation" && task.status === "ready" && task.cardsAdded,
        );
        const waiting = rows.filter(
          (task) =>
            task.kind === "generation" &&
            task.status === "ready" &&
            // A run over several sources has a job per source.
            taskJobIds(task).some((jobId) => reviewJobIds?.has(jobId)),
        );
        const waitingCards = waiting.reduce((sum, task) => sum + (task.cardsAdded ?? 0), 0);
        return (
          <div key={message.id} className="dhc-msg dhc-msg--assistant">
            {rows.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                label={message.labels?.[task.id]}
                topic={message.topic}
                previews={taskPreviews?.get(task.id)}
                onStop={onStopTask && task.kind === "generation" && task.jobId ? () => onStopTask(task) : undefined}
                onContinue={onContinueTask ? () => onContinueTask(task) : undefined}
                onOpenBilling={onOpenBilling}
              />
            ))}
            {message.pendingGeneration && settled ? (
              <Working label="Getting ready to generate cards…" />
            ) : null}
            {settled && waitingCards > 0 && onReviewNew ? (
              <div className="dhc-chips">
                <button type="button" className="dhc-chip" onClick={onReviewNew}>
                  <span className="dhc-new-dot" aria-hidden />
                  {waitingCards} new {waitingCards === 1 ? "card" : "cards"}
                  <span className="dhc-chip__hint">Show</span>
                </button>
              </div>
            ) : null}
            {settled && wroteCards && !message.pendingGeneration && message.id === lastId ? (
              <p className="dhc-msg__followup">
                Tell me what to change, or add another source.
              </p>
            ) : null}
          </div>
        );
      })}
      <ChatJumpButton visible={!atBottom} onClick={() => scrollToBottom()} />
    </div>
  );
}

export type ThreadLine = { text: string; working: boolean; error: boolean };

function firstLine(text: string): string {
  return text.trim().split(/\n+/)[0]?.trim() ?? "";
}

function cardsText(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/** What one task says right now, in a single line. */
export function taskLine(task: BackgroundTask, label: string | undefined, topic: boolean | undefined): ThreadLine {
  const title = (label ?? task.title).trim().replace(/[.…\s]+$/, "");
  if (task.status === "running") {
    const soFar = task.cardsAdded ? ` · ${task.cardsAdded} so far` : "";
    return { text: `${taskPhaseLabel(task)}${soFar}`, working: true, error: false };
  }
  if (task.status === "failed") {
    const message = shortTaskError(task.error?.trim() || `${title} failed. Please try again.`);
    return {
      text: isAiCreditsExhaustedMessage(message) ? usageLimitMessage() : message,
      working: false,
      error: true,
    };
  }
  if (task.kind === "source") return { text: `Added ${title} to this deck's sources`, working: false, error: false };
  const count = task.cardsAdded ?? 0;
  if (task.stopped) {
    return {
      text: count > 0 ? `Stopped. Kept ${cardsText(count)}` : "Stopped. No cards were added",
      working: false,
      error: false,
    };
  }
  if (count === 0) return { text: "No new cards. This deck already covers it", working: false, error: false };
  return {
    text: `Added ${cardsText(count)}${title ? `${topic ? " on " : " from "}${title}` : ""}`,
    working: false,
    error: false,
  };
}

/**
 * The latest reply as one line, for the strip above the composer while the
 * conversation itself is out of view. Null before the assistant has said anything.
 */
export function latestThreadLine(
  messages: ThreadMessage[],
  tasks: ReadonlyMap<string, BackgroundTask>,
): ThreadLine | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant") continue;
    if (message.kind === "note") {
      return { text: message.text, working: false, error: message.tone === "error" };
    }
    if (message.kind === "agent") {
      if (message.status === "running") {
        const step = message.steps[message.steps.length - 1];
        return { text: message.text.trim() ? firstLine(message.text) : step ? `${step}…` : "Thinking…", working: true, error: false };
      }
      if (message.status === "error") {
        return { text: message.error ?? "The assistant ran into a problem.", working: false, error: true };
      }
      return { text: firstLine(message.text) || agentChangesText(message.changes) || "Done", working: false, error: false };
    }
    if (message.kind === "edit") {
      if (message.status === "running") return { text: `Editing ${message.scopeLabel}…`, working: true, error: false };
      if (message.status === "error") {
        return { text: message.error ?? "The assistant could not edit these cards.", working: false, error: true };
      }
      const text = message.updated === 0 ? "No cards needed changes" : `Updated ${cardsText(message.updated ?? 0)}`;
      return { text, working: false, error: false };
    }
    const rows = message.taskIds
      .map((id) => tasks.get(id))
      .filter((task): task is BackgroundTask => Boolean(task));
    const running = rows.find((task) => task.status === "running");
    if (running) return taskLine(running, message.labels?.[running.id], message.topic);
    if (message.pendingGeneration) return { text: "Getting ready to generate cards…", working: true, error: false };
    const failed = rows.find((task) => task.status === "failed");
    if (failed) return taskLine(failed, message.labels?.[failed.id], message.topic);
    // A run that wrote cards says more than the source upload that fed it.
    const last = rows.find((task) => task.kind === "generation") ?? rows[rows.length - 1];
    if (last) return taskLine(last, message.labels?.[last.id], message.topic);
  }
  return null;
}
