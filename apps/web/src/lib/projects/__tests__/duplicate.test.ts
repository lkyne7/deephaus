import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { duplicateProject } from "@/lib/projects/duplicate";

type QueryResult = { data: unknown; error: { message: string } | null };

function makeChain(result: QueryResult) {
  const chain: Record<string, unknown> = {};
  for (const method of [
    "select",
    "eq",
    "in",
    "insert",
    "delete",
    "order",
    "maybeSingle",
    "single",
  ]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(async () => result);
  chain.single = vi.fn(async () => result);
  chain.then = (resolve: (value: QueryResult) => void) => resolve(result);
  return chain;
}

type CardRow = Record<string, unknown>;

function cardRow(index: number): CardRow {
  return {
    type: "basic",
    front: `Q${index}`,
    back: "A",
    cloze_text: null,
    extra: null,
    occlusion_data: null,
    tags: ["heart"],
    sort_order: index,
    source_ref: null,
    source_quote: null,
  };
}

/**
 * A `cards` table holding `rows` that, like the API, returns at most 1,000 rows
 * per read (fewer when the read asks for a narrower range).
 */
function cardsTable(rows: CardRow[], inserts: Array<{ table: string; payload: unknown }>) {
  return {
    select: vi.fn(() => {
      let from = 0;
      let to = 999;
      const read = {
        in: () => read,
        order: () => read,
        range: (start: number, end: number) => {
          from = start;
          to = Math.min(end, start + 999);
          return read;
        },
        then: (resolve: (value: QueryResult) => void) =>
          resolve({ data: rows.slice(from, to + 1), error: null }),
      };
      return read;
    }),
    insert: vi.fn(async (payload: unknown) => {
      inserts.push({ table: "cards", payload });
      return { data: null, error: null };
    }),
  };
}

/** A deck with one generation job that owns `rows`, ready to be duplicated. */
function deckWithCards(rows: CardRow[]) {
  const inserts: Array<{ table: string; payload: unknown }> = [];
  const created = (data: unknown) => ({
    select: vi.fn(() => ({ single: vi.fn(async () => ({ data, error: null })) })),
  });
  const project = { id: "proj-1", name: "Cardiology", deck_name: "Cardiology", settings: { cardMix: "basic" } };
  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "cards") return cardsTable(rows, inserts);
      if (table === "projects") {
        const read = {
          select: () => read,
          eq: () => read,
          delete: () => read,
          maybeSingle: async () => ({ data: project, error: null }),
          insert: (payload: unknown) => {
            inserts.push({ table, payload });
            return created({ ...project, id: "proj-2", name: "Cardiology copy", deck_name: "Cardiology copy" });
          },
        };
        return read;
      }
      if (table === "generation_jobs") {
        return {
          select: () => ({
            eq: () => ({
              then: (resolve: (value: QueryResult) => void) => resolve({ data: [{ id: "job-1" }], error: null }),
            }),
          }),
          insert: (payload: unknown) => {
            inserts.push({ table, payload });
            return created({ id: "job-2" });
          },
        };
      }
      return {
        insert: (payload: unknown) => {
          inserts.push({ table, payload });
          return created({ id: "src-2" });
        },
      };
    }),
  };
  return { supabase, inserts };
}

describe("duplicateProject", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 404 when the source deck is missing", async () => {
    const supabase = {
      from: vi.fn(() => makeChain({ data: null, error: null })),
    };

    await expect(
      duplicateProject(supabase as never, "missing", "user-1"),
    ).rejects.toMatchObject({
      name: "DuplicateProjectError",
      status: 404,
    });
  });

  it("copies cards and settings into a new deck named with copy", async () => {
    const inserts: Array<{ table: string; payload: unknown }> = [];

    const supabase = {
      from: vi.fn((table: string) => {
        if (table === "projects") {
          const chain = makeChain({
            data: {
              id: "proj-1",
              name: "Cardiology",
              deck_name: "Cardiology",
              settings: { cardMix: "basic", detailLevel: "high" },
            },
            error: null,
          });
          // First call loads source; insert creates the copy.
          let calls = 0;
          const wrapper = {
            select: vi.fn(() => wrapper),
            eq: vi.fn(() => wrapper),
            delete: vi.fn(() => wrapper),
            maybeSingle: vi.fn(async () => ({
              data: {
                id: "proj-1",
                name: "Cardiology",
                deck_name: "Cardiology",
                settings: { cardMix: "basic", detailLevel: "high" },
              },
              error: null,
            })),
            insert: vi.fn((payload: unknown) => {
              inserts.push({ table, payload });
              return {
                select: vi.fn(() => ({
                  single: vi.fn(async () => ({
                    data: {
                      id: "proj-2",
                      name: "Cardiology copy",
                      deck_name: "Cardiology copy",
                      settings: { cardMix: "basic", detailLevel: "high" },
                    },
                    error: null,
                  })),
                })),
              };
            }),
          };
          void calls;
          void chain;
          return wrapper;
        }

        if (table === "generation_jobs") {
          const jobsSelect = {
            select: vi.fn(() => ({
              eq: vi.fn(() => ({
                then: (resolve: (value: QueryResult) => void) =>
                  resolve({ data: [{ id: "job-1" }], error: null }),
              })),
            })),
            insert: vi.fn((payload: unknown) => {
              inserts.push({ table, payload });
              return {
                select: vi.fn(() => ({
                  single: vi.fn(async () => ({
                    data: { id: "job-2" },
                    error: null,
                  })),
                })),
              };
            }),
          };
          return jobsSelect;
        }

        if (table === "cards") return cardsTable([cardRow(0)], inserts);

        if (table === "sources") {
          return {
            insert: vi.fn((payload: unknown) => {
              inserts.push({ table, payload });
              return {
                select: vi.fn(() => ({
                  single: vi.fn(async () => ({
                    data: { id: "src-2" },
                    error: null,
                  })),
                })),
              };
            }),
          };
        }

        return makeChain({ data: [], error: null });
      }),
    };

    const result = await duplicateProject(supabase as never, "proj-1", "user-1");
    expect(result).toMatchObject({
      id: "proj-2",
      name: "Cardiology copy",
      deck_name: "Cardiology copy",
      card_count: expect.any(Number),
    });
    expect(inserts.some((entry) => entry.table === "cards")).toBe(true);
    expect(inserts.some((entry) => entry.table === "projects")).toBe(true);
  });

  it("copies every card of a job that holds more than one page of rows", async () => {
    const { supabase, inserts } = deckWithCards(Array.from({ length: 2500 }, (_, index) => cardRow(index)));

    const result = await duplicateProject(supabase as never, "proj-1", "user-1");

    expect(result.card_count).toBe(2500);
    const copied = inserts
      .filter((entry) => entry.table === "cards")
      .flatMap((entry) => entry.payload as CardRow[]);
    expect(copied).toHaveLength(2500);
    expect(copied[0]).toMatchObject({ front: "Q0", job_id: "job-2" });
    expect(copied[2499]).toMatchObject({ front: "Q2499" });
  });

  it("copies a job of exactly one full page (the read after it comes back empty)", async () => {
    const { supabase } = deckWithCards(Array.from({ length: 1000 }, (_, index) => cardRow(index)));
    const result = await duplicateProject(supabase as never, "proj-1", "user-1");
    expect(result.card_count).toBe(1000);
  });
});
