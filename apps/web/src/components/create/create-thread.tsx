"use client";

import { useEffect, useRef, type ReactNode } from "react";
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

export type ThreadSourceRef = { icon: string; label: string };

/**
 * One entry in the Create conversation. The thread is a client-side record of
 * this session: user requests, live background-task progress, and edit results.
 */
export type ThreadMessage =
  | {
      id: string;
      role: "user";
      text: string;
      sources: ThreadSourceRef[];
      /** Cards the message was scoped to, e.g. "3 selected cards". */
      scope?: string;
    }
  | {
      id: string;
      role: "assistant";
      kind: "tasks";
      taskIds: string[];
      /** Shown while sources finish processing before generation starts. */
      pendingGeneration?: boolean;
      /** Cards come from a named topic rather than a stored source. */
      topic?: boolean;
      /** What each task is working from, by task id, when its own title is less specific. */
      labels?: Record<string, string>;
    }
  | {
      id: string;
      role: "assistant";
      kind: "edit";
      status: "running" | "done" | "error";
      scopeLabel: string;
      updated?: number;
      summary?: string;
      error?: string;
      canUndo?: boolean;
    }
  | { id: string; role: "assistant"; kind: "note"; text: string; tone?: "error" }
  | AgentThreadMessage;

/** What one agent message changed in the deck. */
export type AgentChanges = { edited: number; added: number; deleted: number; generated?: boolean };

/** A reply from the card assistant: the steps it took, its answer, and what changed. */
export type AgentThreadMessage = {
  id: string;
  role: "assistant";
  kind: "agent";
  status: "running" | "done" | "error";
  text: string;
  steps: string[];
  changes?: AgentChanges;
  error?: string;
  canUndo?: boolean;
  /** Its changes were put back. */
  undone?: boolean;
};

function cardCount(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/** "Edited 3 cards · added 2" for a finished agent message. */
export function agentChangesText(changes: AgentChanges | undefined): string {
  if (!changes) return "";
  const parts = [
    changes.edited ? `edited ${cardCount(changes.edited)}` : "",
    changes.added ? `added ${cardCount(changes.added)}` : "",
    changes.deleted ? `deleted ${cardCount(changes.deleted)}` : "",
  ].filter(Boolean);
  const text = parts.join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function AgentReply({
  message,
  undoing,
  onUndo,
  onOpenBilling,
}: {
  message: AgentThreadMessage;
  undoing?: boolean;
  onUndo: () => void;
  onOpenBilling: () => void;
}) {
  const running = message.status === "running";
  const changes = agentChangesText(message.changes);
  return (
    <div className="dhc-msg dhc-msg--assistant dhc-agent">
      {message.steps.length > 0 ? (
        <ol className="dhc-agent__steps" aria-label="Steps">
          {message.steps.map((step, index) => {
            const active = running && index === message.steps.length - 1 && !message.text;
            return (
              <li key={index} className={active ? "is-active" : undefined}>
                {active ? <span className="dh-spinner" aria-hidden /> : <i className="ri-check-line" aria-hidden />}
                <span className={active ? "dh-shimmer-text" : undefined}>{step}</span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {running && !message.text && message.steps.length === 0 ? <Working label="Thinking…" /> : null}
      {message.text ? <div className="dhc-agent__text">{message.text.trim()}</div> : null}
      {message.status === "error" ? (
        <Failure message={message.error ?? "The assistant ran into a problem."} onOpenBilling={onOpenBilling} />
      ) : null}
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
  /** Show just the new cards in the list. */
  onReviewNew?: () => void;
};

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

function Done({ children }: { children: ReactNode }) {
  return <div>{children}</div>;
}

function Failure({ message, onOpenBilling }: { message: string; onOpenBilling: () => void }) {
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
      </div>
    </div>
  );
}

function TaskRow({
  task,
  label,
  topic,
  onOpenBilling,
}: {
  task: BackgroundTask;
  label?: string;
  topic?: boolean;
  onOpenBilling: () => void;
}) {
  const title = label ?? task.title;
  if (task.status === "running") {
    const eta = estimateTaskEtaMs(task);
    const soFar = task.cardsAdded ? `${task.cardsAdded} so far` : null;
    const meta = [title, soFar, eta != null ? formatTaskEta(eta) : null]
      .filter(Boolean)
      .join(" · ");
    return <Working label={taskPhaseLabel(task)} meta={meta} progress={task.progress} />;
  }
  if (task.status === "failed") {
    return (
      <Failure
        message={shortTaskError(task.error?.trim() || `${title} failed. Please try again.`)}
        onOpenBilling={onOpenBilling}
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
      </Done>
    );
  }
  // What the run left out (sections the model failed on), so it isn't read as full coverage.
  const note = task.note ? <> {task.note}</> : null;
  if (count === 0) {
    return <Done>No new cards. This deck already covers everything here.{note}</Done>;
  }
  // Titles can already end in "…" or a full stop; the sentence adds its own.
  const subject = title.trim().replace(/[.…\s]+$/, "");
  return (
    <Done>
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
  onReviewNew,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastId = messages[messages.length - 1]?.id;

  // Keep the newest message in view as the conversation grows.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [lastId, messages.length]);

  return (
    <div ref={scrollRef} className="dhc-thread" aria-live="polite">
      {intro}
      {messages.map((message) => {
        if (message.role === "user") {
          return (
            <div key={message.id} className="dhc-msg dhc-msg--user">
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
          );
        }

        if (message.kind === "agent") {
          return (
            <AgentReply
              key={message.id}
              message={message}
              undoing={undoing}
              onUndo={() => onUndoEdit(message.id)}
              onOpenBilling={onOpenBilling}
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
