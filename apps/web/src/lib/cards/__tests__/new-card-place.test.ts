import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { firstNewPosition } from "@/lib/cards/new-card-place";
import { chunkSortOrder } from "@/lib/jobs/processor";
import { generationRunStateSchema, placeRunState, runStatePlace } from "@/lib/jobs/run-state";

const end = { placement: "end", edge: 40 } as const;
const start = { placement: "start", edge: -5 } as const;

describe("where new cards go", () => {
  it("numbers a batch after the deck's last card or before its first", () => {
    expect(firstNewPosition(end, 3)).toBe(41);
    expect(firstNewPosition(start, 3)).toBe(-8);
    expect(firstNewPosition({ placement: "end", edge: null }, 3)).toBe(0);
    expect(firstNewPosition({ placement: "start", edge: null }, 3)).toBe(0);
  });

  it("keeps a run in source order on either side of the deck", () => {
    for (const place of [end, start]) {
      const orders = [0, 1, 2].flatMap((chunk) => [0, 1, 255].map((card) => chunkSortOrder(place, chunk, 3, card)));
      expect(orders).toEqual([...orders].sort((a, b) => a - b));
      expect(new Set(orders).size).toBe(orders.length);
      if (place === end) expect(Math.min(...orders)).toBeGreaterThan(40);
      else expect(Math.max(...orders)).toBeLessThan(-5);
    }
  });

  it("carries the place from one step of a run to the next", () => {
    const rest = {
      step: 1, pending: [3], tokenUsage: 0, failedChunks: 0, savedCards: 0, occlusionCards: 0, occlusionNote: null,
    };
    for (const place of [end, start]) {
      const state = generationRunStateSchema.parse(JSON.parse(JSON.stringify({ ...rest, ...placeRunState(place) })));
      expect(runStatePlace(state)).toEqual(place);
    }
    // A run that began before the setting existed finishes where it started.
    expect(runStatePlace(generationRunStateSchema.parse({ ...rest, existingMin: -512 }))).toEqual({ placement: "start", edge: -512 });
  });
});
