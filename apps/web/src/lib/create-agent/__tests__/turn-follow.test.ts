import {
  AgentRequestError,
  followSavedTurn,
  nextInGenerationRun,
  sendAndFollowTurn,
  tallyAgentChange,
  GENERATION_RUN_NEXT_WAIT_MS,
  type AgentTurnPoll,
  type AgentTurnTransport,
  type CreateAgentChanges,
  type SequencedAgentEvent,
} from "@deephaus/shared";
import { describe, expect, it } from "vitest";
import { eventsAfter, turnStatus, TURN_LOST_AFTER_MS } from "@/lib/create-agent/turns";

const text = (delta: string, seq: number): SequencedAgentEvent => ({ type: "text", delta, seq });
const done = (seq: number): SequencedAgentEvent => ({ type: "done", seq } as SequencedAgentEvent);

function page(events: SequencedAgentEvent[], status: AgentTurnPoll["status"], more = false): AgentTurnPoll {
  const lastSeq = events.reduce((max, event) => Math.max(max, event.seq ?? 0), 0);
  return { id: "t", status, message: "", createdAt: "", events, lastSeq, more };
}

/** A saved turn holding `all`, read in pages after `after`. */
function savedTurn(all: SequencedAgentEvent[], status: AgentTurnPoll["status"] = "done") {
  const calls: number[] = [];
  const poll: AgentTurnTransport["poll"] = async (after) => {
    calls.push(after);
    return page(all.filter((event) => (event.seq ?? 0) > after), status);
  };
  return { poll, calls };
}

describe("sendAndFollowTurn", () => {
  it("reads a whole reply live without touching the saved turn", async () => {
    const { poll, calls } = savedTurn([]);
    const seen: Array<[string, boolean]> = [];
    const result = await sendAndFollowTurn(
      {
        stream: async (deliver) => {
          deliver({ type: "ping" });
          deliver(text("Hi", 1));
          deliver(done(2));
        },
        poll,
      },
      (event, live) => seen.push([event.type, live]),
      new AbortController().signal,
    );
    expect(result).toEqual({ status: "done", endedLive: true });
    expect(seen).toEqual([
      ["text", true],
      ["done", true],
    ]);
    expect(calls).toEqual([]);
  });

  it("carries on from the saved turn after the connection drops, once each", async () => {
    const all = [text("a", 1), text("b", 2), text("c", 3), done(4)];
    const { poll, calls } = savedTurn(all);
    const deltas: string[] = [];
    const result = await sendAndFollowTurn(
      {
        stream: async (deliver) => {
          deliver(all[0]!);
          deliver(all[1]!);
          throw new TypeError("Network request failed");
        },
        poll,
        pollMs: 1,
      },
      (event, live) => {
        if (event.type === "text") deltas.push(`${event.delta}:${live}`);
      },
      new AbortController().signal,
    );
    expect(result).toEqual({ status: "done", endedLive: false });
    expect(deltas).toEqual(["a:true", "b:true", "c:false"]);
    expect(calls[0]).toBe(2);
  });

  it("gives up on a stream that falls silent", async () => {
    const all = [text("a", 1), done(2)];
    const { poll } = savedTurn(all);
    const result = await sendAndFollowTurn(
      {
        stream: (deliver, signal) =>
          new Promise((_, reject) => {
            deliver(all[0]!);
            signal.addEventListener("abort", () => reject(new Error("aborted")));
          }),
        poll,
        stallMs: 20,
        pollMs: 1,
      },
      () => undefined,
      new AbortController().signal,
    );
    expect(result.status).toBe("done");
  });

  it("follows the first send when the message was already sent (409)", async () => {
    const { poll, calls } = savedTurn([text("x", 1), done(2)]);
    const result = await sendAndFollowTurn(
      {
        stream: async () => {
          throw new AgentRequestError("This message is already being answered.", 409);
        },
        poll,
        pollMs: 1,
      },
      () => undefined,
      new AbortController().signal,
    );
    expect(result.status).toBe("done");
    expect(calls[0]).toBe(0);
  });

  it("passes on a refused message", async () => {
    const { poll } = savedTurn([]);
    await expect(
      sendAndFollowTurn(
        {
          stream: async () => {
            throw new AgentRequestError("You've used your AI limit.", 402);
          },
          poll,
        },
        () => undefined,
        new AbortController().signal,
      ),
    ).rejects.toThrow("AI limit");
  });
});

describe("followSavedTurn", () => {
  it("keeps reading while the turn runs, and through a failed read", async () => {
    let call = 0;
    const poll: AgentTurnTransport["poll"] = async (after) => {
      call += 1;
      if (call === 1) return page([text("a", 1)], "running");
      if (call === 2) throw new TypeError("offline");
      expect(after).toBe(1);
      return page([text("b", 2), done(3)], "done");
    };
    const deltas: string[] = [];
    const status = await followSavedTurn(
      poll,
      0,
      (event) => {
        if (event.type === "text") deltas.push(event.delta);
      },
      new AbortController().signal,
      1,
    );
    expect(status).toBe("done");
    expect(deltas).toEqual(["a", "b"]);
  });

  it("reports a turn that was cut off", async () => {
    const status = await followSavedTurn(async () => page([], "lost"), 0, () => undefined, new AbortController().signal, 1);
    expect(status).toBe("lost");
  });

  it("stops at a turn that is gone", async () => {
    await expect(
      followSavedTurn(
        async () => {
          throw new AgentRequestError("Not found", 404);
        },
        0,
        () => undefined,
        new AbortController().signal,
        1,
      ),
    ).rejects.toThrow("Not found");
  });
});

describe("tallyAgentChange", () => {
  it("counts a replayed reply's changes without doing them", () => {
    const changes: CreateAgentChanges = { edited: 0, added: 0, deleted: 0 };
    const edited = new Set<string>();
    const card = { id: "c1" } as never;
    expect(tallyAgentChange({ type: "edited", cards: [card], before: [card] }, changes, edited)).toBe(true);
    tallyAgentChange({ type: "edited", cards: [card], before: [card] }, changes, edited);
    tallyAgentChange({ type: "added", cards: [card, card] } as never, changes, edited);
    tallyAgentChange({ type: "deleted", ids: ["c2"] }, changes, edited);
    expect(tallyAgentChange({ type: "generation_started", runs: [{ jobId: "j", label: "x", sourceIds: [] }] }, changes, edited)).toBe(false);
    expect(changes).toEqual({ edited: 1, added: 2, deleted: 1, generated: true });
  });
});

describe("nextInGenerationRun", () => {
  const ready = { status: "ready" as const, queued_source_ids: ["s2", "s3"], next_job_id: null, chain_error: null, cancel_requested_at: null };

  it("ends a job with nothing queued", () => {
    expect(nextInGenerationRun({ ...ready, queued_source_ids: [] }, 0)).toEqual({ kind: "end" });
  });

  it("waits for the server to start the next source, then follows it", () => {
    expect(nextInGenerationRun(ready, 1000)).toEqual({ kind: "wait" });
    expect(nextInGenerationRun({ ...ready, next_job_id: "j2" }, 1000)).toEqual({ kind: "next", jobId: "j2" });
  });

  it("says why the rest didn't start", () => {
    expect(nextInGenerationRun({ ...ready, chain_error: "Usage limit reached" }, 0)).toEqual({
      kind: "end",
      note: "2 more sources didn't start: Usage limit reached",
    });
    expect(nextInGenerationRun(ready, GENERATION_RUN_NEXT_WAIT_MS + 1).kind).toBe("end");
  });

  it("ends a stopped run", () => {
    expect(nextInGenerationRun({ ...ready, cancel_requested_at: "2026-12-08T00:00:00Z" }, 0)).toEqual({ kind: "end" });
  });
});

describe("saved turns on the server", () => {
  it("reads events after a point, across batches", () => {
    const rows = [
      { first_seq: 1, events: [{ type: "text", delta: "a" }, { type: "text", delta: "b" }] },
      { first_seq: 3, events: [{ type: "text", delta: "c" }, { type: "done" }] },
    ];
    const result = eventsAfter(rows, 2);
    expect(result.events.map((event) => event.seq)).toEqual([3, 4]);
    expect(result).toMatchObject({ lastSeq: 4, more: false });
    const capped = eventsAfter(rows, 0, 3);
    expect(capped).toMatchObject({ lastSeq: 3, more: true });
  });

  it("calls a running turn that stopped being bumped lost", () => {
    const now = Date.parse("2026-12-08T12:00:00Z");
    const fresh = new Date(now - 5_000).toISOString();
    const stale = new Date(now - TURN_LOST_AFTER_MS - 1).toISOString();
    expect(turnStatus({ status: "running", updated_at: fresh }, now)).toBe("running");
    expect(turnStatus({ status: "running", updated_at: stale }, now)).toBe("lost");
    expect(turnStatus({ status: "done", updated_at: stale }, now)).toBe("done");
  });
});
