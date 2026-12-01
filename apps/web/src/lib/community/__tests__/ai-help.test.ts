import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const credits = vi.hoisted(() => ({
  reserveAiCredits: vi.fn(),
  settleAiCredits: vi.fn(),
  releaseAiCredits: vi.fn(),
  creditIdempotencyKey: vi.fn(() => "key"),
}));
vi.mock("@/lib/credits/service", () => credits);
const llm = vi.hoisted(() => ({ draftFlagFix: vi.fn() }));
vi.mock("@deephaus/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/llm")>()),
  draftFlagFix: llm.draftFlagFix,
}));

import { checkSuggestionWithAi, draftFixWithAi, publishFlagFix } from "@/lib/community/ai-help";
import { publishProject } from "@/lib/community/publish";
import { deckAccess } from "@/lib/community/roles";
import { subscribeToPublication } from "@/lib/community/subscribe";
import { createSuggestion } from "@/lib/community/suggestions";
import { fakeSupabase, projectCards, type Row, type Tables } from "./fake-supabase";

function card(id: string, front: string, back: string, sortOrder: number): Row {
  return { id, job_id: "job", type: "basic", front, back, cloze_text: null, extra: null, occlusion_data: null, tags: [], sort_order: sortOrder };
}

function seed(): Tables {
  return {
    projects: [{ id: "deck", user_id: "owner", name: "Cardiology", deck_name: "Cardiology" }],
    sources: [{ id: "src", project_id: "deck" }],
    generation_jobs: [{ id: "job", source_id: "src", created_at: "2026-01-01T00:00:00Z" }],
    cards: [card("a", "Holosystolic murmur at the apex, radiating to the axilla?", "Tricuspid regurgitation", 0)],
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
    card_reviews: [],
  };
}

// No model key: the stand-ins run and nothing is charged.
beforeEach(() => {
  delete process.env.OPENAI_API_KEY;
  vi.clearAllMocks();
});

describe("AI help for maintainers", () => {
  it("checks a suggestion once and reuses the check until it changes", async () => {
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const publication = await publishProject(db, "owner", "deck");
    tables.deck_members.push({ publication_id: publication.id, user_id: "owner", role: "owner", status: "active" });
    const ana = await subscribeToPublication(db, "ana", publication.id, "follow");
    projectCards(tables, ana.localProjectId)[0].back = "Mitral regurgitation";
    const { suggestionId } = await createSuggestion(db, {
      publicationId: publication.id,
      userId: "ana",
      access: await deckAccess(db, publication.id, "ana"),
      items: [{ op: "edit", source_card_id: "a", reason: "Apex to axilla is mitral" }],
    });
    tables.deck_suggestions[0].updated_at = "2020-01-01 10:00:00+00";

    const first = await checkSuggestionWithAi(db, { publicationId: publication.id, suggestionId, userId: "owner", idempotency: null });
    expect(first.cached).toBe(false);
    expect(first.check.items).toHaveLength(1);
    expect(tables.deck_suggestions[0].ai_check).toEqual(first.check);

    const again = await checkSuggestionWithAi(db, { publicationId: publication.id, suggestionId, userId: "owner", idempotency: null });
    expect(again.cached).toBe(true);
    expect(credits.reserveAiCredits).not.toHaveBeenCalled();

    await expect(
      checkSuggestionWithAi(db, { publicationId: "elsewhere", suggestionId, userId: "owner", idempotency: null }),
    ).rejects.toThrow("Suggestion not found");
  });

  it("drafts a fix from the flags, and publishing it closes them and tells the flaggers", async () => {
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const publication = await publishProject(db, "owner", "deck");
    await expect(
      draftFixWithAi(db, { publicationId: publication.id, sourceCardId: "a", userId: "owner", idempotency: null }),
    ).rejects.toThrow("Nobody has flagged this card");

    tables.deck_flags.push(
      { publication_id: publication.id, source_card_id: "a", user_id: "ana", reason: "wrong", note: "Mitral regurgitation", status: "open" },
      { publication_id: publication.id, source_card_id: "a", user_id: "sam", reason: "wrong", note: null, status: "open" },
    );
    const drafted = await draftFixWithAi(db, { publicationId: publication.id, sourceCardId: "a", userId: "owner", idempotency: null });
    expect(drafted.current.back).toBe("Tricuspid regurgitation");
    expect(drafted.draft?.back).toBe("Mitral regurgitation");

    const result = await publishFlagFix(db, {
      publicationId: publication.id,
      sourceCardId: "a",
      userId: "owner",
      card: drafted.draft!,
      summary: "Apex to axilla is mitral",
    });
    expect(result.changes).toEqual({ added: 0, edited: 1, removed: 0 });
    expect(tables.publication_cards[0].back).toBe("Mitral regurgitation");
    // The owner's own deck follows, so their next publish keeps the fix.
    expect(tables.cards.find((c) => c.id === "a")!.back).toBe("Mitral regurgitation");
    expect(tables.deck_flags.every((flag) => flag.status === "resolved")).toBe(true);
    expect(tables.notifications.map((n) => [n.user_id, n.kind])).toEqual([
      ["ana", "deck_updated"],
      ["sam", "deck_updated"],
    ]);
    expect(tables.deck_changes.at(-1)).toMatchObject({ summary: "Apex to axilla is mitral", author_id: "owner" });
  });

  it("keeps a drafted fix that only adds an Extra to a front/back card", async () => {
    process.env.OPENAI_API_KEY = "test";
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const publication = await publishProject(db, "owner", "deck");
    tables.deck_flags.push({ publication_id: publication.id, source_card_id: "a", user_id: "ana", reason: "unclear", note: "Say why", status: "open" });
    llm.draftFlagFix.mockResolvedValue({
      card: { front: "Holosystolic murmur at the apex, radiating to the axilla?", back: "Tricuspid regurgitation", cloze_text: null, extra: "Apex points to the mitral valve" },
      explanation: "Added an Extra",
    });
    const drafted = await draftFixWithAi(db, { publicationId: publication.id, sourceCardId: "a", userId: "owner", idempotency: null });
    expect(drafted.draft).toMatchObject({ back: "Tricuspid regurgitation", extra: "Apex points to the mitral valve" });
    expect(credits.settleAiCredits).toHaveBeenCalledOnce();

    llm.draftFlagFix.mockResolvedValue({
      card: { front: "Holosystolic murmur at the apex, radiating to the axilla?", back: "Tricuspid regurgitation", cloze_text: null, extra: null },
      explanation: "Right as it is",
    });
    const unchanged = await draftFixWithAi(db, { publicationId: publication.id, sourceCardId: "a", userId: "owner", idempotency: null });
    expect(unchanged.draft).toBeNull();
  });

  it("publishes a fix only for a flagged card, and not past a second maintainer's review", async () => {
    const tables = seed();
    const db = fakeSupabase(tables) as never;
    const publication = await publishProject(db, "owner", "deck");
    const fixed = { ...(tables.publication_cards[0] as never as Parameters<typeof publishFlagFix>[1]["card"]), back: "Mitral regurgitation" };
    const fix = (userId: string) => publishFlagFix(db, { publicationId: publication.id, sourceCardId: "a", userId, card: fixed });

    // No flag: this would be a way to edit any card with no review at all.
    await expect(fix("mei")).rejects.toThrow("Nobody has flagged this card");
    expect(tables.publication_cards[0].back).toBe("Tricuspid regurgitation");

    tables.deck_flags.push({ publication_id: publication.id, source_card_id: "a", user_id: "ana", reason: "wrong", note: null, status: "open" });
    tables.deck_publications[0].require_review = true;
    await expect(fix("mei")).rejects.toThrow("This deck asks a second maintainer to review maintainers' changes.");
    expect(tables.publication_cards[0].back).toBe("Tricuspid regurgitation");
    expect(tables.deck_flags[0].status).toBe("open");

    // The owner can always publish to their own deck.
    expect((await fix("owner")).changes).toEqual({ added: 0, edited: 1, removed: 0 });
    expect(tables.deck_flags[0].status).toBe("resolved");
  });
});
