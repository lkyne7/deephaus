import { beforeEach, describe, expect, it, vi } from "vitest";

const { credits, generateCardsFromChunks, chunks } = vi.hoisted(() => {
  process.env.OPENAI_API_KEY = "test";
  return {
    credits: { settleAiCredits: vi.fn(), releaseAiCredits: vi.fn() },
    generateCardsFromChunks: vi.fn(),
    chunks: [0, 1, 2, 3].map((index) => ({ index, text: `Section ${index} text`, sourceRef: `Notes::${index}` })),
  };
});
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/credits/service", () => ({ AiCreditIdempotencyError: class extends Error {}, ...credits }));
vi.mock("@/lib/generation-style/service", () => ({ loadGenerationStyle: async () => undefined }));
vi.mock("@/lib/structures/cards", () => ({ drawCardStructures: async (rows: unknown) => rows, structureStore: vi.fn() }));
vi.mock("@/lib/sources/source-chunks", () => ({
  ensureSourceChunks: async () => chunks.map((chunk) => ({ id: `chunk-${chunk.index}`, chunk_index: chunk.index })),
}));
vi.mock("@/lib/sources/chunks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sources/chunks")>()),
  buildGenerationChunks: () => chunks,
}));
vi.mock("@deephaus/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/llm")>()),
  generateCardsFromChunks,
}));

import { closeInterruptedJob, processGenerationJob } from "@/lib/jobs/processor";

type Row = Record<string, unknown>;

/** The few tables a run touches, in memory; joined filters (`a.b`) are ignored. */
function database(tables: Record<string, Row[]>, failInsert: (rows: Row[]) => boolean = () => false) {
  let nextId = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const tests: Array<(row: Row) => boolean> = [];
    let action: (() => { data: unknown; error: unknown; count?: number }) | null = null;
    let order: string | null = null;
    let window: [number, number] = [0, Infinity];
    const matching = () => {
      const found = rows.filter((row) => tests.every((test) => test(row)));
      if (order) found.sort((a, b) => Number(a[order!]) - Number(b[order!]) || 0);
      return found.slice(window[0], window[1] + 1);
    };
    const where = (column: string, test: (value: unknown) => boolean) => {
      if (!column.includes(".")) tests.push((row) => test(row[column]));
      return query;
    };
    const result = () => action?.() ?? { data: matching(), error: null, count: matching().length };
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => where(column, (found) => found === value),
      neq: (column: string, value: unknown) => where(column, (found) => found !== value),
      in: (column: string, values: unknown[]) => where(column, (found) => values.includes(found)),
      not: () => query,
      or: () => query,
      order: (column: string) => {
        order ??= column === "sort_order" ? column : null;
        return query;
      },
      limit: (count: number) => {
        window = [0, count - 1];
        return query;
      },
      range: (start: number, end: number) => {
        window = [start, end];
        return query;
      },
      insert: (added: Row[]) => {
        action = () => {
          if (failInsert(added)) return { data: null, error: new Error("The database is busy.") };
          const saved = added.map((row) => ({ ...row, id: `card-${nextId++}` }));
          rows.push(...saved);
          return { data: saved, error: null };
        };
        return query;
      },
      update: (fields: Row) => {
        action = () => {
          for (const row of matching()) Object.assign(row, fields);
          return { data: null, error: null };
        };
        return query;
      },
      delete: () => {
        action = () => {
          const gone = new Set(matching());
          tables[table]!.splice(0, rows.length, ...rows.filter((row) => !gone.has(row)));
          return { data: null, error: null };
        };
        return query;
      },
      single: async () => ({ data: matching()[0] ?? null, error: null }),
      maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
        Promise.resolve().then(result).then(resolve, reject),
    };
    return query;
  };
  return { from } as never;
}

function runTables(hold: { reserved: number; requested: number }): Record<string, Row[]> {
  return {
    generation_jobs: [
      {
        id: "job-1",
        status: "pending",
        source_id: "source-1",
        credit_transaction_id: "tx-1",
        sources: {
          id: "source-1",
          type: "text",
          raw_text: "Notes",
          projects: { id: "deck-1", user_id: "user-1", settings: { cardTypes: ["basic"], qualityLevel: "medium" } },
        },
      },
    ],
    ai_credit_transactions: [
      { id: "tx-1", reserved_credits: hold.reserved, metadata: { quality_level: "medium", requested_credits: hold.requested } },
    ],
    cards: [],
    source_chunks: chunks.map((chunk) => ({ id: `chunk-${chunk.index}`, source_id: "source-1", chunk_index: chunk.index })),
  };
}

/** A question per card, unlike enough that none reads as a repeat. */
const TOPICS =
  "aorta biceps cochlea dermis enzyme femur gland hormone insulin jejunum kidney larynx myelin nephron ovary pancreas quadriceps retina spleen thymus".split(" ");

/** Writes five cards for every section side by side, as a short source's sections are. */
function writeEverySection() {
  generateCardsFromChunks.mockImplementation(async (written: typeof chunks, _settings, _config, _progress, hooks) => {
    for (const chunk of written) {
      await hooks.onChunkCards(
        chunk.index,
        Array.from({ length: 5 }, (_, n) => ({
          type: "basic",
          front: `${TOPICS[chunk.index * 5 + n]}?`,
          back: "Answer",
          tags: [],
          chunkIndex: chunk.index,
        })),
      );
    }
    return { cards: [], tokenUsage: 1 };
  });
}

beforeEach(() => {
  credits.settleAiCredits.mockReset();
  credits.releaseAiCredits.mockReset().mockResolvedValue(undefined);
  generateCardsFromChunks.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a run that reaches the usage limit with every section under way", () => {
  it("keeps the first sections, and owes the ones whose cards the limit didn't pay for", async () => {
    const tables = runTables({ reserved: 7, requested: 40 });
    writeEverySection();
    await processGenerationJob("job-1", database(tables));

    expect(tables.cards!.map((card) => card.source_chunk_id)).toEqual([
      ...Array(5).fill("chunk-0"),
      ...Array(2).fill("chunk-1"),
    ]);
    expect(tables.generation_jobs![0]).toMatchObject({
      status: "ready",
      unfinished_chunks: [1, 2, 3],
      error: "You reached your usage limit with 3 of 4 sections still to write.",
    });
    expect(credits.settleAiCredits).toHaveBeenCalledWith(expect.objectContaining({ chargedCredits: 7 }));
  });

  it("owes nothing when the limit paid for everything", async () => {
    const tables = runTables({ reserved: 40, requested: 40 });
    writeEverySection();
    await processGenerationJob("job-1", database(tables));
    expect(tables.cards).toHaveLength(20);
    expect(tables.generation_jobs![0]).toMatchObject({ status: "ready", unfinished_chunks: null, error: null });
  });
});

it("still owes a section whose cards could not be saved", async () => {
  const tables = runTables({ reserved: 40, requested: 40 });
  writeEverySection();
  await processGenerationJob(
    "job-1",
    database(tables, (rows) => rows.some((row) => row.source_chunk_id === "chunk-1")),
  );
  expect(tables.generation_jobs![0]).toMatchObject({ status: "failed", unfinished_chunks: [1, 2, 3] });
});

describe("a run whose source is deleted", () => {
  /** What deleting a source does to its jobs: they move to another source of the deck. */
  const handOver = (job: Row) =>
    Object.assign(job, {
      cancel_requested_at: "2026-12-10T00:00:00Z",
      unfinished_chunks: null,
      source_id: "source-2",
      sources: { ...(job.sources as Row), id: "source-2", raw_text: "Another chapter" },
    });

  it("ends between two steps with the cards it has, writing nothing from the other source", async () => {
    const tables = runTables({ reserved: 40, requested: 40 });
    const job = tables.generation_jobs![0]!;
    generateCardsFromChunks.mockImplementation(async (_chunks, _settings, _config, _progress, hooks) => {
      await hooks.onChunkCards(0, [{ type: "basic", front: "aorta?", back: "Answer", tags: [], chunkIndex: 0 }]);
      return { cards: [], tokenUsage: 1, unfinished: [1, 2, 3] };
    });
    const resume = await processGenerationJob("job-1", database(tables));
    expect(resume).toMatchObject({ pending: [1, 2, 3], sourceId: "source-1" });

    handOver(job);
    generateCardsFromChunks.mockClear();
    expect(await processGenerationJob("job-1", database(tables), { resume })).toBeNull();
    expect(generateCardsFromChunks).not.toHaveBeenCalled();
    expect(tables.cards).toHaveLength(1);
    expect(job).toMatchObject({ status: "ready", unfinished_chunks: null, error: null });
    expect(credits.settleAiCredits).toHaveBeenCalledWith(expect.objectContaining({ chargedCredits: 1 }));
  });

  it("leaves nothing to continue when it is deleted during a step", async () => {
    const tables = runTables({ reserved: 40, requested: 40 });
    generateCardsFromChunks.mockImplementation(async () => {
      handOver(tables.generation_jobs![0]!);
      return { cards: [], tokenUsage: 1, unfinished: [0, 1, 2, 3] };
    });
    await processGenerationJob("job-1", database(tables));
    expect(tables.generation_jobs![0]).toMatchObject({ status: "ready", unfinished_chunks: null });
  });
});

describe("closeInterruptedJob", () => {
  const interrupted = () => {
    const tables = runTables({ reserved: 40, requested: 40 });
    Object.assign(tables.generation_jobs![0]!, { status: "generating", unfinished_chunks: [0, 1, 2, 3] });
    return tables;
  };

  it("gives the usage hold back when nothing was written", async () => {
    const tables = interrupted();
    await closeInterruptedJob("job-1", database(tables));
    expect(credits.releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: "generation:job-1" });
    expect(credits.releaseAiCredits).toHaveBeenCalledWith({ userId: "user-1", idempotencyKey: "generation-occlusion:job-1" });
    expect(credits.settleAiCredits).not.toHaveBeenCalled();
    expect(tables.generation_jobs![0]).toMatchObject({ status: "failed", unfinished_chunks: [0, 1, 2, 3] });
  });

  it("charges for the cards that were saved and owes only the other sections", async () => {
    const tables = interrupted();
    tables.cards = ["chunk-0", "chunk-0", "chunk-2"].map((source_chunk_id, index) => ({
      id: `c${index}`,
      job_id: "job-1",
      type: "basic",
      source_chunk_id,
    }));
    await closeInterruptedJob("job-1", database(tables));
    expect(credits.settleAiCredits).toHaveBeenCalledWith({
      userId: "user-1",
      idempotencyKey: "generation:job-1",
      chargedCredits: 3,
    });
    expect(tables.generation_jobs![0]).toMatchObject({
      status: "failed",
      unfinished_chunks: [1, 3],
      error: "Generation was interrupted. 3 cards were saved before it stopped.",
    });
  });

  it("leaves a job that had already ended", async () => {
    const tables = interrupted();
    tables.generation_jobs![0]!.status = "ready";
    await closeInterruptedJob("job-1", database(tables));
    expect(credits.releaseAiCredits).not.toHaveBeenCalled();
    expect(tables.generation_jobs![0]!.status).toBe("ready");
  });
});
