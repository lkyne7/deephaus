import type {
  AgentEvent,
  AgentTurnPoll,
  AgentTurnStatus,
  CreateAgentChanges,
  SequencedAgentEvent,
} from "./create-agent.js";

/**
 * Following an assistant turn to its end, whatever happens to the app
 * ---------------------------------------------------------------------
 * A turn sent with a `turnId` is saved on the server as it runs. The client
 * reads it live while the connection holds; when the connection goes (the
 * page was hidden and the laptop slept, the phone went to the background,
 * the network dropped, the stream fell silent) it carries on from the saved
 * turn, from the last event it saw, until the turn ends. A page opened later,
 * on any device, follows a turn still running the same way.
 *
 * Shared by the web, desktop and phone apps; each supplies its own fetches.
 */

/** An HTTP error answering the message itself (usage limit, bad request), before any reply. */
export class AgentRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AgentRequestError";
  }
}

/** Live streams quieter than this are given up for the saved turn (the server pings every 10 s). */
export const AGENT_STREAM_STALL_MS = 25_000;
/** Back in front after this long without a line, the live stream is assumed dead. */
export const AGENT_STREAM_WAKE_STALE_MS = 4_000;
export const AGENT_TURN_POLL_MS = 1_000;
/** A saved turn that can't be read this many times in a row is given up on. */
const MAX_POLL_FAILURES = 60;

export type FollowedTurn = {
  status: Exclude<AgentTurnStatus, "running">;
  /** The whole reply came over the live stream (no saved-turn reads were needed). */
  endedLive: boolean;
};

export type AgentTurnTransport = {
  /**
   * Send the message and read the reply as it streams, handing each event
   * over. Resolves when the stream ends (with or without its closing event),
   * rejects when the connection fails, and throws `AgentRequestError` for an
   * HTTP error before the stream starts.
   */
  stream: (onEvent: (event: SequencedAgentEvent) => void, signal: AbortSignal) => Promise<void>;
  /** Read the saved turn's events after `after`. A 404 should throw an `AgentRequestError`. */
  poll: (after: number, signal: AbortSignal) => Promise<AgentTurnPoll>;
  /**
   * Subscribe to the app coming back (page visible again, phone back in
   * front, network back); returns the unsubscribe. A live stream that has
   * been quiet a moment is then dropped for the saved turn, which is quicker
   * than waiting for it to time out.
   */
  onWake?: (callback: () => void) => () => void;
  stallMs?: number;
  pollMs?: number;
};

function abortError(): Error {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** Where a turn ended, judged from its closing event. */
function endOf(event: AgentEvent): FollowedTurn["status"] | null {
  if (event.type === "done") return "done";
  if (event.type === "error") return "error";
  return null;
}

/**
 * Read a saved turn from after its `after`th event until it ends, handing
 * each event over (with `live: false`). Resolves with how it ended; throws
 * when the turn is gone or can't be read for minutes on end, or when aborted.
 */
export async function followSavedTurn(
  poll: AgentTurnTransport["poll"],
  after: number,
  onEvent: (event: SequencedAgentEvent, live: boolean) => void,
  signal: AbortSignal,
  pollMs = AGENT_TURN_POLL_MS,
): Promise<FollowedTurn["status"]> {
  let seen = after;
  let failures = 0;
  for (;;) {
    if (signal.aborted) throw abortError();
    let page: AgentTurnPoll;
    try {
      page = await poll(seen, signal);
      failures = 0;
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (error instanceof AgentRequestError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        throw error;
      }
      failures += 1;
      if (failures >= MAX_POLL_FAILURES) throw error;
      // Offline or the server is busy: try again, less often the longer it lasts.
      await sleep(Math.min(5_000, pollMs * failures), signal);
      continue;
    }
    for (const event of page.events) {
      if (event.seq !== undefined && event.seq <= seen) continue;
      if (event.seq !== undefined) seen = event.seq;
      onEvent(event, false);
    }
    if (page.lastSeq > seen) seen = page.lastSeq;
    if (page.status !== "running" && !page.more) return page.status;
    if (!page.more) await sleep(pollMs, signal);
  }
}

/**
 * Send a message and follow its reply to the end: live while the connection
 * holds, from the saved turn once it doesn't. Events arrive once each, in
 * order, marked with whether they came live. Throws `AgentRequestError` when
 * the message itself was refused, and an AbortError when `signal` aborts.
 */
export async function sendAndFollowTurn(
  transport: AgentTurnTransport,
  onEvent: (event: SequencedAgentEvent, live: boolean) => void,
  signal: AbortSignal,
): Promise<FollowedTurn> {
  const stallMs = transport.stallMs ?? AGENT_STREAM_STALL_MS;
  let seen = 0;
  // An object, so the end seen inside the stream callback isn't narrowed away below.
  const state: { ended: FollowedTurn["status"] | null } = { ended: null };
  let lastLineAt = Date.now();
  const live = new AbortController();
  const giveUp = () => live.abort();
  signal.addEventListener("abort", giveUp, { once: true });
  const stall = setInterval(() => {
    if (Date.now() - lastLineAt > stallMs) giveUp();
  }, Math.min(2_000, stallMs));
  const unsubscribe = transport.onWake?.(() => {
    if (Date.now() - lastLineAt > AGENT_STREAM_WAKE_STALE_MS) giveUp();
  });

  let alreadyRunning = false;
  try {
    await transport.stream((event) => {
      lastLineAt = Date.now();
      if (event.type === "ping") return;
      if (event.seq !== undefined) {
        if (event.seq <= seen) return;
        seen = event.seq;
      }
      state.ended = endOf(event) ?? state.ended;
      onEvent(event, true);
    }, live.signal);
  } catch (error) {
    if (signal.aborted) throw abortError();
    if (error instanceof AgentRequestError) {
      // Sent twice (a retry after a dropped connection): the first send is answering it.
      if (error.status !== 409) throw error;
      alreadyRunning = true;
    }
    // Otherwise the connection went: carry on from the saved turn.
  } finally {
    clearInterval(stall);
    unsubscribe?.();
    signal.removeEventListener("abort", giveUp);
  }

  if (state.ended && !alreadyRunning) return { status: state.ended, endedLive: true };
  if (signal.aborted) throw abortError();
  const status = await followSavedTurn(transport.poll, seen, onEvent, signal, transport.pollMs);
  return { status, endedLive: false };
}

/**
 * Count what one event changed into a reply's tally, without touching any
 * cards: for a reply replayed from its saved turn, whose changes are already
 * in the deck. Returns whether the event changed cards (so the list should
 * be reloaded).
 */
export function tallyAgentChange(event: AgentEvent, changes: CreateAgentChanges, edited: Set<string>): boolean {
  switch (event.type) {
    case "edited":
      for (const card of event.cards) {
        if (!edited.has(card.id)) changes.edited += 1;
        edited.add(card.id);
      }
      return true;
    case "added":
      changes.added += event.cards.length;
      return true;
    case "deleted":
      changes.deleted += event.ids.length;
      return true;
    case "suspended":
      if (event.suspended) changes.suspended = (changes.suspended ?? 0) + event.ids.length;
      return true;
    case "moved":
      changes.moved = (changes.moved ?? 0) + event.ids.length;
      return true;
    case "deleted_on_server":
    case "refresh":
      return true;
    case "generation_started":
      if (event.runs.length > 0) changes.generated = true;
      return false;
    default:
      return false;
  }
}
