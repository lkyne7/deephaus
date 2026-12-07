import { AGENT_TURN_MAX_MS } from "@deephaus/shared";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import type { ThreadMessage } from "@/components/create/create-thread";

/** Oldest messages drop off past this, so a long-lived deck stays cheap to load. */
export const MAX_SAVED_MESSAGES = 200;

type SavedTask = Pick<
  BackgroundTask,
  "id" | "kind" | "title" | "status" | "cardsAdded" | "error" | "stopped" | "note"
>;

export type SavedConversation = {
  version: 1;
  messages: ThreadMessage[];
  tasks: SavedTask[];
};

const INTERRUPTED_NOTE = "This was still running when you left. Any cards it finished are in the deck.";
const AGENT_INTERRUPTED_NOTE = "This was still running when you left. Any changes it finished are in the deck.";
/**
 * A turn left so recently it may still be working on the server: moving to
 * another page in the app leaves it running, while a reload or closed tab stops it.
 */
const AGENT_STILL_WORKING_NOTE = "This was still running when you left. Anything it finishes shows up in the deck.";

/** Saved conversations stay under this (the server refuses 512 KB), measured as JSON characters. */
export const SAVED_MESSAGES_BUDGET = 360 * 1024;
/** The newest replies always keep their cards, whatever the size. */
const KEEP_CARDS_ON_NEWEST = 4;

/**
 * Tick lists and suggested changes can be large. When a conversation outgrows
 * the budget, the oldest replies give theirs up first (a used tick list, then
 * the suggestions already decided, then the rest) so the save still goes through.
 */
function slimOldCards(messages: ThreadMessage[]): ThreadMessage[] {
  const size = (list: ThreadMessage[]) => JSON.stringify(list).length;
  let total = size(messages);
  if (total <= SAVED_MESSAGES_BUDGET) return messages;
  const out = [...messages];
  const passes: Array<(message: Extract<ThreadMessage, { kind: "agent" }>) => ThreadMessage | null> = [
    (message) => {
      if (!message.picklist || !message.picklistUsed) return null;
      const { picklist: _list, picklistUsed: _used, ...rest } = message;
      return rest;
    },
    (message) => {
      if (!message.review) return null;
      const open = message.review.proposals.filter((proposal) => !message.reviewState?.[proposal.id]);
      if (open.length === message.review.proposals.length) return null;
      const { review: _review, reviewState: _state, ...rest } = message;
      return open.length ? { ...rest, review: { ...message.review, proposals: open } } : rest;
    },
    (message) => {
      if (!message.picklist && !message.review) return null;
      const { picklist: _list, picklistUsed: _used, review: _review, reviewState: _state, ...rest } = message;
      return rest;
    },
  ];
  for (const pass of passes) {
    for (let index = 0; index < out.length - KEEP_CARDS_ON_NEWEST && total > SAVED_MESSAGES_BUDGET; index++) {
      const message = out[index]!;
      if (message.role !== "assistant" || message.kind !== "agent") continue;
      const slim = pass(message);
      if (!slim) continue;
      total -= size([message]) - size([slim]);
      out[index] = slim;
    }
    if (total <= SAVED_MESSAGES_BUDGET) break;
  }
  return out;
}

/** The stored form of a conversation: only what's needed to redraw it. */
export function serializeConversation(
  messages: ThreadMessage[],
  tasks: ReadonlyMap<string, BackgroundTask>,
): SavedConversation {
  const kept = slimOldCards(
    messages.slice(-MAX_SAVED_MESSAGES).map((message) =>
      // Undo depends on snapshots held in memory for this session.
      message.role === "assistant" && (message.kind === "edit" || message.kind === "agent")
        ? { ...message, canUndo: false }
        : message,
    ),
  );
  const taskIds = new Set(
    kept.flatMap((message) =>
      message.role === "assistant" && message.kind === "tasks" ? message.taskIds : [],
    ),
  );
  const savedTasks = [...tasks.values()]
    .filter((task) => taskIds.has(task.id))
    .map(({ id, kind, title, status, cardsAdded, error, stopped, note }) => ({
      id,
      kind,
      title,
      status,
      cardsAdded,
      error,
      stopped,
      note,
    }));
  return { version: 1, messages: kept, tasks: savedTasks };
}

/**
 * Rebuild a conversation from storage. Work that was in flight is picked up
 * from `live` (the app's background tasks, which keep following a run after
 * the page is left) so it shows its progress or real result; only work this
 * session no longer knows about is replaced with a note.
 */
export function restoreConversation(
  saved: unknown,
  live: ReadonlyMap<string, BackgroundTask> = new Map(),
  now = Date.now(),
): {
  messages: ThreadMessage[];
  tasks: Map<string, BackgroundTask>;
  /** Until when (ms) an assistant turn left running could still be saving changes, so the cards keep refreshing. */
  followUntil?: number;
} | null {
  const value = saved as Partial<SavedConversation> | null;
  if (value?.version !== 1 || !Array.isArray(value.messages) || !Array.isArray(value.tasks)) {
    return null;
  }

  const tasks = new Map<string, BackgroundTask>();
  for (const task of value.tasks) {
    const current = live.get(task.id);
    if (current) {
      tasks.set(task.id, current);
      continue;
    }
    if (task.status === "running") continue;
    tasks.set(task.id, { ...task, phase: "generating", progress: 100, createdAt: 0 });
  }

  let followUntil: number | undefined;
  const messages = value.messages.flatMap((message): ThreadMessage[] => {
    if (message.role !== "assistant") return [message];
    if (message.kind === "edit" && message.status === "running") {
      return [{ id: message.id, role: "assistant", kind: "note", text: INTERRUPTED_NOTE }];
    }
    if (message.kind === "agent" && message.status === "running") {
      const until = (message.startedAt ?? 0) + AGENT_TURN_MAX_MS;
      if (until > now) followUntil = Math.max(followUntil ?? 0, until);
      return [{ ...message, status: "error", error: until > now ? AGENT_STILL_WORKING_NOTE : AGENT_INTERRUPTED_NOTE, canUndo: false }];
    }
    if (message.kind !== "tasks") return [message];
    const finished = message.taskIds.filter((id) => tasks.has(id));
    if (finished.length === message.taskIds.length && !message.pendingGeneration) return [message];
    return [
      ...(finished.length > 0
        ? [{ ...message, taskIds: finished, pendingGeneration: false }]
        : []),
      { id: `${message.id}-note`, role: "assistant", kind: "note", text: INTERRUPTED_NOTE },
    ];
  });

  return followUntil ? { messages, tasks, followUntil } : { messages, tasks };
}
