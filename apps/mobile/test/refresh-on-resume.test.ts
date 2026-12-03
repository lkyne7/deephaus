import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SYNC_RELOAD_DELAY_MS, SYNC_RELOAD_GAP_MS, createResumeRefresher } from "../lib/refresh-on-resume";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(focused = true) {
  const state = { focused, release: [] as Array<() => void> };
  const load = vi.fn(() => new Promise<void>((resolve) => state.release.push(resolve)));
  const refresher = createResumeRefresher({ load, isFocused: () => state.focused });
  const finish = async () => {
    state.release.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { state, load, refresher, finish };
}

it("reloads at once when the app comes to the foreground", () => {
  const { load, refresher } = setup();
  refresher.now();
  expect(load).toHaveBeenCalledTimes(1);
});

it("leaves a screen that is not on show alone", async () => {
  const { load, refresher } = setup(false);
  refresher.now();
  refresher.soon();
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_GAP_MS * 2);
  expect(load).not.toHaveBeenCalled();
});

it("turns a burst of synced changes into one reload", async () => {
  const { load, refresher } = setup();
  for (let i = 0; i < 50; i++) refresher.soon();
  expect(load).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_DELAY_MS);
  expect(load).toHaveBeenCalledTimes(1);
});

it("keeps sync reloads apart however often data arrives", async () => {
  const { load, refresher, finish } = setup();
  refresher.soon();
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_DELAY_MS);
  await finish();
  // A large sync: a checkpoint every second for a minute.
  for (let second = 0; second < 60; second++) {
    refresher.soon();
    await vi.advanceTimersByTimeAsync(1_000);
    await finish();
  }
  // One at the start, then at most one per gap.
  expect(load.mock.calls.length).toBeLessThanOrEqual(1 + Math.ceil(60_000 / SYNC_RELOAD_GAP_MS));
  expect(load.mock.calls.length).toBeGreaterThan(1);
});

it("does not start a second load while one is running, but catches up after it", async () => {
  const { load, refresher, finish } = setup();
  refresher.now();
  refresher.now();
  refresher.soon();
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_DELAY_MS);
  expect(load).toHaveBeenCalledTimes(1);
  await finish();
  // What arrived meanwhile is picked up by one more reload, after the gap.
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_GAP_MS);
  expect(load).toHaveBeenCalledTimes(2);
});

it("survives a loader that throws, and stops when disposed", async () => {
  const load = vi.fn(async () => {
    throw new Error("offline");
  });
  const refresher = createResumeRefresher({ load, isFocused: () => true });
  refresher.now();
  await vi.advanceTimersByTimeAsync(0);
  refresher.now();
  await vi.advanceTimersByTimeAsync(0);
  expect(load).toHaveBeenCalledTimes(2);
  refresher.soon();
  refresher.dispose();
  await vi.advanceTimersByTimeAsync(SYNC_RELOAD_GAP_MS * 2);
  expect(load).toHaveBeenCalledTimes(2);
});
