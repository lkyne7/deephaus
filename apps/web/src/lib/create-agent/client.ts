import { feedbackHistoryNote } from "@/lib/create-agent/feedback";
import type { BackgroundTask } from "@/lib/background-tasks/context";
import { apiStream } from "@/lib/api/fetch";
import { readJson as readApiJson } from "@/lib/background-tasks/api";
import {
  agentChangesText,
  taskLine,
  type ThreadMessage,
} from "@/components/create/create-thread";
import type { AgentEvent, AgentHistoryTurn, AgentRequest } from "@/lib/create-agent/events";
import {
  AgentRequestError,
  followSavedTurn,
  sendAndFollowTurn,
  type AgentTurnPoll,
  type AgentTurnStatus,
  type FollowedTurn,
  type SequencedAgentEvent,
} from "@deephaus/shared";

/** Turns of earlier conversation sent with each message. */
const HISTORY_TURNS = 24;
const TURN_CHARS = 3000;
/** The longest note the agent route takes. */
const NOTE_CHARS = 1000;

function clip(text: string): string {
  return text.length > TURN_CHARS ? `${text.slice(0, TURN_CHARS - 1)}…` : text;
}

/** What became of the changes a reply suggested, so "apply the rest" has an honest answer. */
function reviewNote(message: Extract<ThreadMessage, { kind: "agent" }>): string {
  const proposals = message.review?.proposals ?? [];
  if (proposals.length === 0) return "";
  const state = message.reviewState ?? {};
  const count = (value: string) => proposals.filter((proposal) => state[proposal.id] === value).length;
  const open = proposals.filter((proposal) => !state[proposal.id]).length;
  return `It showed ${proposals.length} suggested ${proposals.length === 1 ? "change" : "changes"}: ${count("accepted")} accepted, ${count("skipped")} skipped, ${open} not decided. Only the person can accept them, with the buttons under that reply.`;
}

/**
 * The web pages a reply cited, with their addresses, for as many as fit in
 * `room` characters. The assistant may only add a source from a link it can
 * see, so this is what lets "add that page as a source" work a message later.
 */
function citedPagesNote(message: Extract<ThreadMessage, { kind: "agent" }>, room: number): string {
  const lead = "Pages it cited: ";
  let note = "";
  for (const source of message.sources ?? []) {
    const entry = `${source.title ? `“${source.title.slice(0, 80)}” ` : ""}${source.url}`;
    const next = note ? `${note}; ${entry}` : `${lead}${entry}`;
    if (next.length + 1 > room) break;
    note = next;
  }
  return note ? `${note}.` : "";
}

/**
 * The visible conversation as plain turns for the agent: what the person said,
 * and what each reply said and did, so "undo that" or "now do the same for the
 * others" has something to refer to.
 */
export function agentHistory(
  messages: ThreadMessage[],
  tasks: ReadonlyMap<string, BackgroundTask>,
): AgentHistoryTurn[] {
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
        // Without this, the assistant finds its own change gone and thinks it failed.
        message.undone ? "The person pressed Undo, so those changes were reversed." : "",
        message.status === "error" ? `It failed: ${message.error ?? "error"}.` : "",
        reviewNote(message),
        message.picklist
          ? `It showed a tick list (“${message.picklist.title}”, ${message.picklist.items.length} items)${message.picklistUsed ? ", which the person used" : ", not used yet"}.`
          : "",
        message.exam ? `It set up the exam “${message.exam.name}”.` : "",
        message.addedSources?.length && !message.undone
          ? `It added ${message.addedSources.length === 1 ? "the source" : "the sources"} ${message.addedSources.map((source) => `“${source.title}” (${source.id})`).join(", ")}.`
          : "",
        feedbackHistoryNote(message.feedback),
      ]
        .filter(Boolean)
        .join(" ")
        .slice(0, NOTE_CHARS);
      const cited = citedPagesNote(message, NOTE_CHARS - note.length - 1);
      if (cited) note = note ? `${note} ${cited}` : cited;
    } else if (message.kind === "edit") {
      text = message.status === "done" ? `Updated ${message.updated ?? 0} cards. ${message.summary ?? ""}`.trim() : "";
    } else if (message.kind === "note") {
      text = message.text;
    } else {
      text = message.taskIds
        .map((id) => tasks.get(id))
        .filter((task): task is BackgroundTask => Boolean(task))
        .map((task) => taskLine(task, message.labels?.[task.id], message.topic).text)
        .join(". ");
    }
    if (text || note) turns.push({ role: "assistant", text: clip(text), ...(note ? { note } : {}) });
  }
  return turns.slice(-HISTORY_TURNS);
}

/** Reads newline-delimited events from a response body, one parsed event at a time. */
async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: SequencedAgentEvent) => void): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let closed = false;
  const flush = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event: SequencedAgentEvent;
    try {
      event = JSON.parse(trimmed) as SequencedAgentEvent;
    } catch {
      // A malformed line is skipped rather than ending the reply.
      return;
    }
    if (event.type === "done" || event.type === "error") closed = true;
    onEvent(event);
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      flush(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  flush(buffer + decoder.decode());
  return closed;
}

async function requestError(res: Response): Promise<AgentRequestError> {
  try {
    // Reads the error body and throws a readable message.
    await readApiJson(res);
  } catch (error) {
    return new AgentRequestError(error instanceof Error ? error.message : "The assistant didn't respond.", res.status);
  }
  return new AgentRequestError("The assistant didn't respond.", res.status || 500);
}

/** The page coming back into view or back online: a live stream may have died meanwhile. */
function onPageWake(callback: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const visible = () => {
    if (document.visibilityState === "visible") callback();
  };
  document.addEventListener("visibilitychange", visible);
  window.addEventListener("online", callback);
  window.addEventListener("pageshow", callback);
  return () => {
    document.removeEventListener("visibilitychange", visible);
    window.removeEventListener("online", callback);
    window.removeEventListener("pageshow", callback);
  };
}

/** Read a saved assistant turn's events after the `after`th. */
export async function pollAgentTurn(deckId: string, turnId: string, after: number, signal?: AbortSignal): Promise<AgentTurnPoll> {
  const res = await apiStream(`/api/projects/${deckId}/agent/turns/${turnId}?after=${after}`, {
    credentials: "include",
    signal,
  });
  if (!res.ok) throw await requestError(res);
  return (await res.json()) as AgentTurnPoll;
}

/** Ask a saved turn to stop, whichever device is streaming it. */
export async function cancelAgentTurn(deckId: string, turnId: string): Promise<void> {
  await apiStream(`/api/projects/${deckId}/agent/turns/${turnId}/cancel`, {
    method: "POST",
    credentials: "include",
  }).catch(() => undefined);
}

/** The deck's turns from the last few minutes, newest first. */
export async function recentAgentTurns(
  deckId: string,
): Promise<Array<{ id: string; status: AgentTurnStatus; message: string; createdAt: string }>> {
  const res = await apiStream(`/api/projects/${deckId}/agent/turns`, { credentials: "include" });
  if (!res.ok) return [];
  const data = (await res.json()) as { turns?: Array<{ id: string; status: AgentTurnStatus; message: string; createdAt: string }> };
  return data.turns ?? [];
}

/**
 * Send one message to the card assistant and follow its reply to the end,
 * handing each event to `onEvent` with whether it came live. The request
 * carries a `turnId`, so the reply survives the page being hidden, the
 * laptop sleeping or the network dropping: reading carries on from the saved
 * turn (shared/agent-turn-follow.ts). Throws `AgentRequestError` when the
 * message is refused (including running out of AI credits).
 */
export function sendAgentTurn(
  deckId: string,
  request: AgentRequest & { turnId: string },
  onEvent: (event: SequencedAgentEvent, live: boolean) => void,
  signal: AbortSignal,
): Promise<FollowedTurn> {
  return sendAndFollowTurn(
    {
      stream: async (deliver, streamSignal) => {
        const res = await apiStream(`/api/projects/${deckId}/agent`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          signal: streamSignal,
        });
        if (!res.ok || !res.body) throw await requestError(res);
        await readEvents(res.body, deliver);
      },
      poll: (after, pollSignal) => pollAgentTurn(deckId, request.turnId, after, pollSignal),
      onWake: onPageWake,
    },
    onEvent,
    signal,
  );
}

/** Follow a saved turn this page didn't send (a reload, another device) from its first event. */
export function resumeAgentTurn(
  deckId: string,
  turnId: string,
  onEvent: (event: SequencedAgentEvent, live: boolean) => void,
  signal: AbortSignal,
): Promise<FollowedTurn["status"]> {
  return followSavedTurn((after, pollSignal) => pollAgentTurn(deckId, turnId, after, pollSignal), 0, onEvent, signal);
}

/**
 * Send one message to the card assistant and hand each streamed event to
 * `onEvent`, without saving the turn. Throws on an HTTP error (including
 * running out of AI credits) before any event arrives, and when the stream
 * ends without the closing `done` or `error` event: the server was cut off,
 * so the reply is incomplete and must not read as finished.
 */
export async function streamAgentTurn(
  deckId: string,
  request: AgentRequest,
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await apiStream(`/api/projects/${deckId}/agent`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok || !res.body) throw await requestError(res);
  const closed = await readEvents(res.body, onEvent);
  if (!closed) {
    throw new Error("The assistant was cut off before it finished. Check what changed, then ask it to carry on.");
  }
}
