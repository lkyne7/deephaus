import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));

import { failedSectionsNote, insertCardRows, unreachedSectionsNote, type CardRow } from "@/lib/jobs/processor";

function row(patch: Partial<CardRow> = {}): CardRow {
  return {
    job_id: "job-1",
    type: "basic",
    front: "What do cells do?",
    back: "They divide.",
    cloze_text: null,
    extra: null,
    occlusion_data: null,
    one_by_one: false,
    tags: [],
    sort_order: 0,
    source_chunk_id: "chunk-1",
    source_ref: "PDF::Page3",
    source_quote: "Cells divide.",
    ...patch,
  };
}

/** A `cards` table whose inserts answer in turn with `results`. */
function cardsTable(results: Array<{ error: { code: string; message: string } | null }>) {
  const attempts: CardRow[][] = [];
  const client = {
    from: vi.fn(() => ({
      insert: (rows: CardRow[]) => {
        attempts.push(rows);
        const result = results[attempts.length - 1] ?? { error: null };
        return {
          select: async () => ({
            data: result.error ? null : rows.map((card, index) => ({ id: `card-${index}`, ...card })),
            error: result.error,
          }),
        };
      },
    })),
  };
  return { client: client as never, attempts };
}

const missingChunk = { code: "23503", message: 'violates foreign key constraint "cards_source_chunk_id_fkey"' };

describe("insertCardRows", () => {
  it("saves cards with their chunk link in one insert", async () => {
    const { client, attempts } = cardsTable([{ error: null }]);
    const saved = await insertCardRows(client, [row()]);
    expect(saved).toMatchObject([{ id: "card-0", front: "What do cells do?" }]);
    expect(attempts).toHaveLength(1);
  });

  it("saves them without the chunk link when the source's chunks were rebuilt mid-run", async () => {
    const { client, attempts } = cardsTable([{ error: missingChunk }, { error: null }]);
    const saved = await insertCardRows(client, [row(), row({ front: "Second", source_chunk_id: "chunk-2" })]);
    expect(saved).toHaveLength(2);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]!.map((card) => card.source_chunk_id)).toEqual([null, null]);
    // The passage and its label still travel with the card.
    expect(attempts[1]![0]).toMatchObject({ source_ref: "PDF::Page3", source_quote: "Cells divide." });
  });

  it("gives up when the retry fails too (the deck or job is gone)", async () => {
    const { client, attempts } = cardsTable([{ error: missingChunk }, { error: missingChunk }]);
    await expect(insertCardRows(client, [row()])).rejects.toMatchObject({ code: "23503" });
    expect(attempts).toHaveLength(2);
  });

  it("does not retry other errors, or rows that had no chunk link", async () => {
    const denied = cardsTable([{ error: { code: "42501", message: "denied" } }]);
    await expect(insertCardRows(denied.client, [row()])).rejects.toMatchObject({ code: "42501" });
    expect(denied.attempts).toHaveLength(1);

    const unlinked = cardsTable([{ error: missingChunk }]);
    await expect(insertCardRows(unlinked.client, [row({ source_chunk_id: null })])).rejects.toMatchObject({ code: "23503" });
    expect(unlinked.attempts).toHaveLength(1);
  });
});

describe("failedSectionsNote", () => {
  it("says nothing when every section was read", () => {
    expect(failedSectionsNote(0, 40)).toBeNull();
  });

  it("counts the sections the model failed on", () => {
    expect(failedSectionsNote(12, 40)).toBe("12 of 40 sections could not be read. Generate again to cover them.");
    expect(failedSectionsNote(1, 3)).toBe("1 of 3 sections could not be read. Generate again to cover it.");
  });
});

describe("unreachedSectionsNote", () => {
  it("says how many sections a run had to leave", () => {
    expect(unreachedSectionsNote(0, 400)).toBeNull();
    expect(unreachedSectionsNote(35, 400)).toBe("The run stopped before 35 of 400 sections. Generate again to cover them.");
    expect(unreachedSectionsNote(1, 1)).toBe("The run stopped before 1 of 1 section. Generate again to cover it.");
  });
});
