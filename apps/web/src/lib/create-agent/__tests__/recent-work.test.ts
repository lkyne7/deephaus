import { foldedRecentState, markWorkSeen, parseSeenWork, recentRows, type CreateRecentDeck, type RecentTask } from "@deephaus/shared";
import { describe, expect, it } from "vitest";
import { deckWork, type JobWorkRow } from "@/lib/create-agent/recent-work";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const job = (over: Partial<JobWorkRow>): JobWorkRow => ({
  status: "ready",
  created_at: ago(300),
  updated_at: ago(60),
  cancel_requested_at: null,
  queued_source_ids: null,
  next_job_id: null,
  chain_error: null,
  ...over,
});

describe("deckWork", () => {
  it("is running while a reply or a card run is", () => {
    expect(deckWork([{ status: "running", updated_at: ago(1) }], [], NOW)?.status).toBe("running");
    expect(deckWork([{ status: "done", updated_at: ago(1) }], [job({ status: "generating", updated_at: ago(20) })], NOW)?.status).toBe("running");
  });

  it("reports how the latest work ended", () => {
    expect(deckWork([{ status: "error", updated_at: ago(90) }], [job({})], NOW)).toEqual({ status: "done", at: ago(60) });
    expect(deckWork([{ status: "error", updated_at: ago(30) }], [job({})], NOW)).toEqual({ status: "failed", at: ago(30) });
  });

  it("counts work that went quiet as failed", () => {
    expect(deckWork([{ status: "running", updated_at: ago(120) }], [], NOW)?.status).toBe("failed");
    expect(deckWork([], [job({ status: "generating", updated_at: ago(16 * 60) })], NOW)?.status).toBe("failed");
  });

  it("ignores cards added by hand and work the person stopped", () => {
    expect(deckWork([], [job({ created_at: ago(60) })], NOW)).toBeNull();
    expect(deckWork([{ status: "stopped", updated_at: ago(5) }], [job({})], NOW)).toBeNull();
    expect(deckWork([], [job({ cancel_requested_at: ago(61) })], NOW)).toBeNull();
  });

  it("keeps running between the sources of one run", () => {
    const queued = { queued_source_ids: ["s2"], updated_at: ago(2) };
    expect(deckWork([], [job(queued)], NOW)?.status).toBe("running");
    expect(deckWork([], [job({ ...queued, chain_error: "limit" })], NOW)?.status).toBe("done");
    expect(deckWork([], [job({ ...queued, updated_at: ago(90) })], NOW)?.status).toBe("done");
  });
});

describe("recentRows", () => {
  const deck = (over: Partial<CreateRecentDeck> = {}): CreateRecentDeck => ({
    id: "a",
    name: "Planets",
    updatedAt: ago(100),
    work: null,
    ...over,
  });
  const task = (over: Partial<RecentTask>): RecentTask => ({
    kind: "generation",
    status: "running",
    title: "Run",
    projectId: "a",
    createdAt: NOW - 50_000,
    ...over,
  });
  const state = (input: Partial<Parameters<typeof recentRows>[0]>) =>
    recentRows({ decks: [deck()], tasks: [], seen: {}, ...input })[0]?.state;
  const finished = deck({ work: { status: "done", at: ago(10) } });

  it("runs for a reply here, work on the server or a task here, even on the open deck", () => {
    expect(state({ replying: new Set(["a"]), openDeckId: "a" })).toBe("running");
    expect(state({ decks: [deck({ work: { status: "running", at: ago(1) } })] })).toBe("running");
    expect(recentRows({ decks: [deck()], tasks: [task({ cardsAdded: 4 })], seen: {} })[0]).toMatchObject({ state: "running", cards: 4 });
  });

  it("marks finished work until it has been looked at", () => {
    expect(state({ decks: [finished] })).toBe("ready");
    expect(state({ decks: [finished], openDeckId: "a" })).toBeNull();
    expect(state({ decks: [finished], seen: markWorkSeen({}, finished) })).toBeNull();
    // Saved after the work ended: it was open somewhere.
    expect(state({ decks: [{ ...finished, updatedAt: ago(9) }] })).toBeNull();
    // Seen once, then worked on again.
    expect(state({ decks: [finished], seen: { a: ago(500) } })).toBe("ready");
  });

  it("takes a run's outcome from the server when it reports one", () => {
    const ended = task({ status: "ready", jobId: "j" });
    expect(state({ tasks: [ended] })).toBeNull();
    expect(state({ decks: [deck({ work: undefined })], tasks: [ended] })).toBe("ready");
    // An upload that failed never reached the server.
    expect(state({ tasks: [task({ status: "failed" })] })).toBe("failed");
    expect(state({ decks: [finished], tasks: [task({ status: "failed" })] })).toBe("ready");
  });

  it("lists a deck that has work but no saved conversation yet", () => {
    const rows = recentRows({ decks: [deck()], tasks: [], replying: new Set(["new"]), names: new Map([["new", "Moons"]]), seen: {} });
    expect(rows[0]).toEqual({ id: "new", name: "Moons", state: "running", cards: 0, pinned: false });
    expect(rows).toHaveLength(2);
  });

  it("orders by the last request or edit, not by the last save", () => {
    const ids = (decks: CreateRecentDeck[], openDeckId?: string) =>
      recentRows({ decks, tasks: [], seen: {}, openDeckId }).map((row) => row.id);
    const older = deck({ id: "older", activeAt: ago(500), updatedAt: ago(900) });
    const newer = deck({ id: "newer", activeAt: ago(50), updatedAt: ago(900) });
    expect(ids([older, newer])).toEqual(["newer", "older"]);
    // Opened a moment ago, which saves its conversation.
    expect(ids([{ ...older, updatedAt: ago(0) }, newer], "older")).toEqual(["newer", "older"]);
    // Asked for something.
    expect(ids([{ ...older, activeAt: ago(1) }, newer])).toEqual(["older", "newer"]);
    // A server that doesn't report activity: its own order stands.
    expect(ids([deck({ id: "x" }), deck({ id: "y" })])).toEqual(["x", "y"]);
  });

  it("keeps pinned decks on top, newest pin first, whatever is worked on", () => {
    const rows = recentRows({
      decks: [
        deck({ id: "busy", activeAt: ago(1) }),
        deck({ id: "first", activeAt: ago(2), pinnedAt: ago(90) }),
        deck({ id: "second", activeAt: null, pinnedAt: ago(30) }),
      ],
      tasks: [],
      replying: new Set(["new"]),
      names: new Map([["new", "Moons"]]),
      seen: {},
    });
    expect(rows.map((row) => [row.id, row.pinned])).toEqual([
      ["second", true],
      ["first", true],
      ["new", false],
      ["busy", false],
    ]);
  });

  it("folds to the most pressing state", () => {
    const rows = recentRows({
      decks: [finished, deck({ id: "b", work: { status: "failed", at: ago(5) } })],
      tasks: [],
      seen: {},
    });
    expect(foldedRecentState(rows)).toBe("failed");
    expect(foldedRecentState([])).toBeNull();
  });

  it("reads back only well-formed seen marks", () => {
    expect(parseSeenWork('{"a":"x","b":2}')).toEqual({ a: "x" });
    expect(parseSeenWork("[1]")).toEqual({});
    expect(parseSeenWork("nope")).toEqual({});
  });
});
