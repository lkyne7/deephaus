import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));

import { MAX_CARDS_PER_JOB, cardsForCredits } from "@deephaus/shared";
import { reservedRunTerms, usageLimitSectionsNote } from "@/lib/jobs/processor";

/** A database client that answers the one read of a run's credit hold. */
function holdClient(row: { reserved_credits: number; metadata: Record<string, unknown> } | null) {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { from: () => query } as never;
}

describe("a run's card limit", () => {
  it("is 5,000 cards", () => {
    expect(MAX_CARDS_PER_JOB).toBe(5000);
  });

  it("keeps the cap when the whole hold was granted", async () => {
    const terms = await reservedRunTerms(
      holdClient({ reserved_credits: 3700, metadata: { quality_level: "medium", requested_credits: 3700 } }),
      "tx-1",
      "low",
    );
    expect(terms).toEqual({ qualityLevel: "medium", cardLimit: 5000, usageLimited: false });
  });

  it("keeps the cards the rest of the limit pays for when the hold was cut", async () => {
    const medium = await reservedRunTerms(
      holdClient({ reserved_credits: 1498, metadata: { quality_level: "medium", requested_credits: 3700 } }),
      "tx-1",
      "low",
    );
    expect(medium).toEqual({ qualityLevel: "medium", cardLimit: 1498, usageLimited: true });

    const low = await reservedRunTerms(
      holdClient({ reserved_credits: 100, metadata: { quality_level: "low", requested_credits: 925 } }),
      "tx-1",
      "medium",
    );
    expect(low.cardLimit).toBe(400);
  });

  it("never lets a cut hold go past the cap", async () => {
    const terms = await reservedRunTerms(
      holdClient({ reserved_credits: 4000, metadata: { quality_level: "low", requested_credits: 9000 } }),
      "tx-1",
      "medium",
    );
    expect(terms.cardLimit).toBe(5000);
  });

  it("treats an older hold without a requested amount as whole", async () => {
    const terms = await reservedRunTerms(
      holdClient({ reserved_credits: 20, metadata: { quality_level: "high" } }),
      "tx-1",
      "medium",
    );
    expect(terms).toEqual({ qualityLevel: "high", cardLimit: 5000, usageLimited: false });
  });

  it("counts whole cards for whole credits", () => {
    expect(cardsForCredits(7, "high")).toBe(3);
    expect(cardsForCredits(7, "low")).toBe(28);
    expect(cardsForCredits(0, "medium")).toBe(0);
  });
});

describe("usageLimitSectionsNote", () => {
  it("says how many sections the limit left", () => {
    expect(usageLimitSectionsNote(0, 534)).toBeNull();
    expect(usageLimitSectionsNote(210, 534)).toBe(
      "You reached your usage limit with 210 of 534 sections still to write.",
    );
    expect(usageLimitSectionsNote(1, 1)).toBe(
      "You reached your usage limit with 1 of 1 section still to write.",
    );
  });
});
