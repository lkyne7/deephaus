import { describe, expect, it } from "vitest";
import { applyDeckEdits } from "@/lib/community/apply-edits";
import { DECK_BUSY_MESSAGE, publishProject } from "@/lib/community/publish";
import { deckAccess } from "@/lib/community/roles";
import { subscribeToPublication, syncFollowersOfPublication } from "@/lib/community/subscribe";
import { acceptSuggestion, createSuggestion } from "@/lib/community/suggestions";
import { fakeSupabase, projectCards, type FakeOptions, type Row, type Tables } from "./fake-supabase";

function card(id: string, front: string, back: string, sortOrder: number): Row {
  return { id, job_id: "job", type: "basic", front, back, cloze_text: null, extra: null, occlusion_data: null, tags: [], sort_order: sortOrder };
}

const MURMUR = "Holosystolic murmur at the apex, to the axilla?";
const SVT = "Drug of choice for stable SVT?";

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "owner", name: "Cardiology", deck_name: "Cardiology" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src", created_at: "2026-01-01T00:00:00Z" }],
    cards: [card("a", MURMUR, "Tricuspid regurgitation", 0), card("b", SVT, "Adenosine", 1)],
    deck_publications: [],
    publication_cards: [],
    deck_subscriptions: [],
    deck_subscription_cards: [],
    deck_changes: [],
    publication_card_revisions: [],
    deck_members: [],
    deck_suggestions: [],
    deck_suggestion_items: [],
    deck_flags: [],
    notifications: [],
    user_profiles: [],
    card_reviews: [],
  };
}

/**
 * A published deck that Ana and Sam follow and Mei maintains, with Ana's
 * suggestion for card a waiting and an unpublished owner edit to card b.
 */
async function deckWithTwoChangesWaiting(options: FakeOptions = {}) {
  const tables = seed();
  const db = fakeSupabase(tables, options) as never;
  const publication = await publishProject(db, "owner", "deck");
  tables.deck_members.push(
    { publication_id: publication.id, user_id: "owner", role: "owner", status: "active" },
    { publication_id: publication.id, user_id: "mei", role: "maintainer", status: "active" },
  );
  const ana = (await subscribeToPublication(db, "ana", publication.id, "follow")).localProjectId;
  const sam = (await subscribeToPublication(db, "sam", publication.id, "follow")).localProjectId;
  const copyOf = (projectId: string) =>
    Object.fromEntries(projectCards(tables, projectId).map((c) => [c.front as string, c]));

  copyOf(ana)[MURMUR].back = "Mitral regurgitation";
  const suggestion = await createSuggestion(db, {
    publicationId: publication.id,
    userId: "ana",
    access: await deckAccess(db, publication.id, "ana"),
    items: [{ op: "edit", source_card_id: "a", kind: "content_error", reason: "Apex to axilla is mitral" }],
  });
  tables.cards.find((c) => c.id === "b")!.back = "Adenosine, 6 mg rapid IV push";

  /** A second client over the same tables that runs `hook` before each of its requests. */
  const clientWithHook = (hook: (request: string) => void | Promise<void>) =>
    fakeSupabase(tables, { ...options, beforeRequest: hook }) as never;
  const published = (sourceId: string) => tables.publication_cards.find((c) => c.source_card_id === sourceId)!;

  return { tables, db, publication, ana, sam, copyOf, suggestionId: suggestion.suggestionId, clientWithHook, published };
}

describe("two changes to one shared deck at once", () => {
  it("lets a suggestion accepted mid-publish wait for the publish, then land as its own version", async () => {
    const { tables, db, publication, ana, sam, copyOf, suggestionId, clientWithHook, published } =
      await deckWithTwoChangesWaiting();

    // The owner publishes; as the publish writes its first card, Mei accepts Ana's suggestion.
    let accepting: Promise<unknown> | null = null;
    const ownerDb = clientWithHook((request) => {
      if (request === "update publication_cards" && !accepting) {
        accepting = acceptSuggestion(db, { suggestionId, actorId: "mei" });
      }
    });
    const publish = await publishProject(ownerDb, "owner", "deck", {}, { pollMs: 5 });
    expect(accepting).not.toBeNull();
    expect(publish.changes).toEqual({ added: 0, edited: 1, removed: 0 });
    expect(publish.version).toBe(2);
    // The suggestion is still waiting for the deck while the publish runs.
    expect(tables.deck_changes.map((c) => c.version)).toEqual([1, 2]);

    // Sam's copy catches up with the publish before the accepted suggestion lands.
    await syncFollowersOfPublication(db, publication.id);
    expect(copyOf(sam)[SVT].back).toBe("Adenosine, 6 mg rapid IV push");
    expect(copyOf(sam)[MURMUR].back).toBe("Tricuspid regurgitation");

    await accepting;
    const deck = tables.deck_publications.find((p) => p.id === publication.id)!;
    expect(deck.version).toBe(3);
    expect(deck.write_lock).toBeNull();

    // Each change has its own history row and version.
    expect(tables.deck_changes.map((c) => [c.version, c.suggestion_id ?? null])).toEqual([
      [1, null],
      [2, null],
      [3, suggestionId],
    ]);
    expect(published("a")).toMatchObject({ back: "Mitral regurgitation", revision: 2 });
    expect(published("b")).toMatchObject({ back: "Adenosine, 6 mg rapid IV push", revision: 2 });

    // Followers who synced after the first change still get the second.
    await syncFollowersOfPublication(db, publication.id);
    for (const follower of [sam, ana]) {
      expect(copyOf(follower)[MURMUR].back).toBe("Mitral regurgitation");
      expect(copyOf(follower)[SVT].back).toBe("Adenosine, 6 mg rapid IV push");
    }
    expect(tables.deck_subscriptions.map((s) => s.publication_version)).toEqual([3, 3]);

    // The owner's deck has both, so their next publish has nothing to undo.
    const again = await publishProject(db, "owner", "deck");
    expect(again.changes).toEqual({ added: 0, edited: 0, removed: 0 });
  });

  it("makes a publish wait for an accepted suggestion that is part-way through", async () => {
    const { tables, db, publication, suggestionId, clientWithHook, published } = await deckWithTwoChangesWaiting();

    let publishing: Promise<unknown> | null = null;
    const meiDb = clientWithHook((request) => {
      if (request === "update publication_cards" && !publishing) {
        publishing = publishProject(db, "owner", "deck", {}, { pollMs: 5 });
      }
    });
    await acceptSuggestion(meiDb, { suggestionId, actorId: "mei" });
    await publishing;

    expect(tables.deck_changes.map((c) => [c.version, c.suggestion_id ?? null])).toEqual([
      [1, null],
      [2, suggestionId],
      [3, null],
    ]);
    // The publish read the owner's deck after the suggestion reached it, so it didn't undo it.
    expect(published("a")).toMatchObject({ back: "Mitral regurgitation", revision: 2 });
    expect(published("b")).toMatchObject({ back: "Adenosine, 6 mg rapid IV push", revision: 2 });
    expect(tables.deck_publications.find((p) => p.id === publication.id)).toMatchObject({ version: 3, write_lock: null });
  });

  it("without the lock migration, still gives the second change its own version", async () => {
    const options: FakeOptions = { missingFunctions: ["claim_deck_write", "release_deck_write"] };
    const { tables, db, publication, sam, ana, copyOf, suggestionId, clientWithHook } =
      await deckWithTwoChangesWaiting(options);

    // The suggestion is accepted, and followers sync, after the publish wrote its
    // cards but before it bumped the version.
    let accepted = false;
    const ownerDb = clientWithHook(async (request) => {
      if (request === "update deck_publications" && !accepted) {
        accepted = true;
        await acceptSuggestion(db, { suggestionId, actorId: "mei" });
        await syncFollowersOfPublication(db, publication.id);
      }
    });
    const publish = await publishProject(ownerDb, "owner", "deck");
    expect(accepted).toBe(true);
    expect(publish.version).toBe(3);

    expect(tables.deck_changes.map((c) => [c.version, c.suggestion_id ?? null])).toEqual([
      [1, null],
      [2, suggestionId],
      [3, null],
    ]);

    await syncFollowersOfPublication(db, publication.id);
    for (const follower of [sam, ana]) {
      expect(copyOf(follower)[MURMUR].back).toBe("Mitral regurgitation");
      expect(copyOf(follower)[SVT].back).toBe("Adenosine, 6 mg rapid IV push");
    }
    expect(tables.deck_subscriptions.map((s) => s.publication_version)).toEqual([3, 3]);
  });

  it("gives up cleanly when another change holds the deck too long, and takes over a lapsed claim", async () => {
    const { tables, db, publication } = await deckWithTwoChangesWaiting();
    const deck = tables.deck_publications.find((p) => p.id === publication.id)!;
    const edit = {
      publicationId: publication.id,
      actorId: "mei",
      edits: [{ op: "edit" as const, source_card_id: "b", proposed: { type: "basic" as const, front: SVT, back: "Adenosine 6 mg", cloze_text: null, extra: null, occlusion_data: null, tags: [], sort_order: 1 } }],
    };

    Object.assign(deck, { write_lock: "someone-else", write_locked_at: Date.now() });
    await expect(applyDeckEdits(db, edit, { waitMs: 30, pollMs: 5 })).rejects.toThrow(DECK_BUSY_MESSAGE);
    expect(deck.version).toBe(1);
    expect(tables.deck_changes).toHaveLength(1);
    expect(deck.write_lock).toBe("someone-else");

    // A writer that died more than six minutes ago no longer holds the deck.
    deck.write_locked_at = Date.now() - 7 * 60 * 1000;
    const result = await applyDeckEdits(db, edit, { waitMs: 30, pollMs: 5 });
    expect(result.publication.version).toBe(2);
    expect(deck.write_lock).toBeNull();
  });
});
