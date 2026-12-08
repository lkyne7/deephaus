import {
  AgentRequestError,
  followSavedTurn,
  sendAndFollowTurn,
  type AgentEvent,
  type AgentRequest,
  type AgentTurnPoll,
  type AgentTurnStatus,
  type FollowedTurn,
  type SequencedAgentEvent,
} from "@deephaus/shared";
import { AppState } from "react-native";
import { fetch as streamingFetch } from "expo/fetch";
import { getAccessToken } from "@/lib/api";
import { API_BASE_URL } from "@/lib/config";

/**
 * Bytes to text across chunk boundaries. Uses TextDecoder where the runtime
 * has it, else a small UTF-8 decoder that holds back a split character.
 */
export function utf8StreamDecoder(): (bytes?: Uint8Array) => string {
  if (typeof TextDecoder !== "undefined") {
    const decoder = new TextDecoder();
    return (bytes) => (bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode());
  }
  let pending: number[] = [];
  return (bytes) => {
    const all = bytes ? [...pending, ...bytes] : pending;
    let out = "";
    let i = 0;
    while (i < all.length) {
      const b = all[i]!;
      const size = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
      if (i + size > all.length) break;
      let code = size === 1 ? b : b & (0xff >> (size + 1));
      for (let k = 1; k < size; k++) code = (code << 6) | (all[i + k]! & 0x3f);
      out += String.fromCodePoint(code);
      i += size;
    }
    pending = bytes ? all.slice(i) : [];
    return out;
  };
}

/** The server's error text, readable: `{"error": "..."}` or plain text. */
function errorMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const message = typeof parsed.error === "string" ? parsed.error : typeof parsed.message === "string" ? parsed.message : "";
    if (message) return message;
  } catch {
    // Not JSON.
  }
  if (body.trim() && body.length < 300) return body.trim();
  return status === 401 ? "Sign in again to keep going." : "The assistant didn't respond. Please try again.";
}

function agentUrl(deckId: string, path = ""): string {
  return `${API_BASE_URL.replace(/\/$/, "")}/api/projects/${deckId}/agent${path}`;
}

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** Read an NDJSON reply, handing each event over; returns whether its closing `done` or `error` came. */
async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (event: SequencedAgentEvent) => void): Promise<boolean> {
  const reader = body.getReader();
  const decode = utf8StreamDecoder();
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
    buffer += decode(value);
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      flush(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf("\n");
    }
  }
  flush(buffer + decode());
  return closed;
}

/** The phone coming back to the front: a live stream that went quiet meanwhile is given up for the saved turn. */
function onAppActive(callback: () => void): () => void {
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") callback();
  });
  return () => subscription.remove();
}

/** Read a saved turn's events after the `after`th. */
export async function pollAgentTurn(deckId: string, turnId: string, after: number, signal?: AbortSignal): Promise<AgentTurnPoll> {
  const res = await streamingFetch(agentUrl(deckId, `/turns/${turnId}?after=${after}`), {
    headers: await authHeaders(),
    signal,
  });
  if (!res.ok) throw new AgentRequestError(errorMessage(await res.text().catch(() => ""), res.status), res.status);
  return (await res.json()) as AgentTurnPoll;
}

/** Ask a saved turn to stop, whichever device is following it. */
export async function cancelAgentTurn(deckId: string, turnId: string): Promise<void> {
  try {
    await streamingFetch(agentUrl(deckId, `/turns/${turnId}/cancel`), {
      method: "POST",
      headers: await authHeaders(),
    });
  } catch {
    // Offline: the turn runs to its end and the reply says so.
  }
}

/** The deck's turns from the last few minutes, newest first (a message sent just before the app closed, or on another device). */
export async function recentAgentTurns(
  deckId: string,
): Promise<Array<{ id: string; status: AgentTurnStatus; message: string; createdAt: string }>> {
  try {
    const res = await streamingFetch(agentUrl(deckId, "/turns"), { headers: await authHeaders() });
    if (!res.ok) return [];
    const data = (await res.json()) as { turns?: Array<{ id: string; status: AgentTurnStatus; message: string; createdAt: string }> };
    return data.turns ?? [];
  } catch {
    return [];
  }
}

/**
 * Send one message to the Create assistant (the same endpoint as the web) and
 * follow its reply to the end, handing each event over with whether it came
 * live. React Native's own fetch can't stream, so this uses Expo's. The
 * request carries a `turnId`, so the reply survives the app going to the
 * background, the phone locking or the network dropping: reading carries on
 * from the saved turn (shared/agent-turn-follow.ts). Throws
 * `AgentRequestError` when the message is refused.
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
        const res = await streamingFetch(agentUrl(deckId), {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(await authHeaders()) },
          body: JSON.stringify(request),
          signal: streamSignal,
        });
        if (!res.ok || !res.body) {
          throw new AgentRequestError(errorMessage(await res.text().catch(() => ""), res.status), res.status);
        }
        await readEvents(res.body, deliver);
      },
      poll: (after, pollSignal) => pollAgentTurn(deckId, request.turnId, after, pollSignal),
      onWake: onAppActive,
    },
    onEvent,
    signal,
  );
}

/** Follow a saved turn this phone didn't send, or lost track of when it closed, from its first event. */
export function resumeAgentTurn(
  deckId: string,
  turnId: string,
  onEvent: (event: SequencedAgentEvent, live: boolean) => void,
  signal: AbortSignal,
): Promise<FollowedTurn["status"]> {
  return followSavedTurn((after, pollSignal) => pollAgentTurn(deckId, turnId, after, pollSignal), 0, onEvent, signal);
}

/**
 * Send one message without saving the turn (the old way), handing each
 * streamed event to `onEvent`. Throws on an HTTP error before any event, and
 * when the stream ends without its closing `done` or `error`: the server was
 * cut off, so the reply must not read as finished.
 */
export async function streamAgentTurn(
  deckId: string,
  request: AgentRequest,
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await streamingFetch(agentUrl(deckId), {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders()) },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(errorMessage(await res.text().catch(() => ""), res.status));
  }
  if (!(await readEvents(res.body, onEvent))) {
    throw new Error("The assistant was cut off before it finished. Check what changed, then ask it to carry on.");
  }
}
