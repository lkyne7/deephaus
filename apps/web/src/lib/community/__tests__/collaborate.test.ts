import { describe, expect, it } from "vitest";
import { EMPTY_DECK_MESSAGE } from "@/lib/community/apply-edits";
import { listChanges, loadChangeCards, revertChange } from "@/lib/community/history";
import { answerInvitation, inviteMaintainer, removeMember } from "@/lib/community/members";
import { publishProject } from "@/lib/community/publish";
import { deckAccess } from "@/lib/community/roles";
import { findAuthorMedia, rewriteMedia, type SharedMediaCopier } from "@/lib/community/shared-media";
import { subscribeToPublication, syncFollowersOfPublication } from "@/lib/community/subscribe";
import {
  acceptSuggestion,
  createSuggestion,
  listSuggestions,
  loadPendingEdits,
  NOTHING_TO_ACCEPT_MESSAGE,
  resolveSuggestion,
  resubmitSuggestion,
  withdrawSuggestion,
} from "@/lib/community/suggestions";
import { fakeSupabase, projectCards, type Row, type Tables } from "./fake-supabase";

function card(id: string, front: string, back: string, sortOrder: number, extra: string | null = null): Row {
  return { id, job_id: "job", type: "basic", front, back, cloze_text: null, extra, occlusion_data: null, tags: [], sort_order: sortOrder };
}

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "owner", name: "Cardiology", deck_name: "Cardiology" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src", created_at: "2026-01-01T00:00:00Z" }],
    cards: [
      card("a", "Holosystolic murmur at the apex, to the axilla?", "Tricuspid regurgitation", 0, "Louder with expiration"),
      card("b", "Drug of choice for stable SVT?", "Adenosine", 1),
      card("c", "Peaked T waves suggest?", "Hyperkalemia", 2),
    ],
    deck_publications: [],
    publication_cards: [],
    deck_subscriptions: [],
    deck_subscription_cards: [],
    deck_changes: [],
    publication_card_revisions: [],
    deck_members: [],
    deck_suggestions: [],
    deck_suggestion_items: [],
    notifications: [],
    user_profiles: [
      { user_id: "maya", username: "maya_r" },
      { user_id: "ana", username: "ana" },
    ],
    card_reviews: [],
  };
}

/** The owner publishes; Ana and Sam add the deck; Mei maintains it. */
async function sharedDeck() {
  const tables = seed();
  const db = fakeSupabase(tables) as never;
  const publication = await publishProject(db, "owner", "deck");
  tables.deck_members.push(
    { publication_id: publication.id, user_id: "owner", role: "owner", status: "active" },
    { publication_id: publication.id, user_id: "mei", role: "maintainer", status: "active" },
  );
  const ana = await subscribeToPublication(db, "ana", publication.id, "follow");
  const sam = await subscribeToPublication(db, "sam", publication.id, "follow");
  const copyOf = (projectId: string) =>
    Object.fromEntries(projectCards(tables, projectId).map((c) => [c.front as string, c]));
  const access = (user: string) => deckAccess(db, publication.id, user);
  const ownerCard = (id: string) => tables.cards.find((c) => c.id === id)!;
  const published = (sourceId: string) => tables.publication_cards.find((c) => c.source_card_id === sourceId)!;
  return { tables, db, publication, ana: ana.localProjectId, sam: sam.localProjectId, copyOf, access, ownerCard, published };
}

const MURMUR = "Holosystolic murmur at the apex, to the axilla?";

describe("suggesting changes to a shared deck", () => {
  it("turns a learner's edit into a suggestion that, once accepted, reaches every copy", async () => {
    const { tables, db, publication, ana, sam, copyOf, access, ownerCard, published } = await sharedDeck();
    copyOf(ana)[MURMUR].back = "Mitral regurgitation";

    const anaAccess = await access("ana");
    expect(anaAccess.role).toBe("learner");
    const pending = await loadPendingEdits(db, publication.id, "ana", anaAccess.subscription!);
    expect(pending.map((p) => [p.source_card_id, p.fields])).toEqual([["a", ["back"]]]);

    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: anaAccess,
      items: [{ op: "edit", source_card_id: "a", kind: "content_error", reason: "Apex to axilla is mitral" }],
    });
    expect(created.status).toBe("open");
    expect(tables.notifications.map((n) => [n.user_id, n.kind])).toEqual([
      ["owner", "suggestion_received"],
      ["mei", "suggestion_received"],
    ]);
    // Already suggested, so it no longer counts as pending.
    expect(await loadPendingEdits(db, publication.id, "ana", anaAccess.subscription!)).toEqual([]);

    // The owner has an unpublished edit of their own on the same card.
    ownerCard("a").extra = "Tricuspid is louder on inspiration";

    const accepted = await acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei" });
    expect(published("a")).toMatchObject({ back: "Mitral regurgitation", extra: "Louder with expiration", revision: 2 });
    expect(ownerCard("a")).toMatchObject({ back: "Mitral regurgitation", extra: "Tricuspid is louder on inspiration" });
    const change = tables.deck_changes.find((c) => c.id === accepted.changeId)!;
    expect(change).toMatchObject({ author_id: "ana", suggestion_id: created.suggestionId, edited: 1, version: 2 });
    expect(tables.deck_suggestions[0]).toMatchObject({ status: "accepted", resolved_by: "mei" });
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "ana", kind: "suggestion_accepted" });

    await syncFollowersOfPublication(db, publication.id);
    expect(copyOf(sam)[MURMUR].back).toBe("Mitral regurgitation");
    const anaLink = tables.deck_subscription_cards.find((l) => l.local_card_id === copyOf(ana)[MURMUR].id)!;
    expect(anaLink.personal_fields).toEqual([]);

    // The owner's next publish sends only their own edit; it doesn't undo Ana's.
    const next = await publishProject(db, "owner", "deck");
    expect(next.changes).toEqual({ added: 0, edited: 1, removed: 0 });
    expect(published("a")).toMatchObject({ back: "Mitral regurgitation", extra: "Tricuspid is louder on inspiration" });
  });

  it("lets a maintainer publish their own edits straight away", async () => {
    const { tables, db, publication, copyOf, published } = await sharedDeck();
    const mei = await subscribeToPublication(db, "mei", publication.id, "follow");
    copyOf(mei.localProjectId)["Drug of choice for stable SVT?"].back = "Adenosine, as a rapid IV push";
    const access = await deckAccess(db, publication.id, "mei");
    expect(access.role).toBe("maintainer");

    const result = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "mei",
      access,
      items: [{ op: "edit", source_card_id: "b", kind: "adds_detail" }],
      note: "Adenosine detail",
      publish: true,
    });
    expect(result.status).toBe("accepted");
    expect(published("b").back).toBe("Adenosine, as a rapid IV push");
    expect(tables.deck_changes.at(-1)).toMatchObject({ summary: "Adenosine detail", author_id: "mei" });
  });

  it("refuses to publish for a learner, and to suggest for someone who didn't add the deck", async () => {
    const { db, publication, ana, copyOf, access } = await sharedDeck();
    copyOf(ana)[MURMUR].back = "Mitral regurgitation";
    await expect(
      createSuggestion(db, {
        publicationId: publication.id,
        userId: "ana",
        access: await access("ana"),
        items: [{ op: "edit", source_card_id: "a" }],
        publish: true,
      }),
    ).rejects.toThrow("Only maintainers can publish changes");
    await expect(
      createSuggestion(db, {
        publicationId: publication.id,
        userId: "stranger",
        access: await access("stranger"),
        items: [{ op: "edit", source_card_id: "a" }],
      }),
    ).rejects.toThrow("Add this deck to suggest changes to it");
  });

  it("adds a learner's new card to the deck without giving them a second copy", async () => {
    const { tables, db, publication, ana, sam, copyOf, access } = await sharedDeck();
    const anaJob = projectCards(tables, ana)[0].job_id;
    tables.cards.push({ ...card("ana-own", "Pulsus paradoxus?", "SBP drop over 10 mmHg on inspiration", 9), job_id: anaJob });

    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await access("ana"),
      items: [{ op: "add", local_card_id: "ana-own", kind: "adds_detail" }],
    });
    await acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "owner" });
    await syncFollowersOfPublication(db, publication.id);

    const newSource = tables.deck_suggestion_items[0].source_card_id as string;
    expect(newSource).toBeTruthy();
    // It is in the owner's deck under the same id, so the owner's next publish keeps it.
    expect(projectCards(tables, "deck").some((c) => c.id === newSource)).toBe(true);
    expect(Object.keys(copyOf(ana)).filter((front) => front === "Pulsus paradoxus?")).toHaveLength(1);
    expect(copyOf(sam)["Pulsus paradoxus?"].back).toBe("SBP drop over 10 mmHg on inspiration");
    expect((await publishProject(db, "owner", "deck")).changes).toEqual({ added: 0, edited: 0, removed: 0 });
  });

  it("removes a duplicate from the deck and every copy", async () => {
    const { db, publication, ana, sam, copyOf, access, tables } = await sharedDeck();
    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await access("ana"),
      items: [{ op: "remove", source_card_id: "c", kind: "duplicate" }],
    });
    await acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "owner" });
    await syncFollowersOfPublication(db, publication.id);
    expect(copyOf(ana)["Peaked T waves suggest?"]).toBeUndefined();
    expect(copyOf(sam)["Peaked T waves suggest?"]).toBeUndefined();
    expect(projectCards(tables, "deck").map((c) => c.id)).toEqual(["a", "b"]);
  });

  it("sends a suggestion back, takes the author's new wording, and lets them withdraw", async () => {
    const { tables, db, publication, ana, copyOf, access } = await sharedDeck();
    const mine = copyOf(ana)[MURMUR];
    mine.back = "MR";
    const anaAccess = await access("ana");
    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: anaAccess,
      items: [{ op: "edit", source_card_id: "a" }],
    });

    await resolveSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei", action: "request_changes", note: "Spell it out" });
    expect(tables.deck_suggestions[0].status).toBe("changes_requested");
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "ana", kind: "changes_requested", data: { note: "Spell it out" } });

    mine.back = "Mitral regurgitation";
    await resubmitSuggestion(db, { suggestionId: created.suggestionId, userId: "ana", subscription: anaAccess.subscription! });
    expect(tables.deck_suggestions[0].status).toBe("open");
    expect((tables.deck_suggestion_items[0].proposed as Row).back).toBe("Mitral regurgitation");

    const [view] = await listSuggestions(db, publication.id, { statuses: ["open"] });
    expect(view.items[0]).toMatchObject({ current_revision: 1, base_revision: 1 });
    expect(view.items[0].current?.back).toBe("Tricuspid regurgitation");

    await expect(withdrawSuggestion(db, created.suggestionId, "sam")).rejects.toThrow("Only its author");
    await withdrawSuggestion(db, created.suggestionId, "ana");
    await expect(acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei" })).rejects.toThrow(
      "already closed",
    );
  });
});

describe("a shared deck's history", () => {
  it("shows what each change did and can undo it as a new change", async () => {
    const { tables, db, publication, ownerCard, published } = await sharedDeck();
    ownerCard("b").back = "Adenosine, rapid IV push";
    tables.cards = tables.cards.filter((c) => c.id !== "c");
    tables.cards.push(card("d", "Beck's triad?", "Hypotension, JVD, muffled heart sounds", 3));
    await publishProject(db, "owner", "deck", { summary: "SVT detail, triad card" });

    const [latest] = await listChanges(db, publication.id);
    expect(latest).toMatchObject({ version: 2, summary: "SVT detail, triad card", added: 1, edited: 1, removed: 1 });
    const cards = await loadChangeCards(db, publication.id, latest.id);
    expect(cards.find((c) => c.source_card_id === "b")).toMatchObject({
      op: "edit",
      before: expect.objectContaining({ back: "Adenosine" }),
      after: expect.objectContaining({ back: "Adenosine, rapid IV push" }),
      current: true,
    });

    const reverted = await revertChange(db, { publicationId: publication.id, changeId: latest.id, actorId: "mei" });
    expect(reverted.changes).toEqual({ added: 1, edited: 1, removed: 1 });
    expect(published("b").back).toBe("Adenosine");
    expect(published("c").back).toBe("Hyperkalemia");
    expect(tables.publication_cards.some((c) => c.source_card_id === "d")).toBe(false);
    // The owner's deck follows, so their next publish keeps the revert.
    expect(ownerCard("b").back).toBe("Adenosine");
    expect(projectCards(tables, "deck").some((c) => c.id === "c")).toBe(true);
    expect((await publishProject(db, "owner", "deck")).changes).toEqual({ added: 0, edited: 0, removed: 0 });
    expect((await listChanges(db, publication.id))[0]).toMatchObject({ kind: "revert", summary: 'Reverted "SVT detail, triad card"' });
  });
});

describe("maintainers", () => {
  it("invites by username, takes effect once accepted, and only the owner removes others", async () => {
    const { tables, db, publication, access } = await sharedDeck();
    await expect(inviteMaintainer(db, { publicationId: publication.id, actorId: "owner", username: "nobody" })).rejects.toThrow(
      "Nobody is called @nobody",
    );
    await inviteMaintainer(db, { publicationId: publication.id, actorId: "owner", username: "@Maya_R" });
    expect((await access("maya")).role).toBe(null);
    expect((await access("maya")).invited).toBe(true);
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "maya", kind: "member_invited" });

    await answerInvitation(db, { publicationId: publication.id, userId: "maya", accept: true });
    expect((await access("maya")).role).toBe("maintainer");
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "owner", kind: "member_joined", actor_id: "maya" });

    await expect(
      removeMember(db, { publicationId: publication.id, actorId: "mei", actorRole: "maintainer", userId: "maya" }),
    ).rejects.toThrow("Only the owner");
    await removeMember(db, { publicationId: publication.id, actorId: "mei", actorRole: "maintainer", userId: "mei" });
    await expect(
      removeMember(db, { publicationId: publication.id, actorId: "owner", actorRole: "owner", userId: "owner" }),
    ).rejects.toThrow("The owner can't be removed");
    expect(tables.deck_members.map((m) => m.user_id)).toEqual(["owner", "maya"]);
  });
});

describe("accepting a suggestion", () => {
  it("publishes once when two maintainers accept at the same moment", async () => {
    const { tables, db, publication, ana, access } = await sharedDeck();
    const anaJob = projectCards(tables, ana)[0].job_id;
    tables.cards.push({ ...card("ana-own", "Pulsus paradoxus?", "SBP drop over 10 mmHg on inspiration", 9), job_id: anaJob });
    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await access("ana"),
      items: [{ op: "add", local_card_id: "ana-own" }],
    });
    tables.notifications.length = 0;

    const results = await Promise.allSettled([
      acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "owner" }),
      acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei" }),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toBe(
      "This suggestion was already closed",
    );
    expect(tables.publication_cards.filter((c) => c.front === "Pulsus paradoxus?")).toHaveLength(1);
    expect(projectCards(tables, "deck").filter((c) => c.front === "Pulsus paradoxus?")).toHaveLength(1);
    expect(tables.notifications.filter((n) => n.kind === "suggestion_accepted")).toHaveLength(1);
    expect(tables.deck_suggestions[0]).toMatchObject({ status: "accepted", change_id: expect.any(String) });
  });

  it("leaves a suggestion open, and says why, when its card is no longer in the deck", async () => {
    const { tables, db, publication, ana, copyOf, access } = await sharedDeck();
    copyOf(ana)["Drug of choice for stable SVT?"].back = "Adenosine, 6 mg";
    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await access("ana"),
      items: [{ op: "edit", source_card_id: "b" }],
    });
    tables.cards = tables.cards.filter((c) => c.id !== "b");
    await publishProject(db, "owner", "deck");
    tables.notifications.length = 0;

    await expect(acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei" })).rejects.toThrow(
      NOTHING_TO_ACCEPT_MESSAGE,
    );
    expect(tables.deck_suggestions[0]).toMatchObject({ status: "open", resolved_by: null, resolved_at: null });
    expect(tables.notifications).toEqual([]);
    expect(tables.deck_publications[0].version).toBe(2);

    // One that was sent back goes back to sent back, with who asked.
    await resolveSuggestion(db, { suggestionId: created.suggestionId, actorId: "owner", action: "request_changes" });
    await expect(acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "mei" })).rejects.toThrow(
      NOTHING_TO_ACCEPT_MESSAGE,
    );
    expect(tables.deck_suggestions[0]).toMatchObject({ status: "changes_requested", resolved_by: "owner", resolved_at: null });
  });

  it("doesn't leave a maintainer's own publish behind as an open suggestion when it fails", async () => {
    const { tables, db, publication, copyOf, access } = await sharedDeck();
    const mei = await subscribeToPublication(db, "mei", publication.id, "follow");
    copyOf(mei.localProjectId)["Drug of choice for stable SVT?"].back = "Adenosine, 6 mg";
    // The deck says the same by the time Mei publishes.
    tables.publication_cards.find((c) => c.source_card_id === "b")!.back = "Adenosine, 6 mg";

    await expect(
      createSuggestion(db, {
        publicationId: publication.id,
        userId: "mei",
        access: await access("mei"),
        items: [{ op: "edit", source_card_id: "b" }],
        publish: true,
      }),
    ).rejects.toThrow(NOTHING_TO_ACCEPT_MESSAGE);
    expect(tables.deck_suggestions).toEqual([]);
  });

  it("reaches the owner's card when the field has an image, so their next publish keeps it", async () => {
    const prefix = "https://example.supabase.co/storage/v1/object/public/card-media/";
    const media: SharedMediaCopier = {
      async share(publisherId, publicationId, cards) {
        return rewriteMedia(cards, prefix, publisherId, publicationId, new Set(findAuthorMedia(cards, prefix, publisherId)));
      },
    };
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const ownerCard = tables.cards.find((c) => c.id === "a")!;
    ownerCard.front = `<img src="${prefix}owner/card-a/heart.jpg"> Wich murmur?`;
    ownerCard.extra = `<img src="${prefix}owner/card-a/axilla.jpg">`;
    const publication = await publishProject(db, "owner", "deck", { media });
    tables.deck_members.push({ publication_id: publication.id, user_id: "owner", role: "owner", status: "active" });
    const ana = await subscribeToPublication(db, "ana", publication.id, "follow");
    const anaCard = projectCards(tables, ana.localProjectId).find((c) => String(c.front).includes("Wich murmur?"))!;
    anaCard.front = String(anaCard.front).replace("Wich", "Which");

    const created = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await deckAccess(db, publication.id, "ana"),
      items: [{ op: "edit", source_card_id: "a", kind: "typo" }],
    });
    await acceptSuggestion(db, { suggestionId: created.suggestionId, actorId: "owner" });

    expect(ownerCard.front).toContain("Which murmur?");
    // A field the change didn't touch keeps the owner's own image.
    expect(ownerCard.extra).toBe(`<img src="${prefix}owner/card-a/axilla.jpg">`);
    expect((await publishProject(db, "owner", "deck", { media })).changes).toEqual({ added: 0, edited: 0, removed: 0 });
    expect(tables.publication_cards.find((c) => c.source_card_id === "a")!.front).toContain("Which murmur?");

    // An undo reaches it too.
    const [change] = await listChanges(db, publication.id);
    await revertChange(db, { publicationId: publication.id, changeId: change.id, actorId: "owner" });
    expect(ownerCard.front).toContain("Wich murmur?");
    expect((await publishProject(db, "owner", "deck", { media })).changes).toEqual({ added: 0, edited: 0, removed: 0 });
  });
});

describe("undoing changes", () => {
  it("refuses an undo that would empty the deck, and touches nothing", async () => {
    const { tables, db, publication } = await sharedDeck();
    const first = (await listChanges(db, publication.id)).at(-1)!;
    expect(first.version).toBe(1);

    await expect(revertChange(db, { publicationId: publication.id, changeId: first.id, actorId: "mei" })).rejects.toThrow(
      EMPTY_DECK_MESSAGE,
    );
    expect(projectCards(tables, "deck")).toHaveLength(3);
    expect(tables.publication_cards).toHaveLength(3);
    expect(tables.deck_publications[0]).toMatchObject({ version: 1, card_count: 3, write_lock: null });
  });

  it("brings a removed card back at its next revision, leaving older history as it was", async () => {
    const { tables, db, publication, ownerCard, published } = await sharedDeck();
    ownerCard("c").back = "Hyperkalemia (early)";
    await publishProject(db, "owner", "deck");
    tables.cards = tables.cards.filter((c) => c.id !== "c");
    await publishProject(db, "owner", "deck");
    const changes = await listChanges(db, publication.id);
    const first = changes.find((c) => c.version === 1)!;
    const edit = changes.find((c) => c.edited === 1)!;
    const removal = changes.find((c) => c.removed === 1)!;

    const undone = await revertChange(db, { publicationId: publication.id, changeId: removal.id, actorId: "mei" });
    expect(published("c")).toMatchObject({ back: "Hyperkalemia (early)", revision: 4 });
    ownerCard("c").back = "Hyperkalemia (peaked T waves come first)";
    await publishProject(db, "owner", "deck");
    expect(published("c").revision).toBe(5);

    // Add 1, edit 2, remove 3, back 4, edit 5: each change still shows its own card.
    expect(await loadChangeCards(db, publication.id, first.id)).toHaveLength(3);
    expect(await loadChangeCards(db, publication.id, edit.id)).toMatchObject([
      { source_card_id: "c", op: "edit", revision: 2, after: expect.objectContaining({ back: "Hyperkalemia (early)" }) },
    ]);
    expect(await loadChangeCards(db, publication.id, removal.id)).toMatchObject([{ op: "remove", revision: 3 }]);
    expect(await loadChangeCards(db, publication.id, undone.changeId!)).toMatchObject([{ op: "add", revision: 4 }]);
  });

  it("shows and undoes every card of a change past the response cap", async () => {
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const publication = await publishProject(db, "owner", "deck");
    tables.deck_members.push({ publication_id: publication.id, user_id: "owner", role: "owner", status: "active" });
    for (let i = 0; i < 1100; i += 1) tables.cards.push(card(`more-${i}`, `Question ${i}?`, `Answer ${i}`, 10 + i));
    await publishProject(db, "owner", "deck");
    const [big] = await listChanges(db, publication.id);
    expect(big.added).toBe(1100);

    // As PostgREST answers: never more than 1,000 rows to one read.
    const capped = fakeSupabase(tables, { maxRows: 1000 }) as never;
    expect(await loadChangeCards(capped, publication.id, big.id)).toHaveLength(1100);
    const undone = await revertChange(capped, { publicationId: publication.id, changeId: big.id, actorId: "owner" });
    expect(undone.changes).toEqual({ added: 0, edited: 0, removed: 1100 });
    expect(tables.publication_cards).toHaveLength(3);
  });
});
