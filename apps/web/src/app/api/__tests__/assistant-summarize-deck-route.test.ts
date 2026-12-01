import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const { createClient, requireUser, summarizeDeck } = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireUser: vi.fn(),
  summarizeDeck: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/credits/service", () => ({
  creditIdempotencyKey: () => "key",
  reserveAiCredits: vi.fn(async () => ({ id: "credit-1" })),
  settleAiCredits: vi.fn(async () => ({ id: "credit-1" })),
  releaseAiCredits: vi.fn(),
  isAiCreditsExhaustedError: () => false,
  aiCreditsExhaustedResponse: vi.fn(),
}));
vi.mock("@deephaus/llm", () => ({ summarizeDeck }));
vi.mock("@/lib/fsrs/dashboard-metrics", () => ({ loadDashboardMetricsBundle: vi.fn() }));
vi.mock("@/lib/community/load-community-decks", () => ({ loadCommunityDecks: vi.fn() }));

import { POST } from "@/app/api/assistant/route";

const deckId = "11111111-1111-4111-8111-111111111111";

/** A deck of `total` cards whose `cards` read honours `limit` and reports the full count. */
function deckClient(total: number) {
  const orders: string[] = [];
  let countAsked: unknown;
  const client = {
    from: vi.fn((table: string) => {
      if (table === "projects") {
        const query = {
          select: () => query,
          eq: () => query,
          single: async () => ({ data: { id: deckId, name: "Anatomy", deck_name: "Anatomy" }, error: null }),
        };
        return query;
      }
      let limit = total;
      const query = {
        select: (_columns: string, options?: { count?: string }) => {
          countAsked = options?.count;
          return query;
        },
        eq: () => query,
        order: (column: string) => {
          orders.push(column);
          return query;
        },
        limit: (n: number) => {
          limit = n;
          return query;
        },
        then: (resolve: (value: unknown) => unknown) =>
          resolve({
            data: Array.from({ length: Math.min(limit, total) }, (_, index) => ({
              type: "basic",
              front: `Question ${index}`,
              cloze_text: null,
              tags: ["Bones"],
            })),
            count: countAsked === "exact" ? total : null,
            error: null,
          }),
      };
      return query;
    }),
  };
  return { client, orders };
}

function request() {
  return new Request("https://app.test/api/assistant", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "summarize-deck", deck_id: deckId }),
  });
}

describe("POST /api/assistant summarize-deck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.OPENAI_API_KEY = "test-key";
    delete process.env.DEEPHAUS_USE_MOCK_LLM;
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
    summarizeDeck.mockResolvedValue("A summary");
  });

  it("tells the model the deck's real size, not the size of the sample it read", async () => {
    const { client, orders } = deckClient(500);
    createClient.mockResolvedValue(client);

    const response = await POST(request());

    expect(response.status).toBe(200);
    const input = summarizeDeck.mock.calls[0]![0] as { cardCount: number; sampleCards: string[] };
    expect(input.cardCount).toBe(500);
    expect(input.sampleCards).toHaveLength(40);
    // The sample is the deck's first cards in deck order, the same each time.
    expect(orders).toEqual(["sort_order", "id"]);
    expect(input.sampleCards[0]).toBe("Question 0");
  });

  it("counts a small deck as it is", async () => {
    createClient.mockResolvedValue(deckClient(7).client);
    await POST(request());
    expect((summarizeDeck.mock.calls[0]![0] as { cardCount: number }).cardCount).toBe(7);
  });
});
