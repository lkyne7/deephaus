import { fetchWithDeadline, observeServerClock } from "@deephaus/shared";
import { ApiError } from "./errors.js";
import { resolveAuth, type DeepHausClientOptions } from "./options.js";

export type RequestContext = {
  options: DeepHausClientOptions;
};

async function authHeaders(options: DeepHausClientOptions) {
  const auth = resolveAuth(options);
  if (auth.type === "bearer") {
    const token = await auth.getAccessToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
  return {};
}

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.replace(/\/$/, "");
}

/**
 * Writes that do all their work inside the request (transcribing a video, importing
 * a small Anki package or a Quizlet paste) and can run well past the usual 30 s write
 * deadline. Giving up early reports a failure the server then completes, and sending
 * it again makes everything twice. Each waits a little longer than its route may run.
 */
const LONG_WRITE_TIMEOUT_MS: Record<string, number> = {
  "/api/sources/file": 310_000,
  "/api/sources/file/from-storage": 310_000,
  "/api/import/anki": 310_000,
  "/api/import/quizlet": 70_000,
};

function writeTimeoutMs(path: string, init?: RequestInit): number | undefined {
  if ((init?.method ?? "GET").toUpperCase() === "GET") return undefined;
  return LONG_WRITE_TIMEOUT_MS[path];
}

export async function apiRequest<T>(
  ctx: RequestContext,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (
    !headers.has("Content-Type") &&
    init?.body &&
    !(init.body instanceof FormData)
  ) {
    headers.set("Content-Type", "application/json");
  }
  const extra = await authHeaders(ctx.options);
  for (const [key, value] of Object.entries(extra)) {
    headers.set(key, value);
  }
  const auth = resolveAuth(ctx.options);
  const sentAt = Date.now();
  const response = await fetchWithDeadline(
    `${normalizeBaseUrl(ctx.options.baseUrl)}${path}`,
    {
      ...init,
      headers,
      credentials: auth.type === "credentials" ? "include" : init?.credentials,
    },
    writeTimeoutMs(path, init),
  );
  observeServerClock(response.headers.get("date"), sentAt);
  if (!response.ok) {
    throw new ApiError(response.status, await response.text());
  }
  if ((init?.method ?? "GET").toUpperCase() !== "GET") {
    ctx.options.onMutationSuccess?.();
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function apiRequestBlob(
  ctx: RequestContext,
  path: string,
  init?: RequestInit,
): Promise<Blob> {
  const headers = new Headers(init?.headers);
  const extra = await authHeaders(ctx.options);
  for (const [key, value] of Object.entries(extra)) {
    headers.set(key, value);
  }
  const auth = resolveAuth(ctx.options);
  const sentAt = Date.now();
  const response = await fetchWithDeadline(
    `${normalizeBaseUrl(ctx.options.baseUrl)}${path}`,
    {
      ...init,
      headers,
      credentials: auth.type === "credentials" ? "include" : init?.credentials,
    },
  );
  observeServerClock(response.headers.get("date"), sentAt);
  if (!response.ok) {
    throw new ApiError(response.status, await response.text());
  }
  return response.blob();
}
