import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  online: true,
  syncedOnce: false,
  pendingWrites: false,
  submitReview: vi.fn(),
  deleteCard: vi.fn(),
  listDecks: vi.fn(),
  submitLocalReview: vi.fn(),
  deleteLocalCard: vi.fn(),
  getLocalStudyDeckOptions: vi.fn(),
  browseBatch: vi.fn(),
  batchLocalCardAction: vi.fn(),
}));

vi.mock("@/lib/media-storage", () => ({ mediaDownloadsEnabled: false }));
vi.mock("@/lib/api", () => ({
  api: {
    submitReview: state.submitReview,
    deleteCard: state.deleteCard,
    listDecks: state.listDecks,
    browseBatch: state.browseBatch,
  },
}));
vi.mock("@/lib/auth-session", () => ({
  loadStoredSession: async () => ({ user: { id: "user-1" }, access_token: "token" }),
}));
vi.mock("@/lib/network-state", () => ({
  getCachedNetworkState: async () => ({
    isConnected: state.online,
    isInternetReachable: state.online,
  }),
}));
vi.mock("@/lib/powersync", () => ({
  offlineEnabled: true,
  ensurePowerSyncAccountReady: async () => undefined,
  getPowerSync: () => ({}),
  hasPendingPowerSyncWrites: async () => state.pendingWrites,
  hasPowerSyncSyncedOnce: () => state.syncedOnce,
  hasSyncedPowerSyncData: () => state.syncedOnce,
  markPowerSyncServerWrite: () => undefined,
}));
vi.mock("@deephaus/local-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/local-db")>()),
  submitLocalReview: state.submitLocalReview,
  deleteLocalCard: state.deleteLocalCard,
  getLocalStudyDeckOptions: state.getLocalStudyDeckOptions,
  batchLocalCardAction: state.batchLocalCardAction,
}));

import { offlineData } from "@/lib/offline-data";

const dropped = () => new TypeError("Network request failed");
const serverDown = () => Object.assign(new Error("Bad gateway"), { status: 502 });

beforeEach(() => {
  state.online = true;
  state.syncedOnce = false;
  state.pendingWrites = false;
  for (const mock of [
    state.submitReview,
    state.deleteCard,
    state.listDecks,
    state.submitLocalReview,
    state.deleteLocalCard,
    state.getLocalStudyDeckOptions,
    state.browseBatch,
    state.batchLocalCardAction,
  ]) {
    mock.mockReset();
  }
  state.submitLocalReview.mockResolvedValue({ review_id: "local" });
  state.deleteLocalCard.mockResolvedValue(undefined);
  state.getLocalStudyDeckOptions.mockResolvedValue([]);
});

describe("before the replica's first sync", () => {
  it("a review whose request dropped fails instead of being graded on an empty replica", async () => {
    state.submitReview.mockRejectedValue(dropped());
    await expect(offlineData.submitReview("card-1", { rating: 3 })).rejects.toThrow(
      "Network request failed",
    );
    expect(state.submitLocalReview).not.toHaveBeenCalled();
  });

  it("a delete whose request dropped fails instead of reporting a delete that found nothing", async () => {
    state.deleteCard.mockRejectedValue(dropped());
    await expect(offlineData.deleteCard("card-1")).rejects.toThrow("Network request failed");
    expect(state.deleteLocalCard).not.toHaveBeenCalled();
  });

  it("a read during a server outage fails instead of showing an empty library", async () => {
    state.listDecks.mockRejectedValue(serverDown());
    await expect(offlineData.listDecks()).rejects.toThrow("Bad gateway");
    expect(state.getLocalStudyDeckOptions).not.toHaveBeenCalled();
  });

  it("an offline read fails instead of showing an empty library", async () => {
    state.online = false;
    state.listDecks.mockRejectedValue(dropped());
    await expect(offlineData.listDecks()).rejects.toThrow("Network request failed");
    expect(state.getLocalStudyDeckOptions).not.toHaveBeenCalled();
  });
});

describe("once the replica has synced", () => {
  beforeEach(() => {
    state.syncedOnce = true;
  });

  it("a review is graded locally, with the same mutation id a dropped request carried", async () => {
    await offlineData.submitReview("card-1", { rating: 3, client_mutation_id: "m-1" });
    expect(state.submitReview).not.toHaveBeenCalled();
    expect(state.submitLocalReview.mock.calls[0][1]).toMatchObject({
      cardId: "card-1",
      grade: 3,
      mutationId: "m-1",
    });
  });

  it("a read during a server outage uses the replica", async () => {
    state.listDecks.mockRejectedValue(serverDown());
    await expect(offlineData.listDecks()).resolves.toEqual({ decks: [] });
  });

  it("an offline read uses the replica without trying the server", async () => {
    state.online = false;
    await expect(offlineData.listDecks()).resolves.toEqual({ decks: [] });
    expect(state.listDecks).not.toHaveBeenCalled();
  });

  it("a read the server refuses is not answered from the replica", async () => {
    state.listDecks.mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
    await expect(offlineData.listDecks()).rejects.toThrow("Unauthorized");
    expect(state.getLocalStudyDeckOptions).not.toHaveBeenCalled();
  });
});

describe("bulk card actions", () => {
  const ids = (count: number) => Array.from({ length: count }, (_, index) => `card-${index}`);
  const sentSizes = () => state.browseBatch.mock.calls.map(([body]) => body.card_ids.length);

  beforeEach(() => {
    state.browseBatch.mockResolvedValue({ updated: 1 });
    state.batchLocalCardAction.mockResolvedValue(undefined);
  });

  it("send a big selection to the server in parts, even once the replica has synced", async () => {
    state.syncedOnce = true;
    await offlineData.browseBatch({ action: "suspend", card_ids: ids(450) });
    expect(sentSizes()).toEqual([200, 200, 50]);
    expect(state.batchLocalCardAction).not.toHaveBeenCalled();
  });

  it("keep a small selection local and instant", async () => {
    state.syncedOnce = true;
    await offlineData.browseBatch({ action: "delete", card_ids: ids(10) });
    expect(state.browseBatch).not.toHaveBeenCalled();
    expect(state.batchLocalCardAction).toHaveBeenCalledTimes(1);
  });

  it("queue a big selection locally behind writes that haven't uploaded yet", async () => {
    state.syncedOnce = true;
    state.pendingWrites = true;
    await offlineData.browseBatch({ action: "suspend", card_ids: ids(450) });
    expect(state.browseBatch).not.toHaveBeenCalled();
    expect(state.batchLocalCardAction).toHaveBeenCalledTimes(1);
  });

  it("queue a big selection locally while offline", async () => {
    state.syncedOnce = true;
    state.online = false;
    await offlineData.browseBatch({ action: "unsuspend", card_ids: ids(450) });
    expect(state.browseBatch).not.toHaveBeenCalled();
    expect(state.batchLocalCardAction).toHaveBeenCalledTimes(1);
  });

  it("finish locally when the connection drops part-way", async () => {
    state.syncedOnce = true;
    state.browseBatch.mockResolvedValueOnce({ updated: 200 }).mockRejectedValueOnce(dropped());
    await offlineData.browseBatch({ action: "delete", card_ids: ids(450) });
    expect(state.batchLocalCardAction).toHaveBeenCalledTimes(1);
  });

  it("stay within the server's 500-card limit before the first sync", async () => {
    await offlineData.browseBatch({ action: "delete", card_ids: ids(1200) });
    expect(sentSizes()).toEqual([200, 200, 200, 200, 200, 200]);
  });
});
