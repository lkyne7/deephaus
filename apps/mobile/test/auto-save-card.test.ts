// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  drafts: new Map<string, string>(),
  userId: "account-a",
  sessionUserId: "account-a" as string | null,
  holdGet: null as Promise<void> | null,
}));
vi.mock("@/lib/auth-session", () => ({
  loadStoredSession: async () => (state.sessionUserId ? { user: { id: state.sessionUserId } } : null),
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ user: { id: state.userId } }) }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {
  getItem: async (key: string) => {
    if (state.holdGet) await state.holdGet;
    return state.drafts.get(key) ?? null;
  },
  setItem: async (key: string, value: string) => { state.drafts.set(key, value); },
  removeItem: async (key: string) => { state.drafts.delete(key); },
} }));
import { useAutoSaveCard } from "../hooks/use-auto-save-card";
import { decodeDraft, encodeDraft } from "../lib/card-draft";
type Props = { snapshot: string; save: () => Promise<void>; onRestore?: (snapshot: string) => void };
const KEY = "deephaus:draft:account-a:fixture";
let root: Root;
let hook: ReturnType<typeof useAutoSaveCard>;
function Harness(props: Props) {
  hook = useAutoSaveCard({ cardId: "fixture", debounceMs: 20, ...props });
  return null;
}
async function render(props: Props) {
  await act(async () => { root.render(createElement(Harness, props)); });
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.drafts.clear();
  state.sessionUserId = "account-a";
  state.holdGet = null;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });
it("queues a reverted edit behind the older save and preserves it until saved", async () => {
  let release!: () => void;
  const commits: string[] = [];
  const older = async () => { await new Promise<void>((resolve) => { release = resolve; }); commits.push("edited"); };
  const reverted = async () => { commits.push("original"); };
  await render({ snapshot: "original", save: older });
  await render({ snapshot: "edited", save: older });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  await render({ snapshot: "original", save: reverted });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  const draft = state.drafts.get("deephaus:draft:account-a:fixture");
  await act(async () => { release(); });
  expect(decodeDraft(draft)?.snapshot).toBe("original");
  await vi.waitFor(() => expect(commits).toEqual(["edited", "original"]));
  expect(state.drafts.size).toBe(0);
});
it("does not keep a stale draft when undo happens before autosave starts", async () => {
  const save = vi.fn(async () => {});
  await render({ snapshot: "original", save });
  await render({ snapshot: "abandoned", save });
  await render({ snapshot: "original", save });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  expect(state.drafts.size).toBe(0);
  expect(save).toHaveBeenCalledTimes(1);
});
it("does not send the same save again when the screen re-renders after saving", async () => {
  const first = vi.fn(async () => {});
  const second = vi.fn(async () => {});
  await render({ snapshot: "original", save: first });
  await render({ snapshot: "edited", save: first });
  let release!: () => void;
  // Hold device storage, as a slow AsyncStorage would after the network save.
  state.holdGet = new Promise<void>((resolve) => { release = resolve; });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  expect(first).toHaveBeenCalledTimes(1);
  // Storing the saved card gives the screen a new save callback.
  await render({ snapshot: "edited", save: second });
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  await act(async () => { release(); });
  expect(second).not.toHaveBeenCalled();
  expect(hook.status).toBe("saved");
});
it("saves with a stored session offline, but not into another account", async () => {
  const save = vi.fn(async () => {});
  await render({ snapshot: "original", save });
  state.sessionUserId = "account-b";
  await render({ snapshot: "edited", save });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  expect(save).not.toHaveBeenCalled();
  expect(hook.status).toBe("error");
  state.sessionUserId = "account-a";
  await act(async () => { await hook.flush(); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(hook.status).toBe("saved");
});
it("discard drops a failing edit so leaving no longer retries it", async () => {
  const save = vi.fn(async () => { throw new Error("Card not found"); });
  await render({ snapshot: "original", save });
  await render({ snapshot: "edited", save });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  expect(hook.status).toBe("error");
  await expect(hook.flush()).rejects.toThrow("Card not found");
  await act(async () => { await hook.discard(); });
  expect(hook.status).toBe("idle");
  expect(state.drafts.size).toBe(0);
  save.mockClear();
  await act(async () => { await hook.flush(); });
  expect(save).not.toHaveBeenCalled();
});

const text = (front: string, tags?: string[]) =>
  JSON.stringify({ type: "basic", front, back: "answer", ...(tags ? { tags } : {}) });
it("stores a draft with the card content it was written over", async () => {
  const save = vi.fn(async () => { throw new Error("offline"); });
  await render({ snapshot: text("one"), save });
  await render({ snapshot: text("two"), save });
  expect(decodeDraft(state.drafts.get(KEY))).toEqual({ snapshot: text("two"), base: text("one") });
});
it("restores a leftover draft when the card has not changed since", async () => {
  state.drafts.set(KEY, encodeDraft(text("mine"), text("one")));
  const onRestore = vi.fn();
  await render({ snapshot: text("one", ["cardio"]), save: async () => {}, onRestore });
  await vi.waitFor(() => expect(onRestore).toHaveBeenCalledWith(text("mine")));
  expect(hook.status).toBe("pending");
});
it("drops a leftover draft instead of restoring it over a card changed since", async () => {
  state.drafts.set(KEY, encodeDraft(text("mine"), text("one")));
  const onRestore = vi.fn();
  const save = vi.fn(async () => {});
  // Another device has rewritten the card since the draft was left.
  await render({ snapshot: text("newer", ["cardio"]), save, onRestore });
  await vi.waitFor(() => expect(state.drafts.size).toBe(0));
  await act(async () => { await vi.advanceTimersByTimeAsync(50); });
  expect(onRestore).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  expect(hook.status).toBe("idle");
});
it("keeps a newer draft restorable when an older save finishes under it", async () => {
  let release!: () => void;
  const slow = async () => { await new Promise<void>((resolve) => { release = resolve; }); };
  await render({ snapshot: text("one"), save: slow });
  await render({ snapshot: text("two"), save: slow });
  await act(async () => { await vi.advanceTimersByTimeAsync(21); });
  // Typed while the save of "two" is still on its way.
  await render({ snapshot: text("three"), save: async () => { throw new Error("killed"); } });
  await act(async () => { release(); });
  // The card now holds "two", and the waiting draft says so.
  await vi.waitFor(() =>
    expect(decodeDraft(state.drafts.get(KEY))).toEqual({ snapshot: text("three"), base: text("two") }),
  );
});
