import { fetchWithDeadline, observeServerClock } from "@deephaus/shared";
import { markPowerSyncServerWrite } from "@/lib/offline/db";
import { noteDeckFlagsFrom } from "@/lib/offline/deck-flags";
import { tryLocalApi } from "@/lib/offline/local-api";
import { createClient } from "@/lib/supabase/client";
import { noteUnauthorizedResponse } from "@/lib/auth/session-ended";

/**
 * Browser fetch to app API routes with session cookies and Supabase access token.
 * Route handlers validate via `requireUser()` (cookies or Bearer).
 *
 * Online reads use the server as the authoritative source while local writes
 * continue to queue through PowerSync. Offline reads, or reads whose network
 * request actually fails, fall back to the local replica.
 */
async function withAuth(init?: RequestInit): Promise<Headers> {
  const headers = new Headers(init?.headers);
  try {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.access_token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${session.access_token}`);
    }
  } catch {
    // Session lookup is best-effort; cookies may still authenticate the request.
  }
  return headers;
}

/** The request as the server answers it, falling back to the local replica when it can't. */
async function serverFetch(input: string, init: RequestInit | undefined, method: string): Promise<Response> {
  const headers = await withAuth(init);
  try {
    const sentAt = Date.now();
    const response = await fetchWithDeadline(input, {
      ...init,
      cache: "no-store",
      credentials: "include",
      headers,
    });
    observeServerClock(response.headers.get("date"), sentAt);
    if (response.status === 401) noteUnauthorizedResponse();
    if (response.ok && method === "GET") noteDeckFlagsFrom(input, response);
    if (response.ok && method !== "GET") {
      markPowerSyncServerWrite();
    }
    if (response.status >= 500 && method === "GET") {
      const fallback = await tryLocalApi(input, init, true);
      if (fallback) return fallback;
    }
    return response;
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    const fallback = await tryLocalApi(input, init, true);
    if (fallback) return fallback;
    throw error;
  }
}

export async function apiFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();

  // An online read is the server's to answer unless changes made here are
  // still waiting to upload, and finding that out means waiting on the local
  // database, which is still opening while a page loads (up to 300 ms, on
  // every first request). So the server is asked at once and the local check
  // runs beside it; the local answer is used only if it turns out to apply.
  if (method === "GET" && typeof navigator !== "undefined" && navigator.onLine) {
    const server = serverFetch(input, init, method);
    // Looked at below, or deliberately left unread when the local answer wins.
    server.catch(() => {});
    const local = await tryLocalApi(input, init).catch(() => null);
    return local ?? server;
  }

  const local = await tryLocalApi(input, init);
  if (local) return local;
  return serverFetch(input, init, method);
}

/**
 * A streamed response from an app API route, read as it arrives. `apiFetch`
 * buffers the whole body under a 30-second deadline, which would hold back a
 * stream's events until the end and cut off anything longer. Online only; the
 * caller's `signal` is the way to stop it.
 */
export async function apiStream(input: string, init?: RequestInit): Promise<Response> {
  const headers = await withAuth(init);
  return fetch(input, { ...init, cache: "no-store", credentials: "include", headers });
}
