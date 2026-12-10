import {
  MAX_CUSTOM_INSTRUCTIONS_CHARS,
  agentChangesText,
  feedbackHistoryNote,
  type AgentEvent,
  type AgentHistoryTurn,
  type CreateAgentMessage,
  type CreateThreadMessage,
  type SavedCreateConversation,
  type SavedCreateTask,
} from "@deephaus/shared";

/**
 * The phone's Create chat, the same conversation as the web's Create page:
 * the same saved shape (so a chat started on one opens on the other), the
 * same routing of what's sent, and the same history the assistant reads.
 * Pure, so it is easy to test.
 */

export type ChatMessage = CreateThreadMessage;
export type AgentMessage = CreateAgentMessage;

/**
 * A run the chat reports on: a live background task while the app follows it,
 * else what the saved conversation kept.
 */
export type ChatTask = SavedCreateTask & {
  progress?: number;
  phase?: string;
  jobId?: string;
  createdAt?: number;
  projectId?: string;
};

const YOUTUBE_URL = /^(https?:\/\/)?(www\.|m\.|music\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)\/\S+$/i;
const WEB_URL = /^(https?:\/\/\S+|www\.\S+\.\S+)$/i;

/** Where a message goes: the assistant, or (for a link or long notes) a source to make cards from. */
export type ChatRoute = "message" | "notes" | "youtube" | "website";

/**
 * As on the web: a link becomes a source; text too long to be an instruction
 * is study material in its own right; everything else goes to the assistant,
 * which works out what was meant.
 */
export function classifyChatInput(input: string): ChatRoute | null {
  const text = input.trim();
  if (!text) return null;
  if (YOUTUBE_URL.test(text)) return "youtube";
  if (WEB_URL.test(text)) return "website";
  if (text.length > MAX_CUSTOM_INSTRUCTIONS_CHARS) return "notes";
  return "message";
}

let counter = 0;
export function messageId(): string {
  counter += 1;
  return `m-${Date.now().toString(36)}-${counter.toString(36)}`;
}

function cardsText(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

export type TaskLine = { text: string; working: boolean; error: boolean };

/** A run as one line: what it's doing, or what it came to. Mirrors the web's wording. */
export function taskLine(task: ChatTask, label?: string, topic?: boolean): TaskLine {
  const title = (label ?? task.title).trim().replace(/[.…\s]+$/, "");
  if (task.status === "running") {
    const soFar = task.cardsAdded ? ` · ${task.cardsAdded} so far` : "";
    return { text: `${generationPhaseText(task)}${soFar}`, working: true, error: false };
  }
  if (task.status === "failed") {
    return { text: task.error?.trim() || `${title} failed. Please try again.`, working: false, error: true };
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

/** What a run is doing, in words: reading, then writing once cards arrive. */
export function generationPhaseText(task: Pick<ChatTask, "phase" | "cardsAdded" | "kind">): string {
  switch (task.phase) {
    case "uploading":
      return "Uploading";
    case "extracting":
      return "Reading the source";
    case "chunking":
      return "Preparing the source";
    default:
      return (task.cardsAdded ?? 0) > 0 ? "Writing cards" : "Planning cards";
  }
}

/** "42s", "1m 05s": how long a run has been going, like Claude's timers. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}m ${String(sec).padStart(2, "0")}s`;
}

const HISTORY_TURNS = 24;
const TURN_CHARS = 3000;

function clip(text: string): string {
  return text.length > TURN_CHARS ? `${text.slice(0, TURN_CHARS - 1)}…` : text;
}

/**
 * The visible conversation as plain turns for the assistant, so "undo that"
 * or "now do the same for the others" has something to refer to.
 */
export function agentHistory(messages: ChatMessage[], tasks: ReadonlyMap<string, ChatTask>): AgentHistoryTurn[] {
  const turns: AgentHistoryTurn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      const refs = [
        message.scope ? `about ${message.scope}` : "",
        message.sources.length ? `attached ${message.sources.map((source) => source.label).join(", ")}` : "",
      ].filter(Boolean);
      const text = [refs.length ? `(${refs.join("; ")})` : "", message.text].filter(Boolean).join(" ");
      if (text) turns.push({ role: "user", text: clip(text) });
      continue;
    }
    let text = "";
    let note = "";
    if (message.kind === "agent") {
      const changes = agentChangesText(message.changes);
      text = message.text.trim();
      note = [
        changes ? `${changes}.` : "",
        message.undone ? "The person pressed Undo, so those changes were reversed." : "",
        message.stopped ? "The person stopped this reply partway." : "",
        message.status === "error" ? `It failed: ${message.error ?? "error"}.` : "",
        feedbackHistoryNote(message.feedback),
      ]
        .filter(Boolean)
        .join(" ");
    } else if (message.kind === "edit") {
      text = message.status === "done" ? `Updated ${message.updated ?? 0} cards. ${message.summary ?? ""}`.trim() : "";
    } else if (message.kind === "note") {
      text = message.text;
    } else {
      text = message.taskIds
        .map((id) => tasks.get(id))
        .filter((task): task is ChatTask => Boolean(task))
        .map((task) => taskLine(task, message.labels?.[task.id], message.topic).text)
        .join(". ");
    }
    if (text || note) turns.push({ role: "assistant", text: clip(text), ...(note ? { note } : {}) });
  }
  return turns.slice(-HISTORY_TURNS);
}

/** Oldest messages drop off past this, as on the web. */
export const MAX_SAVED_MESSAGES = 200;

const INTERRUPTED_NOTE = "This was still running when you left. Any cards it finished are in the deck.";
const AGENT_INTERRUPTED_NOTE = "This was still running when you left. Any changes it finished are in the deck.";

/** The stored form, the same as the web saves. */
export function serializeChat(messages: ChatMessage[], tasks: ReadonlyMap<string, ChatTask>): SavedCreateConversation {
  const kept = messages.slice(-MAX_SAVED_MESSAGES).map((message) =>
    // Undo depends on snapshots held in memory for this session.
    message.role === "assistant" && (message.kind === "edit" || message.kind === "agent")
      ? { ...message, canUndo: false }
      : message,
  );
  const taskIds = new Set(
    kept.flatMap((message) => (message.role === "assistant" && message.kind === "tasks" ? message.taskIds : [])),
  );
  const saved: SavedCreateTask[] = [...tasks.values()]
    .filter((task) => taskIds.has(task.id))
    .map(({ id, kind, title, status, cardsAdded, error, stopped, note, jobId, projectId, continueJobId }) => ({
      id,
      kind,
      title,
      status,
      cardsAdded,
      error,
      stopped,
      note,
      // A run that ended short can be carried on later, from any device.
      ...(continueJobId ? { continueJobId } : {}),
      // A run still going is picked up again by its job, on this phone or another
      // device; a finished one's job finds the cards it made.
      ...((status === "running" || (kind === "generation" && status === "ready")) && jobId
        ? { jobId, ...(projectId ? { projectId } : {}) }
        : {}),
    }));
  return { version: 1, messages: kept, tasks: saved };
}

/** A reply with a saved turn is followed again for as long as the server keeps it (two days). */
const RESUME_TURN_MS = 24 * 60 * 60 * 1000;

/**
 * A saved conversation, ready to show. Runs still followed by the app (`live`)
 * show their real progress or result. A run nothing here follows but whose
 * job is known comes back in `resumeJobs`, and a reply still being written in
 * `resumeTurns`, for the chat to follow again; only work that can't be found
 * again becomes a note.
 */
export function restoreChat(
  saved: unknown,
  live: ReadonlyMap<string, ChatTask> = new Map(),
  now = Date.now(),
): {
  messages: ChatMessage[];
  tasks: Map<string, ChatTask>;
  resumeTurns: Array<{ messageId: string; turnId: string }>;
  resumeJobs: Array<{ taskId: string; jobId: string; title: string; cardsAdded?: number }>;
} | null {
  const value = saved as Partial<SavedCreateConversation> | null;
  if (value?.version !== 1 || !Array.isArray(value.messages) || !Array.isArray(value.tasks)) return null;

  const tasks = new Map<string, ChatTask>();
  const resumeJobs: Array<{ taskId: string; jobId: string; title: string; cardsAdded?: number }> = [];
  for (const task of value.tasks) {
    const current = live.get(task.id);
    if (current) tasks.set(task.id, current);
    else if (task.status !== "running") tasks.set(task.id, task);
    else if (task.jobId) {
      // Shown as running until the app has picked its job up again.
      resumeJobs.push({ taskId: task.id, jobId: task.jobId, title: task.title, cardsAdded: task.cardsAdded });
      tasks.set(task.id, { ...task, progress: 50 });
    }
  }

  const resumeTurns: Array<{ messageId: string; turnId: string }> = [];
  const messages = value.messages.flatMap((message): ChatMessage[] => {
    if (message.role !== "assistant") return [message];
    if (message.kind === "edit" && message.status === "running") {
      return [{ id: message.id, role: "assistant", kind: "note", text: INTERRUPTED_NOTE }];
    }
    if (message.kind === "agent" && message.status === "running" && message.turnId && (message.startedAt ?? 0) + RESUME_TURN_MS > now) {
      resumeTurns.push({ messageId: message.id, turnId: message.turnId });
      return [{ ...message, canUndo: false }];
    }
    if (message.kind === "agent" && message.status === "running") {
      return [{ ...message, status: "error", error: AGENT_INTERRUPTED_NOTE, canUndo: false }];
    }
    if (message.kind !== "tasks") return [message];
    const finished = message.taskIds.filter((id) => tasks.has(id));
    if (finished.length === message.taskIds.length && !message.pendingGeneration) return [message];
    return [
      ...(finished.length > 0 ? [{ ...message, taskIds: finished, pendingGeneration: false }] : []),
      { id: `${message.id}-interrupted`, role: "assistant", kind: "note", text: INTERRUPTED_NOTE },
    ];
  });
  return { messages, tasks, resumeTurns, resumeJobs };
}

/**
 * A conversation to save over one that couldn't be read when the chat opened
 * (no connection just then): what was saved stays, with what's new after it.
 */
export function keepSavedMessages(saved: unknown, chat: SavedCreateConversation): SavedCreateConversation {
  const value = saved as Partial<SavedCreateConversation> | null;
  if (value?.version !== 1 || !Array.isArray(value.messages) || !Array.isArray(value.tasks)) return chat;
  const messageIds = new Set(chat.messages.map((message) => message.id));
  const taskIds = new Set(chat.tasks.map((task) => task.id));
  return {
    version: 1,
    messages: [...value.messages.filter((message) => !messageIds.has(message.id)), ...chat.messages].slice(-MAX_SAVED_MESSAGES),
    tasks: [...value.tasks.filter((task) => !taskIds.has(task.id)), ...chat.tasks],
  };
}

/**
 * Turns still running on the server that the chat doesn't show, oldest first.
 * `messages` is the chat as it is now: a message sent while it opened is
 * already in it.
 */
export function unshownTurns<T extends { id: string; status: string }>(recent: readonly T[], messages: readonly ChatMessage[]): T[] {
  const shown = new Set(
    messages.flatMap((message) =>
      message.role === "assistant" && message.kind === "agent" && message.turnId ? [message.turnId] : [],
    ),
  );
  return recent.filter((turn) => turn.status === "running" && !shown.has(turn.id)).reverse();
}

/** A reply about to be replayed from its first event: without this, what was saved of it shows twice. */
export function blankReply(message: AgentMessage): AgentMessage {
  return {
    id: message.id,
    role: message.role,
    kind: message.kind,
    status: message.status,
    text: "",
    steps: [],
    startedAt: message.startedAt,
    turnId: message.turnId,
  };
}

/**
 * The cards a reply shows under its text (a question's answers, a tick list,
 * suggested changes, a plan, an exam, sources it added), kept on the message
 * as the web keeps them. Null for any other event.
 */
export function withReplyCard(message: AgentMessage, event: AgentEvent): AgentMessage | null {
  switch (event.type) {
    case "question":
      return { ...message, question: event.question };
    case "picklist":
      return { ...message, picklist: event.list, picklistUsed: false };
    case "review":
      // Several checks in one reply show as one list.
      return {
        ...message,
        review: message.review
          ? { title: message.review.title, proposals: [...message.review.proposals, ...event.review.proposals] }
          : event.review,
      };
    case "tasks":
      return { ...message, tasks: event.tasks };
    case "exam":
      return { ...message, exam: event.exam };
    case "source_added":
      return { ...message, addedSources: [...(message.addedSources ?? []), event.source] };
    case "refresh":
      return { ...message, lasting: true };
    default:
      return null;
  }
}

/** Tappable replies under the newest reply: a question's answers, else what the assistant suggested. */
export function replyChips(message: AgentMessage): string[] {
  return message.question ? message.question.options.map((option) => option.label) : (message.suggestions ?? []);
}

/** Lists only the web can work through yet, so a reply that says "pick from these" isn't a dead end here. */
export function webOnlyNote(message: AgentMessage): string | null {
  const open = (message.review?.proposals ?? []).filter((proposal) => !message.reviewState?.[proposal.id]).length;
  if (open > 0) return `${open} suggested ${open === 1 ? "change" : "changes"} to accept or skip. Open this deck on the web to go through them.`;
  if (message.picklist && !message.picklistUsed) {
    const count = message.picklist.items.length;
    return `A list of ${count} to pick from. Open this deck on the web to tick them, or say here which ones you want.`;
  }
  return null;
}

/**
 * Which deck Create opens on: the one last open there if it still exists,
 * else the newest deck with a Create conversation.
 */
export function pickResumeDeck(
  last: string | null,
  deckIds: ReadonlySet<string>,
  recentIds: readonly string[],
): string | null {
  if (last && deckIds.has(last)) return last;
  return recentIds.find((id) => deckIds.has(id)) ?? null;
}

/** The newest reply, for the sidebar's preview and the latest-message checks. */
export function latestAgentMessage(messages: ChatMessage[]): AgentMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role === "assistant" && message.kind === "agent") return message;
  }
  return null;
}
