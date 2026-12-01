import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ready: vi.fn<() => Promise<boolean>>(),
  pending: vi.fn<() => Promise<boolean>>(),
}));

vi.mock("@/lib/offline/db", () => ({
  offlineEnabled: true,
  ensurePowerSyncAccountReady: state.ready,
  hasPendingPowerSyncWrites: state.pending,
  hasPowerSyncSyncedOnce: () => true,
  hasSyncedPowerSyncData: () => true,
  getPowerSync: () => ({}),
  getPowerSyncUserId: async () => "user-1",
}));
vi.mock("@/lib/offline/media", () => ({ mediaDownloadsEnabled: false }));

import { tryLocalApi } from "@/lib/offline/local-api";

const never = () => new Promise<boolean>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { location: { origin: "https://app.test" } });
  vi.stubGlobal("navigator", { onLine: true });
  state.ready.mockReset();
  state.pending.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an online read and the local replica", () => {
  it("goes to the server when the replica isn't ready within a moment", async () => {
    state.ready.mockImplementation(never);
    const result = tryLocalApi("/api/browse/cards?limit=50");
    await vi.advanceTimersByTimeAsync(300);

    await expect(result).resolves.toBeNull();
    expect(state.pending).not.toHaveBeenCalled();
  });

  it("goes to the server when the upload queue can't be read within a moment", async () => {
    state.ready.mockResolvedValue(true);
    state.pending.mockImplementation(never);
    const result = tryLocalApi("/api/browse/cards?limit=50");
    await vi.advanceTimersByTimeAsync(300);

    await expect(result).resolves.toBeNull();
  });

  it("goes to the server when the replica fails to open", async () => {
    state.ready.mockRejectedValue(new Error("Sign back into the previous account"));
    const result = tryLocalApi("/api/browse/cards?limit=50");
    await vi.advanceTimersByTimeAsync(0);

    await expect(result).resolves.toBeNull();
  });
});

describe("waiting for the replica", () => {
  it("still waits for it before an offline read", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    let open!: (value: boolean) => void;
    state.ready.mockImplementation(() => new Promise<boolean>((resolve) => (open = resolve)));
    state.pending.mockResolvedValue(false);
    let settled = false;
    const result = tryLocalApi("/api/unhandled-route").then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(settled).toBe(false);
    open(true);
    await expect(result).resolves.toBeNull();
    expect(state.pending).toHaveBeenCalled();
  });

  it("still waits for it before a write", async () => {
    let open!: (value: boolean) => void;
    state.ready.mockImplementation(() => new Promise<boolean>((resolve) => (open = resolve)));
    state.pending.mockResolvedValue(false);
    let settled = false;
    const result = tryLocalApi("/api/unhandled-route", { method: "POST", body: "{}" }).then((value) => {
      settled = true;
      return value;
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(settled).toBe(false);
    open(true);
    await expect(result).resolves.toBeNull();
  });
});
