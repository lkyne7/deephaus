import { describe, expect, it } from "vitest";
import { readTurn } from "@/lib/create-agent/turns";

type Answer = { data: unknown; error: { message: string } | null };

/** Answers the turn's row and its events. */
function database(turn: Answer, events: Answer) {
  const from = (table: string) => {
    const answer = table === "agent_turns" ? turn : events;
    const query = {
      select: () => query,
      eq: () => query,
      gt: () => query,
      order: () => query,
      maybeSingle: async () => answer,
      limit: async () => answer,
    };
    return query;
  };
  return { from } as never;
}

const row = { id: "turn-1", status: "done", message: "Hi", created_at: "2026-12-10", updated_at: "2026-12-10" };
const busy = { data: null, error: { message: "busy" } };

describe("readTurn", () => {
  it("reads a finished turn with its events", async () => {
    const events = { data: [{ first_seq: 1, events: [{ type: "done" }] }], error: null };
    await expect(readTurn(database({ data: row, error: null }, events), "deck", "turn-1", 0)).resolves.toMatchObject({
      status: "done",
      events: [{ type: "done", seq: 1 }],
    });
  });

  it("is null only for a turn that isn't there", async () => {
    await expect(readTurn(database({ data: null, error: null }, busy), "deck", "turn-1", 0)).resolves.toBeNull();
  });

  it("fails, to be tried again, when the turn or its events can't be read", async () => {
    await expect(readTurn(database(busy, busy), "deck", "turn-1", 0)).rejects.toThrow("busy");
    // Answering "done" with no events would end the reply without its last words.
    await expect(readTurn(database({ data: row, error: null }, busy), "deck", "turn-1", 0)).rejects.toThrow("busy");
  });
});
