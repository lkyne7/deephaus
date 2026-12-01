import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase, type Row, type Tables } from "@/lib/community/__tests__/fake-supabase";

vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const { requireUser, createClient } = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createClient: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/cache/invalidate", () => ({ invalidateUserStudyCaches: vi.fn() }));

import { POST } from "@/app/api/browse/batch/route";

/** One deck of `count` cards for "me", and one card that is someone else's. */
function seed(count: number): { tables: Tables; mine: string[]; theirs: string } {
  const mine = Array.from({ length: count }, () => randomUUID());
  const theirs = randomUUID();
  const card = (id: string, jobId: string): Row => ({ id, job_id: jobId, type: "basic", tags: [] });
  return {
    mine,
    theirs,
    tables: {
      projects: [
        { id: "deck", user_id: "me" },
        { id: "their-deck", user_id: "someone-else" },
      ],
      sources: [
        { id: "src", project_id: "deck" },
        { id: "their-src", project_id: "their-deck" },
      ],
      generation_jobs: [
        { id: "job", source_id: "src" },
        { id: "their-job", source_id: "their-src" },
      ],
      cards: [...mine.map((id) => card(id, "job")), card(theirs, "their-job")],
      card_reviews: [],
    },
  };
}

/** The fake client, noting how many ids each `.in()` filter was given. */
function client(tables: Tables) {
  const inSizes: number[] = [];
  const fake = fakeSupabase(tables);
  createClient.mockResolvedValue({
    ...fake,
    from: (table: string) => {
      const query = fake.from(table) as Record<string, (...args: unknown[]) => unknown>;
      const filter = query.in!;
      query.in = (path: unknown, values: unknown) => {
        inSizes.push((values as unknown[]).length);
        return filter(path, values);
      };
      return query;
    },
  });
  return inSizes;
}

function post(body: unknown) {
  return POST(
    new Request("https://app.test/api/browse/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /api/browse/batch", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUser.mockResolvedValue({ user: { id: "me" }, response: null });
  });

  it("deletes a large selection with its ids split across short filters", async () => {
    const { tables, mine, theirs } = seed(250);
    const inSizes = client(tables);

    const res = await post({ action: "delete", card_ids: [...mine, theirs] });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 250 });
    // Only the caller's cards go; the id that is someone else's is left alone.
    expect(tables.cards.map((card) => card.id)).toEqual([theirs]);
    expect(inSizes.length).toBeGreaterThan(2);
    expect(Math.max(...inSizes)).toBeLessThanOrEqual(100);
  });

  it("suspends a large selection the same way", async () => {
    const { tables, mine } = seed(250);
    const inSizes = client(tables);

    const res = await post({ action: "suspend", card_ids: mine });

    expect(await res.json()).toEqual({ updated: 250, suspended: true });
    expect(tables.card_reviews).toHaveLength(250);
    expect(tables.card_reviews.every((row) => row.suspended === true && row.cloze_ord === 0)).toBe(true);
    expect(Math.max(...inSizes)).toBeLessThanOrEqual(100);
  });

  it("answers 404 when none of the cards are the caller's", async () => {
    const { tables, theirs } = seed(1);
    client(tables);
    const res = await post({ action: "delete", card_ids: [theirs] });
    expect(res.status).toBe(404);
    expect(tables.cards).toHaveLength(2);
  });
});
