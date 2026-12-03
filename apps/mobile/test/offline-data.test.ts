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
  hasToken: true,
  cardOnDevice: true,
  // The server was written to after the replica's last sync.
  serverWrittenSince: false,
  suspendCard: vi.fn(),
  createCard: vi.fn(),
  getExam: vi.fn(),
  getProject: vi.fn(),
  listProjects: vi.fn(),
  suspendLocalCard: vi.fn(),
  createLocalCard: vi.fn(),
  getLocalBrowseCard: vi.fn(),
  getLocalExamDetail: vi.fn(),
  listLocalProjects: vi.fn(),
}));

vi.mock("@/lib/media-storage", () => ({ mediaDownloadsEnabled: false }));
vi.mock("@/lib/api", () => ({
  api: {
    submitReview: state.submitReview,
    deleteCard: state.deleteCard,
    listDecks: state.listDecks,
    browseBatch: state.browseBatch,
    suspendCard: state.suspendCard,
    createCard: state.createCard,
    getExam: state.getExam,
    getProject: state.getProject,
    listProjects: state.listProjects,
  },
}));
vi.mock("@/lib/auth-session", () => ({
  loadStoredSession: async () => ({
    user: { id: "user-1" },
    access_token: state.hasToken ? "token" : "",
  }),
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
  hasSyncedPowerSyncData: () => state.syncedOnce && !state.serverWrittenSince,
  markPowerSyncServerWrite: () => undefined,
}));
vi.mock("@deephaus/local-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/local-db")>()),
  submitLocalReview: state.submitLocalReview,
  deleteLocalCard: state.deleteLocalCard,
  getLocalStudyDeckOptions: state.getLocalStudyDeckOptions,
  batchLocalCardAction: state.batchLocalCardAction,
  localCardExists: async () => state.cardOnDevice,
  suspendLocalCard: state.suspendLocalCard,
  createLocalCard: state.createLocalCard,
  getLocalBrowseCard: state.getLocalBrowseCard,
  getLocalExamDetail: state.getLocalExamDetail,
  listLocalProjects: state.listLocalProjects,
}));

import { LocalCardParentMissingError } from "@deephaus/local-db";
import { CardGoneError, isCardGoneError, offlineData } from "@/lib/offline-data";

const dropped = () => new TypeError("Network request failed");
const serverDown = () => Object.assign(new Error("Bad gateway"), { status: 502 });
const notFound = (message: string) => Object.assign(new Error(message), { status: 404 });

beforeEach(() => {
  state.online = true;
  state.syncedOnce = false;
  state.pendingWrites = false;
  state.hasToken = true;
  state.cardOnDevice = true;
  state.serverWrittenSince = false;
  for (const mock of [
    state.submitReview,
    state.deleteCard,
    state.listDecks,
    state.submitLocalReview,
    state.deleteLocalCard,
    state.getLocalStudyDeckOptions,
    state.browseBatch,
    state.batchLocalCardAction,
    state.suspendCard,
    state.createCard,
    state.getExam,
    state.getProject,
    state.listProjects,
    state.suspendLocalCard,
    state.createLocalCard,
    state.getLocalBrowseCard,
    state.getLocalExamDetail,
    state.listLocalProjects,
  ]) {
    mock.mockReset();
  }
  state.suspendLocalCard.mockResolvedValue(undefined);
  state.getLocalBrowseCard.mockResolvedValue(null);
  state.getLocalExamDetail.mockResolvedValue(null);
  state.listLocalProjects.mockResolvedValue([]);
  state.listProjects.mockResolvedValue([]);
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

describe("a card that is not on this device", () => {
  beforeEach(() => {
    state.syncedOnce = true;
    state.cardOnDevice = false;
  });

  it("is graded on the server when online, never on the replica", async () => {
    state.submitReview.mockResolvedValue({ review_id: "server" });
    await expect(offlineData.submitReview("card-1", { rating: 3 })).resolves.toEqual({
      review_id: "server",
    });
    expect(state.submitLocalReview).not.toHaveBeenCalled();
  });

  it("gives the server's 404 when the server doesn't have it either", async () => {
    state.submitReview.mockRejectedValue(notFound("Card not found"));
    const error = await offlineData.submitReview("card-1", { rating: 3 }).catch((e) => e);
    expect(isCardGoneError(error)).toBe(true);
    expect(state.submitLocalReview).not.toHaveBeenCalled();
  });

  it("is reported gone offline, for a grade and for a suspend", async () => {
    state.online = false;
    await expect(offlineData.submitReview("card-1", { rating: 3 })).rejects.toBeInstanceOf(
      CardGoneError,
    );
    await expect(offlineData.suspendCard("card-1", true)).rejects.toBeInstanceOf(CardGoneError);
    expect(state.submitReview).not.toHaveBeenCalled();
    expect(state.suspendCard).not.toHaveBeenCalled();
    expect(state.suspendLocalCard).not.toHaveBeenCalled();
  });

  it("is reported gone without a session the server accepts", async () => {
    state.hasToken = false;
    await expect(offlineData.suspendCard("card-1", true)).rejects.toBeInstanceOf(CardGoneError);
    expect(state.suspendCard).not.toHaveBeenCalled();
  });

  it("is reported gone, not asked for twice, when the request already dropped", async () => {
    // Nothing queued and the server written to a moment ago: the server goes first.
    state.serverWrittenSince = true;
    state.submitReview.mockRejectedValue(dropped());
    await expect(offlineData.submitReview("card-1", { rating: 3 })).rejects.toBeInstanceOf(
      CardGoneError,
    );
    expect(state.submitReview).toHaveBeenCalledTimes(1);
    expect(state.submitLocalReview).not.toHaveBeenCalled();
  });

  it("has nothing left to delete offline", async () => {
    state.online = false;
    await expect(offlineData.deleteCard("card-1")).resolves.toBeUndefined();
    expect(state.deleteLocalCard).not.toHaveBeenCalled();
  });

  it("only a 404 or the typed error counts as gone", () => {
    expect(isCardGoneError(new CardGoneError())).toBe(true);
    expect(isCardGoneError(notFound("Card not found"))).toBe(true);
    expect(isCardGoneError(serverDown())).toBe(false);
    expect(isCardGoneError(dropped())).toBe(false);
  });
});

describe("a card on this device", () => {
  it("is suspended locally once the replica has synced", async () => {
    state.syncedOnce = true;
    await expect(offlineData.suspendCard("card-1", true)).resolves.toEqual({ ok: true });
    expect(state.suspendLocalCard).toHaveBeenCalledTimes(1);
    expect(state.suspendCard).not.toHaveBeenCalled();
  });

  it("is graded offline without checking its media again", async () => {
    state.syncedOnce = true;
    state.online = false;
    await expect(offlineData.submitReview("card-1", { rating: 3 })).resolves.toEqual({
      review_id: "local",
    });
  });
});

describe("a new card for a deck the replica doesn't have yet", () => {
  beforeEach(() => {
    state.syncedOnce = true;
    state.createLocalCard.mockRejectedValue(new LocalCardParentMissingError("deck"));
  });

  it("is made on the server when online", async () => {
    state.createCard.mockResolvedValue({ id: "server-card" });
    await expect(offlineData.createCard({ project_id: "deck-1", type: "basic" })).resolves.toEqual({
      id: "server-card",
    });
    expect(state.createCard).toHaveBeenCalledWith({ project_id: "deck-1", type: "basic" });
  });

  it("fails with a clear message offline", async () => {
    state.online = false;
    await expect(offlineData.createCard({ project_id: "deck-1" })).rejects.toThrow(
      "This deck isn't on this device. Adding a card to it needs a connection.",
    );
    expect(state.createCard).not.toHaveBeenCalled();
  });

  it("other local failures are not sent to the server", async () => {
    state.createLocalCard.mockRejectedValue(new Error("disk full"));
    await expect(offlineData.createCard({ project_id: "deck-1" })).rejects.toThrow("disk full");
    expect(state.createCard).not.toHaveBeenCalled();
  });
});

describe("a new card made from a source", () => {
  it("is put under that source locally, as on the server", async () => {
    state.syncedOnce = true;
    state.createLocalCard.mockResolvedValue({ id: "local-card", job_id: "job-1" });
    await offlineData.createCard({ project_id: "deck-1", source_id: "source-1", front: "Q" });
    const input = state.createLocalCard.mock.calls[0][1];
    expect(input).toMatchObject({ projectId: "deck-1", sourceId: "source-1", front: "Q" });
    expect(input).not.toHaveProperty("source_id");
  });
});

describe("a read by id that the replica has nothing for", () => {
  beforeEach(() => {
    state.syncedOnce = true;
    // Reads are local while a write is queued.
    state.pendingWrites = true;
  });

  it("asks the server when online: the exam may have been made a moment ago", async () => {
    state.getExam.mockResolvedValue({ exam: { id: "exam-1" } });
    await expect(offlineData.getExam("exam-1")).resolves.toEqual({ exam: { id: "exam-1" } });
  });

  it("keeps the server's answer when it has no such exam either", async () => {
    state.getExam.mockRejectedValue(notFound("Exam not found on the server"));
    await expect(offlineData.getExam("exam-1")).rejects.toThrow("Exam not found on the server");
  });

  it("is not found when the server can't be reached", async () => {
    state.getExam.mockRejectedValue(dropped());
    await expect(offlineData.getExam("exam-1")).rejects.toThrow("Exam not found");
    expect(state.getLocalExamDetail).toHaveBeenCalledTimes(1);
  });

  it("is not found offline, without trying the server", async () => {
    state.online = false;
    await expect(offlineData.getExam("exam-1")).rejects.toThrow("Exam not found");
    expect(state.getExam).not.toHaveBeenCalled();
  });

  it("uses the replica when it has the exam", async () => {
    state.getLocalExamDetail.mockResolvedValue({ exam: { id: "exam-1", name: "Local" } });
    await expect(offlineData.getExam("exam-1")).resolves.toEqual({
      exam: { id: "exam-1", name: "Local" },
    });
    expect(state.getExam).not.toHaveBeenCalled();
  });
});

describe("finding a deck for its page", () => {
  const deck = { id: "deck-1", name: "Anatomy", deck_name: "Anatomy" };

  beforeEach(() => {
    state.syncedOnce = true;
  });

  it("is here when the replica has it and reads are local", async () => {
    state.pendingWrites = true;
    state.listLocalProjects.mockResolvedValue([deck]);
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "here", project: deck });
    expect(state.getProject).not.toHaveBeenCalled();
  });

  it("is ahead when only the server has it yet", async () => {
    state.pendingWrites = true;
    state.listProjects.mockResolvedValue([deck]);
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "ahead", project: deck });
    expect(state.getProject).not.toHaveBeenCalled();
  });

  it("is gone when the server agrees it doesn't exist", async () => {
    state.pendingWrites = true;
    state.getProject.mockRejectedValue(notFound("Deck not found"));
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "gone", project: null });
  });

  it("is gone offline when a synced replica doesn't have it", async () => {
    state.online = false;
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "gone", project: null });
    expect(state.getProject).not.toHaveBeenCalled();
  });

  it("can't say when the replica lacks it and the server can't be reached", async () => {
    state.pendingWrites = true;
    state.listProjects.mockRejectedValue(dropped());
    await expect(offlineData.findDeck("deck-1")).rejects.toThrow("Network request failed");
  });

  it("asks the server first with nothing queued, and takes its word that the deck is gone", async () => {
    state.listLocalProjects.mockResolvedValue([deck]);
    state.getProject.mockRejectedValue(notFound("Deck not found"));
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "gone", project: null });
  });

  it("is not gone when the server's list is cut short but the deck's own route has it", async () => {
    state.getProject.mockResolvedValue(deck);
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "here", project: deck });
  });

  it("can't say when the list lacks it and the deck's own route fails some other way", async () => {
    state.getProject.mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    await expect(offlineData.findDeck("deck-1")).rejects.toThrow("Forbidden");
  });

  it("falls back to the replica's copy during a server outage", async () => {
    state.listLocalProjects.mockResolvedValue([deck]);
    state.listProjects.mockRejectedValue(serverDown());
    await expect(offlineData.findDeck("deck-1")).resolves.toEqual({ state: "here", project: deck });
  });
});
