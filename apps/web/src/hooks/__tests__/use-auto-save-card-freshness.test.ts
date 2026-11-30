// @vitest-environment jsdom
import "fake-indexeddb/auto";
import { readDraft, removeDraft, writeDraft } from "@/lib/card-drafts";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
vi.mock("@/lib/client-cache/user-context", () => ({
  useOptionalAppShellUser: () => ({ id: "account-a" }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "account-a" } } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  }),
}));
import { isDraftOlderThanCard, useAutoSaveCard } from "../use-auto-save-card";

const KEY = "deephaus:draft:account-a:card";
let root: Root, container: HTMLDivElement;
let hook: ReturnType<typeof useAutoSaveCard>;
type Props = {
  snapshot: string;
  save: (isCurrent: () => boolean) => Promise<void>;
  onRestore?: (value: string) => void;
  updatedAt?: string | null;
};
function Harness(props: Props) {
  hook = useAutoSaveCard({ cardId: "card", debounceMs: 20, ...props });
  return null;
}
async function render(props: Props) {
  await act(async () => {
    root.render(createElement(Harness, props));
  });
  await act(async () => {
    await readDraft(KEY);
  });
}
beforeEach(async () => {
  await removeDraft(KEY);
  await removeDraft(`${KEY}:saved-at`);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  container.remove();
});

describe("isDraftOlderThanCard", () => {
  it("compares the draft's write time with the card's last save", () => {
    const at = Date.parse("2026-11-30T10:00:00Z");
    expect(isDraftOlderThanCard(String(at - 1), "2026-11-30T10:00:00Z")).toBe(true);
    expect(isDraftOlderThanCard(String(at + 1), "2026-11-30T10:00:00Z")).toBe(false);
  });
  it("keeps a draft when either time is unknown", () => {
    expect(isDraftOlderThanCard(null, "2026-11-30T10:00:00Z")).toBe(false);
    expect(isDraftOlderThanCard(String(Date.now()), null)).toBe(false);
  });
});

it("discards a device draft older than the card's last save", async () => {
  await writeDraft(`${KEY}:saved-at`, String(Date.parse("2026-11-01T00:00:00Z")));
  await writeDraft(KEY, "old web draft");
  const onRestore = vi.fn();
  const save = vi.fn(async () => {});
  await render({ snapshot: "phone edit", save, onRestore, updatedAt: "2026-11-20T00:00:00Z" });
  await act(async () => {
    await vi.waitFor(async () => expect(await readDraft(KEY)).toBeNull());
  });
  expect(onRestore).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("restores a device draft newer than the card's last save", async () => {
  await writeDraft(`${KEY}:saved-at`, String(Date.parse("2026-11-20T00:00:00Z")));
  await writeDraft(KEY, "newer draft");
  const onRestore = vi.fn();
  await render({ snapshot: "server text", save: async () => {}, onRestore, updatedAt: "2026-11-01T00:00:00Z" });
  expect(onRestore).toHaveBeenCalledWith("newer draft");
});

it("records when a draft was written", async () => {
  const save = vi.fn(async () => {
    throw new Error("offline");
  });
  await render({ snapshot: "original", save });
  await render({ snapshot: "edit", save });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(21);
  });
  expect(await readDraft(KEY)).toBe("edit");
  expect(Number(await readDraft(`${KEY}:saved-at`))).toBeGreaterThan(0);
});

it("sends one request when a pending edit is flushed twice", async () => {
  let release!: () => void;
  const save = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  await render({ snapshot: "original", save });
  await render({ snapshot: "edit", save });
  let first!: Promise<void>, second!: Promise<void>;
  await act(async () => {
    first = hook.flush();
    second = hook.flush();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });
  await act(async () => {
    release();
    await Promise.all([first, second]);
  });
  // The debounce that was already queued finds the edit saved.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(21);
  });
  expect(save).toHaveBeenCalledTimes(1);
});

it("does not save again when only the save callback changes", async () => {
  const calls: string[] = [];
  const saveA = vi.fn(async () => {
    calls.push("a");
  });
  await render({ snapshot: "original", save: saveA });
  await render({ snapshot: "edit", save: saveA });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(21);
  });
  await act(async () => {
    await vi.waitFor(async () => expect(await readDraft(KEY)).toBeNull());
  });
  // The parent re-renders after the save with a new callback, same snapshot.
  const saveB = vi.fn(async () => {
    calls.push("b");
  });
  await render({ snapshot: "edit", save: saveB });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(calls).toEqual(["a"]);
});
