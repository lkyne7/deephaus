import { describe, expect, it } from "vitest";
import { CardBatchError, moveCards, normalizeTag, suspendCards, tagCards } from "@/lib/cards/batch";
import { fakeSupabase, projectCards, type Row, type Tables } from "@/lib/community/__tests__/fake-supabase";

function card(id: string, jobId: string, sortOrder: number, extra: Partial<Row> = {}): Row {
  return {
    id,
    job_id: jobId,
    type: "basic",
    front: `Question ${id}`,
    back: `Answer ${id}`,
    cloze_text: null,
    extra: null,
    occlusion_data: null,
    tags: [],
    sort_order: sortOrder,
    source_chunk_id: "chunk-1",
    source_ref: "p. 3",
    source_quote: "a quote",
    ...extra,
  };
}

/** Two decks with cards, and a third with nothing in it yet. */
function seed(): Tables {
  return {
    projects: [
      { id: "bio", user_id: "me" },
      { id: "chem", user_id: "me" },
      { id: "empty", user_id: "me" },
      { id: "theirs", user_id: "someone-else" },
    ],
    sources: [
      { id: "bio-src", project_id: "bio" },
      { id: "chem-src", project_id: "chem" },
    ],
    generation_jobs: [
      { id: "bio-job", source_id: "bio-src", created_at: "2026-01-01T00:00:00Z" },
      { id: "chem-job-old", source_id: "chem-src", created_at: "2026-01-01T00:00:00Z" },
      { id: "chem-job", source_id: "chem-src", created_at: "2026-02-01T00:00:00Z" },
    ],
    cards: [
      card("b1", "bio-job", 0),
      card("b2", "bio-job", 1),
      card("b3", "bio-job", 2),
      card("c1", "chem-job-old", 0),
      card("c2", "chem-job", 7),
    ],
    card_reviews: [{ id: "r1", card_id: "b2", user_id: "me", reps: 4 }],
    deck_subscriptions: [],
  };
}

const ids = (rows: Row[]) => rows.map((row) => row.id).sort();
const byId = (tables: Tables, id: string) => tables.cards.find((row) => row.id === id)!;

describe("moveCards", () => {
  it("moves cards to the end of the other deck, with their reviews", async () => {
    const tables = seed();
    const result = await moveCards(fakeSupabase(tables) as never, "me", ["b3", "b2"], "chem");

    expect(result).toEqual({ moved: 2, already_there: 0, kept_for_images: 0 });
    expect(ids(projectCards(tables, "bio"))).toEqual(["b1"]);
    expect(ids(projectCards(tables, "chem"))).toEqual(["b2", "b3", "c1", "c2"]);
    // The deck's newest job takes them, after its last card and in their old order.
    expect(byId(tables, "b2")).toMatchObject({ job_id: "chem-job", sort_order: 8 });
    expect(byId(tables, "b3")).toMatchObject({ job_id: "chem-job", sort_order: 9 });
    // The old source stays behind, so the link to a passage of it is cleared.
    expect(byId(tables, "b2")).toMatchObject({ source_chunk_id: null, source_ref: null, source_quote: null });
    expect(tables.card_reviews).toEqual([{ id: "r1", card_id: "b2", user_id: "me", reps: 4 }]);
  });

  it("gives a deck with no cards a job to hold them", async () => {
    const tables = seed();
    const result = await moveCards(fakeSupabase(tables) as never, "me", ["b1"], "empty");

    expect(result.moved).toBe(1);
    expect(ids(projectCards(tables, "empty"))).toEqual(["b1"]);
    expect(byId(tables, "b1").sort_order).toBe(0);
    expect(tables.sources.filter((source) => source.project_id === "empty")).toHaveLength(1);
  });

  it("leaves cards that are already in the deck", async () => {
    const tables = seed();
    const result = await moveCards(fakeSupabase(tables) as never, "me", ["c1", "b1"], "chem");

    expect(result).toEqual({ moved: 1, already_there: 1, kept_for_images: 0 });
    expect(byId(tables, "c1")).toMatchObject({ job_id: "chem-job-old", sort_order: 0, source_ref: "p. 3" });
  });

  it("keeps a card whose image lives in its source's folder", async () => {
    const tables = seed();
    byId(tables, "b1").back = '<img src="https://x.supabase.co/storage/v1/object/public/card-media/me/source-media/bio-src/fig.png">';
    byId(tables, "b2").occlusion_data = { imageUrl: "https://x.supabase.co/card-media/me/source-media/bio-src/heart.png" };
    const result = await moveCards(fakeSupabase(tables) as never, "me", ["b1", "b2", "b3"], "chem");

    expect(result).toEqual({ moved: 1, already_there: 0, kept_for_images: 2 });
    expect(ids(projectCards(tables, "bio"))).toEqual(["b1", "b2"]);
  });

  it("refuses a deck that follows a Community deck, on either side", async () => {
    const tables = seed();
    tables.deck_subscriptions.push({ id: "s1", local_project_id: "chem", sync_mode: "follow" });
    const supabase = fakeSupabase(tables) as never;

    await expect(moveCards(supabase, "me", ["b1"], "chem")).rejects.toThrow(/can't be moved into it/);
    await expect(moveCards(supabase, "me", ["c1"], "bio")).rejects.toThrow(/can't be moved out of/);
    expect(ids(projectCards(tables, "bio"))).toEqual(["b1", "b2", "b3"]);

    // A personal copy no longer changes with its author, so it is an ordinary deck.
    tables.deck_subscriptions[0].sync_mode = "fork";
    expect((await moveCards(supabase, "me", ["b1"], "chem")).moved).toBe(1);
  });

  it("refuses a deck that isn't the user's", async () => {
    const tables = seed();
    const attempt = moveCards(fakeSupabase(tables) as never, "me", ["b1"], "theirs");
    await expect(attempt).rejects.toBeInstanceOf(CardBatchError);
    await expect(attempt).rejects.toMatchObject({ status: 404 });
    expect(ids(projectCards(tables, "bio"))).toEqual(["b1", "b2", "b3"]);
  });
});

describe("tagCards", () => {
  it("adds a tag to the cards that lack it and leaves the rest alone", async () => {
    const tables = seed();
    byId(tables, "b1").tags = ["cells"];
    byId(tables, "b2").tags = ["exam", "cells"];
    const result = await tagCards(fakeSupabase(tables) as never, ["b1", "b2", "b3"], "  exam ", "tag");

    expect(result).toEqual({ updated: 2, tag: "exam" });
    expect(byId(tables, "b1").tags).toEqual(["cells", "exam"]);
    expect(byId(tables, "b2").tags).toEqual(["exam", "cells"]);
    expect(byId(tables, "b3").tags).toEqual(["exam"]);
    expect(byId(tables, "c1").tags).toEqual([]);
  });

  it("takes a tag off the cards that have it", async () => {
    const tables = seed();
    byId(tables, "b1").tags = ["cells", "exam"];
    byId(tables, "b2").tags = ["exam"];
    const result = await tagCards(fakeSupabase(tables) as never, ["b1", "b2", "b3"], "exam", "untag");

    expect(result).toEqual({ updated: 2, tag: "exam" });
    expect(byId(tables, "b1").tags).toEqual(["cells"]);
    expect(byId(tables, "b2").tags).toEqual([]);
  });

  it("doesn't mark tagged cards as edited, which adaptive generation learns from", async () => {
    const tables = seed();
    byId(tables, "b1").user_edited = false;
    byId(tables, "b2").user_edited = true;
    await tagCards(fakeSupabase(tables) as never, ["b1", "b2"], "exam", "tag");

    expect(byId(tables, "b1").tags).toEqual(["exam"]);
    expect(byId(tables, "b1").user_edited).toBe(false);
    expect(byId(tables, "b2").user_edited).toBe(true);
  });

  it("stores a tag without commas or stray spaces, and refuses an empty one", async () => {
    expect(normalizeTag(" cell,  biology ")).toBe("cell biology");
    expect(normalizeTag(" , ")).toBeNull();
    expect(normalizeTag("x".repeat(81))).toBeNull();
    await expect(tagCards(fakeSupabase(seed()) as never, ["b1"], " , ", "tag")).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe("suspendCards", () => {
  /** A review row with a schedule worth keeping. */
  const studied = (cardId: string, clozeOrd: number): Row => ({
    id: `r-${cardId}-${clozeOrd}`,
    card_id: cardId,
    user_id: "me",
    cloze_ord: clozeOrd,
    state: 2,
    reps: 6,
    stability: 40,
    due: "2027-03-01T00:00:00.000Z",
    suspended: false,
  });
  const reviewsOf = (tables: Tables, cardId: string) =>
    tables.card_reviews.filter((row) => row.card_id === cardId && row.user_id === "me");

  it("flags a studied card's rows and gives an unstudied card a row to hold the flag", async () => {
    const tables = seed();
    tables.card_reviews = [studied("b1", 0), studied("b2", 1), studied("b2", 2)];
    await suspendCards(fakeSupabase(tables) as never, "me", ["b1", "b2", "b3"], true);

    expect(reviewsOf(tables, "b1")).toEqual([{ ...studied("b1", 0), suspended: true, updated_at: expect.any(String) }]);
    expect(reviewsOf(tables, "b2").map((row) => [row.cloze_ord, row.reps, row.suspended])).toEqual([
      [1, 6, true],
      [2, 6, true],
    ]);
    expect(reviewsOf(tables, "b3")).toMatchObject([{ cloze_ord: 0, state: 0, reps: 0, suspended: true }]);

    await suspendCards(fakeSupabase(tables) as never, "me", ["b1", "b2", "b3"], false);
    expect(tables.card_reviews.map((row) => row.suspended)).toEqual([false, false, false, false]);
    expect(tables.card_reviews).toHaveLength(4);
  });

  it("keeps every schedule when the selection has more review rows than one response returns", async () => {
    const tables = seed();
    // Two image cards with many parts each, then the basic cards: 1,203 rows,
    // against a response cap of 1,000.
    tables.card_reviews = [
      ...Array.from({ length: 600 }, (_, i) => studied("b1", i + 1)),
      ...Array.from({ length: 600 }, (_, i) => studied("b2", i + 1)),
      studied("b3", 0),
      studied("c1", 0),
      studied("c2", 0),
    ];
    const supabase = fakeSupabase(tables, { maxRows: 1000 });
    await suspendCards(supabase as never, "me", ["b1", "b2", "b3", "c1", "c2"], true);

    expect(tables.card_reviews).toHaveLength(1203);
    expect(tables.card_reviews.every((row) => row.suspended === true)).toBe(true);
    for (const id of ["b3", "c1", "c2"]) {
      expect(reviewsOf(tables, id)).toMatchObject([{ cloze_ord: 0, state: 2, reps: 6, stability: 40, due: studied(id, 0).due }]);
    }
    // No placeholder row was added to a card that already had rows.
    expect(reviewsOf(tables, "b1").some((row) => row.cloze_ord === 0)).toBe(false);
  });

  it("never rewrites a row that appears between the read and the write", async () => {
    const tables = seed();
    tables.card_reviews = [];
    const supabase = fakeSupabase(tables, {
      // A review of b1 lands from another device just before the placeholder is written.
      beforeRequest: (request) => {
        if (request === "upsert card_reviews") tables.card_reviews.push(studied("b1", 0));
      },
    });
    await suspendCards(supabase as never, "me", ["b1"], true);

    expect(reviewsOf(tables, "b1")).toMatchObject([{ state: 2, reps: 6, stability: 40, suspended: true }]);
  });

  it("leaves other people's rows for the same card alone", async () => {
    const tables = seed();
    tables.card_reviews = [{ ...studied("b1", 0), id: "theirs", user_id: "someone-else" }];
    await suspendCards(fakeSupabase(tables) as never, "me", ["b1"], true);

    expect(tables.card_reviews.find((row) => row.id === "theirs")).toMatchObject({ suspended: false, reps: 6 });
    expect(reviewsOf(tables, "b1")).toMatchObject([{ cloze_ord: 0, state: 0, suspended: true }]);
  });
});
