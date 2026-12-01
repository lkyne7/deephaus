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

import { PATCH } from "@/app/api/cards/[id]/suspend/route";

const review = (cardId: string, clozeOrd: number, extra: Partial<Row> = {}): Row => ({
  id: `r-${cardId}-${clozeOrd}`,
  card_id: cardId,
  user_id: "me",
  cloze_ord: clozeOrd,
  state: 2,
  reps: 5,
  stability: 30,
  suspended: false,
  ...extra,
});

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "me" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src" }],
    cards: [
      { id: "cloze", job_id: "job", type: "cloze", cloze_text: "{{c1::a}} {{c2::b}} {{c3::c}}", extra: null, tags: [] },
      { id: "basic", job_id: "job", type: "basic", front: "Q", back: "A", tags: [] },
    ],
    card_reviews: [review("cloze", 1), review("cloze", 2), review("cloze", 3), review("basic", 0)],
  };
}

describe("PATCH /api/cards/[id]/suspend", () => {
  let tables: Tables;
  beforeEach(() => {
    vi.clearAllMocks();
    tables = seed();
    requireUser.mockResolvedValue({ user: { id: "me" }, response: null });
  });

  const suspend = (id: string, suspended: boolean, supabase = fakeSupabase(tables)) => {
    createClient.mockResolvedValue(supabase);
    return PATCH(
      new Request("https://app.test/api/cards/x/suspend", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ suspended }),
      }),
      { params: Promise.resolve({ id }) },
    );
  };

  it("flags the rows a studied card has, leaving their schedule", async () => {
    const res = await suspend("cloze", true);
    expect(await res.json()).toEqual({ suspended: true });
    expect(tables.card_reviews.filter((row) => row.card_id === "cloze")).toMatchObject([
      { cloze_ord: 1, reps: 5, suspended: true },
      { cloze_ord: 2, reps: 5, suspended: true },
      { cloze_ord: 3, reps: 5, suspended: true },
    ]);
  });

  it("does not reset a review that lands while the card is being suspended", async () => {
    tables.card_reviews = [];
    const supabase = fakeSupabase(tables, {
      beforeRequest: (step) => {
        if (step === "upsert card_reviews") tables.card_reviews.push(review("basic", 0));
      },
    });
    const res = await suspend("basic", true, supabase);
    expect(await res.json()).toEqual({ suspended: true });
    expect(tables.card_reviews).toMatchObject([{ card_id: "basic", state: 2, reps: 5, stability: 30, suspended: true }]);
  });

  it("answers 404 for a card that is not the caller's", async () => {
    tables.projects[0]!.user_id = "someone-else";
    const res = await suspend("basic", true);
    expect(res.status).toBe(404);
  });
});
