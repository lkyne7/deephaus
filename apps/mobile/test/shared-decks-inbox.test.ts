import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ useFocusEffect: vi.fn() }));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() }, AppState: { addEventListener: vi.fn() } }));
vi.mock("@/lib/api", () => ({ api: {} }));
vi.mock("@/lib/use-online", () => ({ useOnline: () => true }));

const { inboxDetail, inboxTitle } = await import("../lib/shared-decks");

const entry = (kind: string, data: Record<string, unknown>) =>
  ({ id: "n", kind, data, actor: "ana", deck_title: "Cardiology", publication_id: "p", read_at: null }) as never;

describe("inbox text", () => {
  it("says when a card you flagged was fixed, naming the card", () => {
    const fixed = entry("deck_updated", { fixed_flag: true, question: "Drug of choice for stable SVT?" });
    expect(inboxTitle(fixed)).toBe("A card you flagged was fixed");
    expect(inboxDetail(fixed)).toBe('"Drug of choice for stable SVT?" · Cardiology');
    expect(inboxTitle(entry("deck_updated", {}))).toBe("Cardiology was updated");
  });

  it("shows what a reply said", () => {
    const reply = entry("discussion_reply", { thread_id: "t", title: "Adenosine wording", excerpt: "Yes, 6 mg then 12 mg." });
    expect(inboxTitle(reply)).toBe("@ana replied");
    expect(inboxTitle(entry("discussion_reply", { thread_id: "t", new_thread: true }))).toBe("@ana started a discussion");
    expect(inboxDetail(reply)).toBe('"Yes, 6 mg then 12 mg." · Cardiology');
  });

  it("says what happened to feedback the user sent, and to ideas they voted for", () => {
    const reply = entry("feedback_update", { feedback_id: "f", feedback_kind: "bug", status: "open", excerpt: "It broke", note: "Fixed now" });
    expect(inboxTitle(reply)).toBe("The Dekki team replied to your bug report");
    expect(inboxTitle(entry("feedback_update", { feedback_id: "f", feedback_kind: "bug", status: "done" }))).toBe("A bug you reported is fixed");
    expect(inboxTitle(entry("feedback_update", { feedback_id: "f", feedback_kind: "feature", status: "planned" }))).toBe("Your request is now planned");
    expect(inboxTitle(entry("feedback_update", { idea_id: "i", status: "done" }))).toBe("An idea you voted for is ready");
  });
});
