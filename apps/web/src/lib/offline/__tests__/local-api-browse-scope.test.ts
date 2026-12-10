import { afterEach, beforeEach, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  browseLocalCards: vi.fn(async () => ({ cards: [], total: 0 })),
  browseLocalCardTargets: vi.fn(async () => ({ ids: [] })),
}));

vi.mock("@deephaus/local-db", async (original) => ({
  ...(await original<typeof import("@deephaus/local-db")>()),
  ...local,
}));
vi.mock("@/lib/offline/db", () => ({
  offlineEnabled: true,
  ensurePowerSyncAccountReady: async () => true,
  // An edit still uploading: online reads come from the replica until it is done.
  hasPendingPowerSyncWrites: async () => true,
  hasPowerSyncSyncedOnce: () => true,
  hasSyncedPowerSyncData: () => true,
  getPowerSync: () => ({}),
  getPowerSyncUserId: async () => "user-1",
}));
vi.mock("@/lib/offline/media", () => ({ mediaDownloadsEnabled: false }));

import { tryLocalApi } from "@/lib/offline/local-api";

beforeEach(() => {
  vi.stubGlobal("window", { location: { origin: "https://app.test" } });
  vi.stubGlobal("navigator", { onLine: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const scope = { deck_id: "d1", source_id: "s1", job_ids: ["j1", "j2"], card_ids: ["c1"] };
const query = "deck_id=d1&source_id=s1&job_ids=j1,j2&card_ids=c1";

it("keeps Select all to the source and new cards the list shows, not the whole deck", async () => {
  await tryLocalApi(`/api/browse/cards?${query}&select_all=1`);
  expect(local.browseLocalCardTargets).toHaveBeenCalledWith({}, expect.objectContaining(scope));
});

it("keeps the list to the same source and new cards", async () => {
  await tryLocalApi(`/api/browse/cards?${query}`);
  expect(local.browseLocalCards).toHaveBeenCalledWith({}, expect.objectContaining(scope));
});
