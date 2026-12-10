import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  userId: "account-a" as string | null,
  disk: new Map<string, string>(),
  reads: 0,
}));
vi.mock("@/lib/auth-session", () => ({
  peekStoredSession: async () => (state.userId ? { user: { id: state.userId } } : null),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => {
      state.reads += 1;
      return state.disk.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => void state.disk.set(key, value),
    getAllKeys: async () => [...state.disk.keys()],
    multiRemove: async (keys: string[]) => keys.forEach((key) => state.disk.delete(key)),
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.useRealTimers();
  state.userId = "account-a";
  state.disk.clear();
  state.reads = 0;
});

it("shows a saved screen again after a restart, and from memory after that", async () => {
  const first = await import("../lib/screen-cache");
  await first.saveScreen("exams", [{ id: "exam-1" }]);
  expect(first.peekScreen("account-a", "exams")).toEqual([{ id: "exam-1" }]);

  vi.resetModules();
  const restarted = await import("../lib/screen-cache");
  expect(restarted.peekScreen("account-a", "exams")).toBeUndefined();
  expect(await restarted.readScreen("exams")).toEqual([{ id: "exam-1" }]);
  expect(restarted.peekScreen("account-a", "exams")).toEqual([{ id: "exam-1" }]);
  const reads = state.reads;
  await restarted.readScreen("exams");
  expect(state.reads).toBe(reads);
});

it("never gives one account another's screens", async () => {
  const cache = await import("../lib/screen-cache");
  await cache.saveScreen("dashboard-stats", { due_now: 9 });
  expect(cache.peekScreen("account-b", "dashboard-stats")).toBeUndefined();
  state.userId = "account-b";
  expect(await cache.readScreen("dashboard-stats")).toBeUndefined();
  expect(cache.peekScreen("account-a", "dashboard-stats")).toBeUndefined();
  state.userId = "account-a";
  expect(await cache.readScreen("dashboard-stats")).toEqual({ due_now: 9 });
});

it("keeps nothing and gives nothing while signed out", async () => {
  state.userId = null;
  const cache = await import("../lib/screen-cache");
  await cache.saveScreen("exams", []);
  expect(state.disk.size).toBe(0);
  expect(await cache.readScreen("exams")).toBeUndefined();
  expect(cache.peekScreen(null, "exams")).toBeUndefined();
});

it("ignores a copy too old to be worth showing", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
  const cache = await import("../lib/screen-cache");
  await cache.saveScreen("exams", [{ id: "exam-1" }]);
  vi.setSystemTime(new Date("2026-12-09T00:00:01Z"));
  expect(cache.peekScreen("account-a", "exams")).toBeUndefined();
  expect(await cache.readScreen("exams")).toBeUndefined();
  vi.resetModules();
  expect(await (await import("../lib/screen-cache")).readScreen("exams")).toBeUndefined();
});

it("forgets every account's screens on sign-out and leaves other storage alone", async () => {
  const cache = await import("../lib/screen-cache");
  state.disk.set("@deephaus/other", "kept");
  await cache.saveScreen("exams", []);
  state.userId = "account-b";
  await cache.saveScreen("exams", []);
  await cache.clearScreenCache();
  expect([...state.disk.keys()]).toEqual(["@deephaus/other"]);
  expect(cache.peekScreen("account-b", "exams")).toBeUndefined();
});

it("reads a damaged copy as nothing saved", async () => {
  state.disk.set("@deephaus/screen-cache:account-a:exams", "{not json");
  const cache = await import("../lib/screen-cache");
  expect(await cache.readScreen("exams")).toBeUndefined();
});
