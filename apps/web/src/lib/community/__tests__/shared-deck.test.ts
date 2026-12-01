import { describe, expect, it } from "vitest";
import { mergeCard } from "@/lib/community/card-fields";
import { publishProject } from "@/lib/community/publish";
import { findAuthorMedia, rewriteMedia, type SharedMediaCopier } from "@/lib/community/shared-media";
import {
  convertSubscriptionToCopy,
  subscribeToPublication,
  syncFollowersOfPublication,
  syncFollowSubscriptionIfNeeded,
} from "@/lib/community/subscribe";
import type { PublicationCardContent } from "@/lib/community/types";
import { fakeSupabase, projectCards, type Row, type Tables } from "./fake-supabase";

function card(id: string, front: string, back: string, sortOrder: number, extra: string | null = null): Row {
  return {
    id,
    job_id: "job",
    type: "basic",
    front,
    back,
    cloze_text: null,
    extra,
    occlusion_data: null,
    tags: [],
    sort_order: sortOrder,
  };
}

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "author", name: "Cardiology", deck_name: "Cardiology" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src", created_at: "2026-01-01T00:00:00Z" }],
    cards: [
      card("a", "Murmur louder with Valsalva?", "HOCM", 0),
      card("b", "First-line drug for stable angina?", "Beta blocker", 1, "Avoid in vasospastic angina"),
      card("c", "Earliest ECG sign of hyperkalemia?", "Peaked T waves", 2),
    ],
    deck_publications: [],
    publication_cards: [],
    deck_subscriptions: [],
    deck_subscription_cards: [],
    deck_changes: [],
    publication_card_revisions: [],
    card_reviews: [],
  };
}

const authorCard = (tables: Tables, id: string) => tables.cards.find((c) => c.id === id)!;

async function publishAndFollow(tables: Tables, learners: string[] = ["learner"]) {
  const supabase = fakeSupabase(tables) as never;
  const publication = await publishProject(supabase, "author", "deck");
  const copies: Record<string, string> = {};
  for (const learner of learners) {
    const { localProjectId } = await subscribeToPublication(supabase, learner, publication.id, "follow");
    copies[learner] = localProjectId;
  }
  const cardsOf = (learner = "learner") =>
    Object.fromEntries(projectCards(tables, copies[learner]).map((c) => [c.front as string, c]));
  return { supabase, publication, copies, cardsOf };
}

describe("publishing changes to a shared deck", () => {
  it("edits published cards in place and logs what each publish changed", async () => {
    const tables = seed();
    const supabase = fakeSupabase(tables) as never;
    const first = await publishProject(supabase, "author", "deck", { summary: "First version" });
    expect(first.changes).toEqual({ added: 3, edited: 0, removed: 0 });
    const idsBefore = Object.fromEntries(tables.publication_cards.map((c) => [c.source_card_id, c.id]));

    authorCard(tables, "a").back = "HOCM; the MVP click also moves earlier";
    tables.cards = tables.cards.filter((c) => c.id !== "c");
    tables.cards.push(card("d", "Beck's triad?", "Hypotension, JVD, muffled heart sounds", 3));
    const second = await publishProject(supabase, "author", "deck", { summary: "  Valsalva detail  " });

    expect(second.version).toBe(2);
    expect(second.changes).toEqual({ added: 1, edited: 1, removed: 1 });
    const bySource = Object.fromEntries(tables.publication_cards.map((c) => [c.source_card_id, c]));
    expect(bySource.a.id).toBe(idsBefore.a);
    expect(bySource.b.id).toBe(idsBefore.b);
    expect(bySource.a.revision).toBe(2);
    expect(bySource.b.revision).toBe(1);
    expect(bySource.c).toBeUndefined();
    expect(bySource.d.revision).toBe(1);

    expect(tables.deck_changes.map((c) => [c.version, c.summary, c.added, c.edited, c.removed])).toEqual([
      [1, "First version", 3, 0, 0],
      [2, "Valsalva detail", 1, 1, 1],
    ]);
    const latest = tables.deck_changes[1].id;
    const history = tables.publication_card_revisions
      .filter((r) => r.change_id === latest)
      .map((r) => [r.source_card_id, r.op, r.revision]);
    expect(history).toEqual(
      expect.arrayContaining([
        ["d", "add", 1],
        ["a", "edit", 2],
        ["c", "remove", 2],
      ]),
    );
    expect((tables.publication_card_revisions.find((r) => r.op === "remove")!.content as Row).back).toBe(
      "Peaked T waves",
    );
  });

  it("changes nothing when no card changed, but still saves new listing words", async () => {
    const tables = seed();
    const supabase = fakeSupabase(tables) as never;
    await publishProject(supabase, "author", "deck");

    const same = await publishProject(supabase, "author", "deck");
    expect(same.version).toBe(1);
    expect(same.changes).toEqual({ added: 0, edited: 0, removed: 0 });
    expect(tables.deck_changes).toHaveLength(1);

    const renamed = await publishProject(supabase, "author", "deck", { title: "Step 1 Cardiology" });
    expect(renamed).toMatchObject({ title: "Step 1 Cardiology", version: 1 });
  });
});

describe("a learner's copy of a shared deck", () => {
  it("keeps the learner's own edits and takes the deck's changes to every other field", async () => {
    const tables = seed();
    const { supabase, copies, cardsOf } = await publishAndFollow(tables);
    const mine = cardsOf()["First-line drug for stable angina?"];
    mine.extra = "My mnemonic: BB first, nitro fast";

    authorCard(tables, "b").back = "Beta blocker, such as metoprolol";
    authorCard(tables, "b").extra = "Avoid beta blockers in Prinzmetal angina";
    authorCard(tables, "a").back = "Hypertrophic obstructive cardiomyopathy";
    await publishProject(supabase, "author", "deck");
    expect(await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner")).toBe(true);

    const after = cardsOf();
    const angina = after["First-line drug for stable angina?"];
    expect(angina.id).toBe(mine.id);
    expect(angina.back).toBe("Beta blocker, such as metoprolol");
    expect(angina.extra).toBe("My mnemonic: BB first, nitro fast");
    expect(after["Murmur louder with Valsalva?"].back).toBe("Hypertrophic obstructive cardiomyopathy");

    const link = tables.deck_subscription_cards.find((l) => l.local_card_id === mine.id)!;
    expect(link.personal_fields).toEqual(["extra"]);
    expect((link.base as Row).extra).toBe("Avoid beta blockers in Prinzmetal angina");
  });

  it("stops treating a field as the learner's once the deck says the same thing", async () => {
    const tables = seed();
    const { supabase, copies, cardsOf } = await publishAndFollow(tables);
    const mine = cardsOf()["Murmur louder with Valsalva?"];
    mine.back = "HOCM (and the MVP click moves earlier)";

    // The author accepts the learner's wording.
    authorCard(tables, "a").back = "HOCM (and the MVP click moves earlier)";
    await publishProject(supabase, "author", "deck");
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");

    const link = tables.deck_subscription_cards.find((l) => l.local_card_id === mine.id)!;
    expect(link.personal_fields).toEqual([]);

    // So the deck's next fix reaches the learner again.
    authorCard(tables, "a").back = "HOCM. The MVP click also moves earlier.";
    await publishProject(supabase, "author", "deck");
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");
    expect(cardsOf()["Murmur louder with Valsalva?"].back).toBe("HOCM. The MVP click also moves earlier.");
  });

  it("leaves a card the learner deleted deleted, however often the deck changes it", async () => {
    const tables = seed();
    const { supabase, copies, cardsOf } = await publishAndFollow(tables);
    const deleted = cardsOf()["Earliest ECG sign of hyperkalemia?"];
    tables.cards = tables.cards.filter((c) => c !== deleted);
    // The database empties the link, as `on delete set null` does.
    tables.deck_subscription_cards.find((l) => l.local_card_id === deleted.id)!.local_card_id = null;

    authorCard(tables, "c").back = "Peaked T waves, then PR prolongation";
    await publishProject(supabase, "author", "deck");
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");

    expect(cardsOf()["Earliest ECG sign of hyperkalemia?"]).toBeUndefined();
    expect(projectCards(tables, copies.learner)).toHaveLength(2);

    // When the deck drops that card too, the empty link stays: the deck may bring the card back.
    const dropped = { ...authorCard(tables, "c") };
    tables.cards = tables.cards.filter((c) => c.id !== "c");
    await publishProject(supabase, "author", "deck");
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");
    expect(tables.deck_subscription_cards.find((l) => l.source_card_id === "c")).toMatchObject({ local_card_id: null });

    // Brought back under the same id (an undo does this), it stays deleted for this learner.
    tables.cards.push(dropped);
    await publishProject(supabase, "author", "deck");
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");
    expect(tables.publication_cards.some((c) => c.source_card_id === "c")).toBe(true);
    expect(cardsOf()["Earliest ECG sign of hyperkalemia?"]).toBeUndefined();
    expect(projectCards(tables, copies.learner)).toHaveLength(2);
  });

  it("keeps a card the deck dropped if the learner had made it their own", async () => {
    const tables = seed();
    const { supabase, copies, cardsOf } = await publishAndFollow(tables);
    const edited = cardsOf()["Murmur louder with Valsalva?"];
    edited.extra = "Squatting makes it softer";

    tables.cards = tables.cards.filter((c) => c.id !== "a" && c.id !== "c");
    await publishProject(supabase, "author", "deck");
    const before = tables.deck_subscription_cards.length;
    await syncFollowSubscriptionIfNeeded(supabase, copies.learner, "learner");

    const after = cardsOf();
    expect(after["Murmur louder with Valsalva?"].id).toBe(edited.id);
    expect(after["Earliest ECG sign of hyperkalemia?"]).toBeUndefined();
    // Kept as the learner's own card: no longer linked to the deck.
    expect(tables.deck_subscription_cards.some((l) => l.local_card_id === edited.id)).toBe(false);
    expect(tables.deck_subscription_cards.length).toBe(before - 2);
  });
});

describe("updating followers after a publish", () => {
  it("updates every followed copy that is behind, and only those", async () => {
    const tables = seed();
    const { supabase, publication, copies, cardsOf } = await publishAndFollow(tables, ["ana", "sam", "jo"]);
    await convertSubscriptionToCopy(supabase, "jo", publication.id);

    authorCard(tables, "b").back = "Beta blocker, such as metoprolol";
    await publishProject(supabase, "author", "deck");
    const result = await syncFollowersOfPublication(supabase, publication.id);

    expect(result).toEqual({ synced: 2, failed: 0 });
    expect(cardsOf("ana")["First-line drug for stable angina?"].back).toBe("Beta blocker, such as metoprolol");
    expect(cardsOf("sam")["First-line drug for stable angina?"].back).toBe("Beta blocker, such as metoprolol");
    expect(cardsOf("jo")["First-line drug for stable angina?"].back).toBe("Beta blocker");
    const versions = tables.deck_subscriptions.map((s) => [s.subscriber_id, s.publication_version]);
    expect(versions).toEqual([
      ["ana", 2],
      ["sam", 2],
      ["jo", 1],
    ]);

    // Nothing left to do, and a learner opening the deck has nothing to catch up on.
    expect(await syncFollowersOfPublication(supabase, publication.id)).toEqual({ synced: 0, failed: 0 });
    expect(await syncFollowSubscriptionIfNeeded(supabase, copies.ana, "ana")).toBe(false);
  });
});

describe("merging one card", () => {
  const base: PublicationCardContent = {
    type: "basic",
    front: "Q",
    back: "A",
    cloze_text: null,
    extra: null,
    occlusion_data: null,
    tags: ["one"],
    sort_order: 0,
  };

  it("treats empty text and missing text as the same", () => {
    const local = { ...base, extra: "" };
    expect(mergeCard(local, base, { ...base, back: "A2" })).toMatchObject({ personal: [], changed: true });
  });

  it("lets the deck win everywhere when there is no saved base", () => {
    const local = { ...base, back: "Mine" };
    const result = mergeCard(local, null, { ...base, back: "Deck" });
    expect(result.fields.back).toBe("Deck");
    expect(result.personal).toEqual([]);
  });

  it("keeps the learner's own order without calling it a personal edit", () => {
    const local = { ...base, sort_order: 9 };
    const result = mergeCard(local, base, { ...base, sort_order: 3 });
    expect(result.fields.sort_order).toBe(9);
    expect(result.personal).toEqual([]);
  });
});

describe("a published deck's own images", () => {
  const prefix = "https://example.supabase.co/storage/v1/object/public/card-media/";
  const imageCard = (front: string, occlusion: unknown = null): PublicationCardContent => ({
    type: "basic",
    front,
    back: "A",
    cloze_text: null,
    extra: null,
    occlusion_data: occlusion,
    tags: [],
    sort_order: 0,
  });

  it("finds the author's images and points cards at the deck's copies", () => {
    const cards = [
      imageCard(`<img src="${prefix}author/source-media/s1/fig.png">`),
      imageCard("plain", { image: `${prefix}author/card-1/heart.jpg`, regions: [] }),
      imageCard(`<img src="${prefix}someone-else/x.png">`),
    ];
    expect(findAuthorMedia(cards, prefix, "author").sort()).toEqual([
      "author/card-1/heart.jpg",
      "author/source-media/s1/fig.png",
    ]);

    const shared = rewriteMedia(cards, prefix, "author", "pub-1", new Set(["author/source-media/s1/fig.png", "author/card-1/heart.jpg"]));
    expect(shared[0].front).toBe(`<img src="${prefix}community/pub-1/source-media/s1/fig.png">`);
    expect(shared[1].occlusion_data).toEqual({ image: `${prefix}community/pub-1/card-1/heart.jpg`, regions: [] });
    expect(shared[2].front).toContain("someone-else/x.png");
    // The author's own cards are not changed.
    expect(cards[0].front).toContain("author/source-media");
  });

  it("publishes the deck's copies, not the author's paths", async () => {
    const tables = seed();
    authorCard(tables, "a").front = `<img src="${prefix}author/source-media/src/valsalva.png"> Louder with Valsalva?`;
    const copied: string[] = [];
    const media: SharedMediaCopier = {
      async share(publisherId, publicationId, cards) {
        const paths = findAuthorMedia(cards, prefix, publisherId);
        copied.push(...paths);
        return rewriteMedia(cards, prefix, publisherId, publicationId, new Set(paths));
      },
    };
    const supabase = fakeSupabase(tables) as never;
    const publication = await publishProject(supabase, "author", "deck", { media });

    expect(copied).toEqual(["author/source-media/src/valsalva.png"]);
    const published = tables.publication_cards.find((c) => c.source_card_id === "a")!;
    expect(published.front).toContain(`community/${publication.id}/source-media/src/valsalva.png`);
    expect(authorCard(tables, "a").front).toContain("author/source-media/src/valsalva.png");

    // Publishing again with nothing changed doesn't count the rewritten image as an edit.
    const again = await publishProject(supabase, "author", "deck", { media });
    expect(again.changes).toEqual({ added: 0, edited: 0, removed: 0 });
  });
});
