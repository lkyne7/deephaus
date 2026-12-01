import { describe, expect, it } from "vitest";
import { addComment, createThread, listThreads, mentionedUsernames, setThreadStatus } from "@/lib/community/discussions";
import { flagCard, listFlagGroups, sharedCardFor } from "@/lib/community/flags";
import { listChanges, revertChange } from "@/lib/community/history";
import { inviteMaintainer, answerInvitation, removeMember, listMembers } from "@/lib/community/members";
import { publishProject } from "@/lib/community/publish";
import { deckAccess } from "@/lib/community/roles";
import { canReadDeck, resetDeckLink, updateShareSettings } from "@/lib/community/sharing";
import { subscribeToPublication } from "@/lib/community/subscribe";
import { acceptSuggestion, createSuggestion } from "@/lib/community/suggestions";
import { fakeSupabase, projectCards, type Row, type Tables } from "./fake-supabase";

function card(id: string, front: string, back: string, sortOrder: number): Row {
  return { id, job_id: "job", type: "basic", front, back, cloze_text: null, extra: null, occlusion_data: null, tags: [], sort_order: sortOrder };
}

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "owner", name: "Neuro", deck_name: "Neuro" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src", created_at: "2026-01-01T00:00:00Z" }],
    cards: [card("a", "Lesion causing ipsilateral tongue deviation?", "CN XII", 0), card("b", "Broca's area?", "Expressive aphasia", 1)],
    deck_publications: [],
    publication_cards: [],
    deck_subscriptions: [],
    deck_subscription_cards: [],
    deck_changes: [],
    publication_card_revisions: [],
    deck_members: [],
    deck_links: [],
    deck_suggestions: [],
    deck_suggestion_items: [],
    deck_threads: [],
    deck_thread_comments: [],
    deck_flags: [],
    notifications: [],
    user_profiles: [
      { user_id: "owner", username: "hannah", university_domain: "uni.edu", university_email_verified_at: "2026-09-01T00:00:00Z" },
      { user_id: "ana", username: "ana" },
      { user_id: "sam", username: "sam", university_domain: "uni.edu", university_email_verified_at: "2026-09-01T00:00:00Z" },
      { user_id: "mei", username: "mei" },
      { user_id: "out", username: "outsider" },
    ],
    card_reviews: [],
  };
}

async function deck(visibility = "public") {
  const tables = seed();
  const db = fakeSupabase(tables) as never;
  const publication = await publishProject(db, "owner", "deck");
  tables.deck_publications[0].visibility = visibility;
  tables.deck_members.push(
    { publication_id: publication.id, user_id: "owner", role: "owner", status: "active" },
    { publication_id: publication.id, user_id: "mei", role: "maintainer", status: "active" },
  );
  tables.deck_links.push({ publication_id: publication.id, token: "secret-link" });
  return { tables, db, id: publication.id };
}

describe("who can see a deck", () => {
  it("follows the deck's visibility", async () => {
    const { tables, db, id } = await deck("private");
    expect(await canReadDeck(db, id, "owner")).toBe(true);
    expect(await canReadDeck(db, id, "mei")).toBe(true);
    expect(await canReadDeck(db, id, "ana")).toBe(false);

    tables.deck_publications[0].visibility = "unlisted";
    expect(await canReadDeck(db, id, "ana")).toBe(false);
    expect(await canReadDeck(db, id, "ana", "wrong")).toBe(false);
    expect(await canReadDeck(db, id, "ana", "secret-link")).toBe(true);
    const fresh = await resetDeckLink(db, id);
    expect(await canReadDeck(db, id, "ana", "secret-link")).toBe(false);
    expect(await canReadDeck(db, id, "ana", fresh)).toBe(true);

    tables.deck_publications[0].visibility = "public";
    expect(await canReadDeck(db, id, "out")).toBe(true);
  });

  it("opens a university deck to verified students there, and needs the owner verified first", async () => {
    const { tables, db, id } = await deck();
    const settings = await updateShareSettings(db, { publicationId: id, publisherId: "owner", visibility: "university", requireReview: true });
    expect(settings).toMatchObject({ visibility: "university", university_domain: "uni.edu", require_review: true, link_token: "secret-link" });
    expect(await canReadDeck(db, id, "sam")).toBe(true);
    expect(await canReadDeck(db, id, "ana")).toBe(false);

    tables.user_profiles[0].university_email_verified_at = null;
    await expect(updateShareSettings(db, { publicationId: id, publisherId: "owner", visibility: "university" })).rejects.toThrow(
      "Verify your university email",
    );
  });

  it("lets maintainers invite learners to a private deck, and remove them", async () => {
    const { tables, db, id } = await deck("private");
    await inviteMaintainer(db, { publicationId: id, actorId: "mei", username: "ana", role: "learner" });
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "ana", kind: "member_invited", data: { role: "learner" } });
    expect(await canReadDeck(db, id, "ana")).toBe(true);
    await answerInvitation(db, { publicationId: id, userId: "ana", accept: true });
    expect((await deckAccess(db, id, "ana")).role).toBe("learner");

    // Learners aren't shown to other learners; maintainers see everyone.
    expect((await listMembers(db, id, "learner")).map((m) => m.username)).toEqual(["hannah", "mei"]);
    expect((await listMembers(db, id, "maintainer")).map((m) => m.username)).toEqual(["hannah", "mei", "ana"]);

    await removeMember(db, { publicationId: id, actorId: "mei", actorRole: "maintainer", userId: "ana" });
    expect(await canReadDeck(db, id, "ana")).toBe(false);
  });
});

describe("discussions", () => {
  it("tells the people mentioned who can see the deck, and the others in the thread", async () => {
    const { tables, db, id } = await deck("private");
    expect(mentionedUsernames("Thanks @Mei, and @ana. Email me@x.com")).toEqual(["mei", "ana"]);

    const thread = await createThread(db, {
      publicationId: id,
      authorId: "owner",
      title: "Tongue deviation wording",
      body: "@mei should we say 'toward the lesion'? cc @outsider",
      sourceCardId: "a",
    });
    // Mei is mentioned; the outsider can't see this private deck, so isn't told.
    expect(tables.notifications.map((n) => [n.user_id, n.kind])).toEqual([["mei", "mention"]]);

    await addComment(db, { threadId: thread.id, authorId: "mei", body: "Yes, toward the side of the lesion." });
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "owner", kind: "discussion_reply" });

    await setThreadStatus(db, { threadId: thread.id, actorId: "owner", maintainer: true, status: "resolved" });
    await addComment(db, { threadId: thread.id, authorId: "owner", body: "Reopening: one more thing" });
    const [listed] = await listThreads(db, id);
    expect(listed).toMatchObject({ status: "open", reply_count: 2, source_card_id: "a" });
    expect(listed.card?.back).toBe("CN XII");

    await expect(
      setThreadStatus(db, { threadId: thread.id, actorId: "ana", maintainer: false, status: "resolved" }),
    ).rejects.toThrow("Only its author or a maintainer");
    await expect(createThread(db, { publicationId: id, authorId: "owner", title: "x", body: "y", sourceCardId: "nope" })).rejects.toThrow(
      "That card isn't in the deck",
    );
  });
});

describe("flags", () => {
  it("finds the shared card behind a learner's own card, groups flags, and closes them when the card is fixed", async () => {
    const { tables, db, id } = await deck();
    const ana = await subscribeToPublication(db, "ana", id, "follow");
    const sam = await subscribeToPublication(db, "sam", id, "follow");
    const anaCard = projectCards(tables, ana.localProjectId).find((c) => c.front === "Broca's area?")!;
    const samCard = projectCards(tables, sam.localProjectId).find((c) => c.front === "Broca's area?")!;

    expect(await sharedCardFor(db, "ana", anaCard.id as string)).toMatchObject({ publicationId: id, sourceCardId: "b" });
    expect(await sharedCardFor(db, "sam", anaCard.id as string)).toBeNull();
    expect(await sharedCardFor(db, "owner", "b")).toMatchObject({ publicationId: id, sourceCardId: "b" });

    await flagCard(db, { publicationId: id, sourceCardId: "b", userId: "ana", reason: "unclear" });
    await flagCard(db, { publicationId: id, sourceCardId: "b", userId: "ana", reason: "wrong", note: "Broca's is expressive, yes, but name the lobe" });
    const result = await flagCard(db, { publicationId: id, sourceCardId: "b", userId: "sam", reason: "wrong" });
    expect(result.openFlags).toBe(2);
    const [group] = await listFlagGroups(db, id);
    expect(group).toMatchObject({ source_card_id: "b", count: 2, reasons: { wrong: 2 } });
    expect(group.card?.front).toBe("Broca's area?");

    // Sam fixes it in his copy and a maintainer accepts: the flags close.
    samCard.back = "Expressive aphasia; inferior frontal gyrus";
    const suggestion = await createSuggestion(db, {
      publicationId: id,
      userId: "sam",
      access: await deckAccess(db, id, "sam"),
      items: [{ op: "edit", source_card_id: "b" }],
    });
    await acceptSuggestion(db, { suggestionId: suggestion.suggestionId, actorId: "mei" });
    expect(await listFlagGroups(db, id)).toEqual([]);
    expect(tables.deck_flags.every((f) => f.status === "resolved")).toBe(true);
  });
});

describe("a second maintainer's review", () => {
  it("holds a maintainer's own publish for another maintainer when the deck asks", async () => {
    const { tables, db, id } = await deck();
    tables.deck_publications[0].require_review = true;
    const mei = await subscribeToPublication(db, "mei", id, "follow");
    projectCards(tables, mei.localProjectId).find((c) => c.front === "Broca's area?")!.back = "Expressive aphasia (frontal lobe)";

    const result = await createSuggestion(db, {
      publicationId: id,
      userId: "mei",
      access: await deckAccess(db, id, "mei"),
      items: [{ op: "edit", source_card_id: "b" }],
      publish: true,
    });
    expect(result).toMatchObject({ status: "open", changeId: null });
    expect(tables.notifications.map((n) => n.user_id)).toEqual(["owner"]);

    await expect(acceptSuggestion(db, { suggestionId: result.suggestionId, actorId: "mei" })).rejects.toThrow(
      "Another maintainer has to accept your own change",
    );
    await acceptSuggestion(db, { suggestionId: result.suggestionId, actorId: "owner" });
    expect(tables.publication_cards.find((c) => c.source_card_id === "b")!.back).toBe("Expressive aphasia (frontal lobe)");
  });
});

describe("who is told and what they are called", () => {
  it("keeps the maintainers' notifications from a private deck's learners", async () => {
    const { tables, db, id } = await deck("private");
    await inviteMaintainer(db, { publicationId: id, actorId: "owner", username: "ana", role: "learner" });
    expect(await deckAccess(db, id, "ana")).toMatchObject({ invited: true, invitedRole: "learner", role: null });
    await answerInvitation(db, { publicationId: id, userId: "ana", accept: true });
    // The owner hears what Ana joined as.
    expect(tables.notifications.at(-1)).toMatchObject({ user_id: "owner", kind: "member_joined", data: { role: "learner" } });
    expect((await deckAccess(db, id, "ana")).invitedRole).toBeNull();

    await inviteMaintainer(db, { publicationId: id, actorId: "owner", username: "sam", role: "learner" });
    await answerInvitation(db, { publicationId: id, userId: "sam", accept: true });
    const sam = await subscribeToPublication(db, "sam", id, "follow");
    projectCards(tables, sam.localProjectId).find((c) => c.front === "Broca's area?")!.back = "Expressive aphasia; frontal lobe";
    tables.notifications.length = 0;

    await createSuggestion(db, {
      publicationId: id,
      userId: "sam",
      access: await deckAccess(db, id, "sam"),
      items: [{ op: "edit", source_card_id: "b" }],
    });
    await createThread(db, { publicationId: id, authorId: "sam", title: "Lobe?", body: "Should the card name the lobe?" });
    expect(tables.notifications.map((n) => [n.user_id, n.kind]).sort()).toEqual([
      ["mei", "discussion_reply"],
      ["mei", "suggestion_received"],
      ["owner", "discussion_reply"],
      ["owner", "suggestion_received"],
    ]);

    // An invitation to maintain says so.
    tables.user_profiles.push({ user_id: "kai", username: "kai" });
    await inviteMaintainer(db, { publicationId: id, actorId: "owner", username: "kai" });
    expect((await deckAccess(db, id, "kai")).invitedRole).toBe("maintainer");
  });

  it("counts every open flag past the response cap", async () => {
    const { tables, db, id } = await deck();
    for (let i = 0; i < 1050; i += 1) {
      tables.deck_flags.push({ id: `flag-${i}`, publication_id: id, source_card_id: "b", user_id: `learner-${i}`, reason: "wrong", note: null, status: "open", created_at: "2026-11-30T00:00:00Z" });
    }
    expect(db).toBeTruthy();
    const [group] = await listFlagGroups(fakeSupabase(tables, { maxRows: 1000 }) as never, id);
    expect(group).toMatchObject({ source_card_id: "b", count: 1050 });
  });
});

describe("a second maintainer's review and undo", () => {
  it("leaves undoing to the owner when the deck asks for a second review", async () => {
    const { tables, db, id } = await deck();
    tables.cards.find((c) => c.id === "b")!.back = "Expressive aphasia (frontal lobe)";
    await publishProject(db, "owner", "deck");
    const [change] = await listChanges(db, id);
    tables.deck_publications[0].require_review = true;

    await expect(revertChange(db, { publicationId: id, changeId: change.id, actorId: "mei" })).rejects.toThrow(
      "This deck asks a second maintainer to review maintainers' changes. Only its owner can undo a change.",
    );
    expect(tables.publication_cards.find((c) => c.source_card_id === "b")!.back).toBe("Expressive aphasia (frontal lobe)");

    await revertChange(db, { publicationId: id, changeId: change.id, actorId: "owner" });
    expect(tables.publication_cards.find((c) => c.source_card_id === "b")!.back).toBe("Expressive aphasia");
  });
});
