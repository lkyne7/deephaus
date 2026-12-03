import type { AgentEvent, AgentRequest } from "@deephaus/shared";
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

/**
 * Send one message to the Create assistant (the same endpoint as the web) and
 * hand each streamed event to `onEvent` as it arrives. React Native's own
 * fetch can't stream, so this uses Expo's. Throws on an HTTP error before any
 * event, and when the stream ends without its closing `done` or `error`: the
 * server was cut off, so the reply must not read as finished.
 */
export async function streamAgentTurn(
  deckId: string,
  request: AgentRequest,
  onEvent: (event: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const token = await getAccessToken();
  const res = await streamingFetch(`${API_BASE_URL.replace(/\/$/, "")}/api/projects/${deckId}/agent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok || !res.body) {
    throw new Error(errorMessage(await res.text().catch(() => ""), res.status));
  }

  const reader = res.body.getReader();
  const decode = utf8StreamDecoder();
  let buffer = "";
  let closed = false;
  const flush = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let event: AgentEvent;
    try {
      event = JSON.parse(trimmed) as AgentEvent;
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
  if (!closed) {
    throw new Error("The assistant was cut off before it finished. Check what changed, then ask it to carry on.");
  }
}
