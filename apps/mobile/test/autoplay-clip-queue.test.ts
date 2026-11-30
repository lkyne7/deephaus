import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Listener = (status: { didJustFinish: boolean; playbackState: string; isLoaded: boolean; duration: number }) => void;
const players = vi.hoisted(() => [] as Array<{ uri: string; listener: Listener | null; removed: boolean }>);
vi.mock("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  createAudioPlayer: ({ uri }: { uri: string }) => {
    const entry = { uri, listener: null as Listener | null, removed: false };
    players.push(entry);
    return {
      addListener: (_event: string, listener: Listener) => {
        entry.listener = listener;
        return { remove: () => { entry.listener = null; } };
      },
      play: () => undefined,
      pause: () => undefined,
      remove: () => { entry.removed = true; },
    };
  },
}));
vi.mock("@deephaus/shared", () => ({ localMediaUri: () => null, extractCardAudioUrls: () => [] }));

import { CLIP_LOAD_TIMEOUT_MS, ClipQueue } from "../lib/study/use-autoplay-card-audio";

beforeEach(() => {
  players.length = 0;
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

it("moves on when a clip never loads", async () => {
  const queue = new ClipQueue();
  const done = queue.play(["a.mp3", "b.mp3"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(players.map((p) => p.uri)).toEqual(["a.mp3"]);
  await vi.advanceTimersByTimeAsync(CLIP_LOAD_TIMEOUT_MS + 1);
  expect(players[0].removed).toBe(true);
  expect(players.map((p) => p.uri)).toEqual(["a.mp3", "b.mp3"]);
  players[1].listener?.({ didJustFinish: true, playbackState: "ended", isLoaded: true, duration: 1 });
  await expect(done).resolves.toBeUndefined();
});

it("moves on when a clip fails", async () => {
  const queue = new ClipQueue();
  const done = queue.play(["a.mp3", "b.mp3"]);
  await vi.advanceTimersByTimeAsync(0);
  players[0].listener?.({ didJustFinish: false, playbackState: "failed", isLoaded: false, duration: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(players).toHaveLength(2);
  players[1].listener?.({ didJustFinish: true, playbackState: "ended", isLoaded: true, duration: 1 });
  await expect(done).resolves.toBeUndefined();
});

it("stop releases the player and settles play", async () => {
  const queue = new ClipQueue();
  const done = queue.play(["a.mp3", "b.mp3"]);
  await vi.advanceTimersByTimeAsync(0);
  queue.stop();
  await expect(done).resolves.toBeUndefined();
  expect(players).toHaveLength(1);
  expect(players[0].removed).toBe(true);
  expect(players[0].listener).toBeNull();
});
