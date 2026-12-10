"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import useSWR, { type BareFetcher, type KeyedMutator, type SWRConfiguration } from "swr";
import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";

/**
 * The last answer each core request gave, kept in this browser per account, so
 * a page opened cold shows what it showed last time at once and swaps in the
 * fresh answer when it lands, instead of sitting on placeholders for the
 * second or two the request takes.
 */
const PREFIX = "dekki:last-answer:";
/** Older than this and the page is better off waiting for the real thing. */
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** One answer larger than this is not kept (storage is ~5 MB for the whole site). */
const MAX_CHARS = 600_000;

type Stored = { at: number; data: unknown };

function storageKey(userId: string, key: string): string {
  return `${PREFIX}${userId}:${key}`;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Storage can be blocked outright (private windows, strict settings).
    return null;
  }
}

export function readLastAnswer<T>(userId: string, key: string, now = Date.now()): T | undefined {
  const store = storage();
  if (!store) return undefined;
  try {
    const raw = store.getItem(storageKey(userId, key));
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as Stored;
    if (typeof stored?.at !== "number" || now - stored.at > MAX_AGE_MS) {
      store.removeItem(storageKey(userId, key));
      return undefined;
    }
    return stored.data as T;
  } catch {
    return undefined;
  }
}

export function saveLastAnswer(userId: string, key: string, data: unknown, now = Date.now()): void {
  const store = storage();
  if (!store) return;
  let raw: string;
  try {
    raw = JSON.stringify({ at: now, data } satisfies Stored);
  } catch {
    return;
  }
  const name = storageKey(userId, key);
  try {
    if (raw.length > MAX_CHARS) {
      store.removeItem(name);
      return;
    }
    store.setItem(name, raw);
  } catch {
    // Full: these are only a convenience, so make room once and move on.
    clearLastAnswers();
    try {
      store.setItem(name, raw);
    } catch {
      // Still full of something else; the page simply loads as it used to.
    }
  }
}

/** Every account's saved answers. Run on sign-out and when a different account signs in. */
export function clearLastAnswers(): void {
  const store = storage();
  if (!store) return;
  try {
    const names: string[] = [];
    for (let i = 0; i < store.length; i += 1) {
      const name = store.key(i);
      if (name?.startsWith(PREFIX)) names.push(name);
    }
    for (const name of names) store.removeItem(name);
  } catch {
    // Nothing to do; entries are per account and expire on their own.
  }
}

const useBeforePaintEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

function whenIdle(run: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run, { timeout: 2_000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(run, 200);
  return () => window.clearTimeout(id);
}

export type LastAnswerResponse<T, E = Error> = {
  data: T | undefined;
  error: E | undefined;
  isLoading: boolean;
  isValidating: boolean;
  mutate: KeyedMutator<T>;
};

/**
 * `useSWR`, showing this account's last answer for `key` until the first
 * fresh one arrives.
 *
 * The saved answer is read after the page has taken over from the server's
 * HTML (which was rendered without it) and before the browser paints, so
 * there is no mismatch to repair and no extra flash of placeholders. It never
 * enters SWR's own cache: `mutate` and optimistic updates see only real data.
 */
export function useSWRWithLastAnswer<T, E = Error>(
  key: string | null,
  options?: { fetcher?: BareFetcher<T>; config?: SWRConfiguration<T, E>; remember?: boolean },
): LastAnswerResponse<T, E> {
  const userId = useOptionalAppShellUser()?.id;
  const remember = options?.remember !== false && Boolean(userId) && key !== null;
  const swr = useSWR<T, E>(key, options?.fetcher ?? null, options?.config);
  const live = swr.data;
  const [saved, setSaved] = useState<{ name: string; data: T } | null>(null);
  const name = remember && userId && key ? storageKey(userId, key) : null;

  useBeforePaintEffect(() => {
    if (!name || !userId || !key || live !== undefined) return;
    const data = readLastAnswer<T>(userId, key);
    if (data !== undefined) setSaved({ name, data });
    // Only on arrival at a key: once fresh data exists the saved copy is moot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  useEffect(() => {
    if (!name || !userId || !key || live === undefined) return;
    return whenIdle(() => saveLastAnswer(userId, key, live));
  }, [name, userId, key, live]);

  const data = live ?? (saved && saved.name === name ? saved.data : undefined);
  return {
    data,
    error: swr.error,
    isLoading: swr.isLoading && data === undefined,
    isValidating: swr.isValidating,
    mutate: swr.mutate,
  };
}
