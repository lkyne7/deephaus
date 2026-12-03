import { createRequire } from "node:module";
import type JSZipType from "jszip";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import {
  ankiGuidForCard,
  BASIC_MODEL_ID,
  buildApkg,
  CLOZE_MODEL_ID,
  draftCardsToGenerated,
  EMPTY_FRONT_PLACEHOLDER,
} from "../../packages/apkg/src/builder";
import type { ExportCardProgress } from "../../packages/apkg/src/anki-export-progress";
import { getSql } from "../../packages/apkg/src/sql";
import { loadExportCards, loadExportProgress } from "../../packages/anki-export/src/data";

const JSZip = createRequire(new URL("../../packages/apkg/package.json", import.meta.url))("jszip") as typeof JSZipType;

const DAY = 86_400_000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

async function openCollection(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const SQL = await getSql();
  return new SQL.Database(await zip.file("collection.anki2")!.async("uint8array"));
}

function rows(db: { exec(sql: string): Array<{ values: unknown[][] }> }, sql: string): unknown[][] {
  return db.exec(sql)[0]?.values ?? [];
}

const deck = [
  { id: "11111111-1111-4111-8111-111111111111", type: "basic" as const, front: "Q", back: "A", cloze_text: null, extra: null, tags: [] },
  { id: "22222222-2222-4222-8222-222222222222", type: "cloze" as const, front: null, back: null, cloze_text: "{{c1::x}} and {{c2::y}}", extra: null, tags: [] },
];

describe("Anki export keeps history across platforms", () => {
  it("gives each card the same note GUID and note type in every export", async () => {
    const first = await openCollection((await buildApkg({ deckName: "D", cards: draftCardsToGenerated(deck) })).bytes);
    const second = await openCollection((await buildApkg({ deckName: "D", cards: draftCardsToGenerated(deck) })).bytes);
    try {
      const notes = (db: typeof first) => rows(db, "select guid, mid from notes order by id");
      expect(notes(first)).toEqual([
        [ankiGuidForCard(deck[0].id), BASIC_MODEL_ID],
        [ankiGuidForCard(deck[1].id), CLOZE_MODEL_ID],
      ]);
      expect(notes(second)).toEqual(notes(first));
    } finally {
      first.close();
      second.close();
    }
  });

  it("writes how long each answer took into Anki's review history", async () => {
    const progress: ExportCardProgress = {
      reviews: [{ clozeOrd: 0, due: iso(5), stability: 6, difficulty: 5, scheduledDays: 5, reps: 2, lapses: 0, state: 2, suspended: false }],
      logs: [
        { clozeOrd: 0, rating: 3, state: 0, scheduledDays: 0, review: iso(-6), responseMs: 4200 },
        { clozeOrd: 0, rating: 3, state: 1, scheduledDays: 0, review: iso(-5), responseMs: 9_000_000 },
        { clozeOrd: 0, rating: 4, state: 2, scheduledDays: 1, review: iso(-1) },
      ],
    };
    const result = await buildApkg({ deckName: "Timed", cards: draftCardsToGenerated([deck[0]]), progress: [progress] });
    expect(result.reviewLogsExported).toBe(3);
    const db = await openCollection(result.bytes);
    try {
      expect(rows(db, "select ease, time from revlog order by id")).toEqual([[3, 4200], [3, 3_600_000], [4, 0]]);
    } finally {
      db.close();
    }
  });

  it("keeps a basic card with an empty front, and its schedule, instead of dropping it", async () => {
    const card = { ...deck[0], front: "  \n", back: "Management algorithm" };
    const progress: ExportCardProgress = {
      reviews: [{ clozeOrd: 0, due: iso(3), stability: 4, difficulty: 6, scheduledDays: 3, reps: 1, lapses: 0, state: 2, suspended: false }],
      logs: [{ clozeOrd: 0, rating: 3, state: 0, scheduledDays: 0, review: iso(-1) }],
    };
    const result = await buildApkg({ deckName: "Empty", cards: draftCardsToGenerated([card]), progress: [progress] });
    expect(result).toMatchObject({ cardCount: 1, skipped: 0, scheduledExported: 1, reviewLogsExported: 1 });
    const db = await openCollection(result.bytes);
    try {
      expect(rows(db, "select flds from notes")[0]![0]).toBe(`${EMPTY_FRONT_PLACEHOLDER}\u001fManagement algorithm`);
      expect(rows(db, "select type, queue, ivl from cards")).toEqual([[2, 2, 3]]);
    } finally {
      db.close();
    }
  });

  it("gives a suspended learning card an exact due time, which Anki's import leaves alone", async () => {
    const due = iso(2);
    const progress: ExportCardProgress = {
      reviews: [{ clozeOrd: 0, due, stability: 2, difficulty: 6, scheduledDays: 2, reps: 4, lapses: 1, state: 3, suspended: true }],
      logs: [],
    };
    const result = await buildApkg({ deckName: "Suspended", cards: draftCardsToGenerated([deck[0]]), progress: [progress] });
    const db = await openCollection(result.bytes);
    try {
      expect(rows(db, "select type, queue, due from cards")).toEqual([[3, -1, Math.floor(Date.parse(due) / 1000)]]);
    } finally {
      db.close();
    }
  });
});

/**
 * A stand-in for the Supabase query builder: filters on `in`/`eq`, orders by
 * one column and serves `range` pages of at most 1,000 rows, like PostgREST.
 */
function fakeSupabase(tables: Record<string, Array<Record<string, unknown>>>) {
  let requests = 0;
  const from = (table: string) => {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const orders: string[] = [];
    const builder = {
      select: () => builder,
      in: (column: string, values: unknown[]) => {
        const set = new Set(values);
        filters.push((row) => set.has(row[column]));
        return builder;
      },
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return builder;
      },
      order: (column: string) => {
        orders.push(column);
        return builder;
      },
      range: async (start: number, end: number) => {
        requests += 1;
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
        const matched = (tables[table] ?? []).filter((row) => filters.every((f) => f(row)));
        matched.sort((a, b) => {
          for (const column of orders) {
            if (a[column]! < b[column]!) return -1;
            if (a[column]! > b[column]!) return 1;
          }
          return 0;
        });
        return { data: matched.slice(start, Math.min(end + 1, start + 1000)), error: null };
      },
    };
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient, requests: () => requests };
}

describe("loading a large deck for export", () => {
  const cardCount = 4_321;
  const pad = (n: number) => String(n).padStart(6, "0");
  const cards = Array.from({ length: cardCount }, (_, i) => ({
    id: `card-${pad(i)}`, job_id: i % 2 ? "job-a" : "job-b", type: "basic", sort_order: i,
    front: `Q${i}`, back: `A${i}`, cloze_text: null, extra: null, occlusion_data: null, one_by_one: false, tags: [],
  }));
  // Every third card was studied, with five grades each; one grade per card was undone.
  const reviews = cards.filter((_, i) => i % 3 === 0).map((card, i) => ({
    id: `rev-${pad(i)}`, card_id: card.id, user_id: "u", cloze_ord: 0, due: iso(2), stability: 3, difficulty: 5,
    fsrs_version: 7, scheduled_days: 2, reps: 5, lapses: 0, state: 2, suspended: false,
  }));
  const logs = reviews.flatMap((review, i) =>
    Array.from({ length: 6 }, (_, k) => ({
      id: `log-${pad(i)}-${k}`, card_id: review.card_id, user_id: "u", cloze_ord: 0, rating: 3, state: k ? 2 : 0,
      scheduled_days: k, review: iso(-10 + k), response_ms: 1000 + k, undone: k === 5,
    })),
  );

  it("returns every card in deck order and every schedule and grade, past the page and batch sizes", async () => {
    const fake = fakeSupabase({ cards, card_reviews: reviews, review_logs: logs });
    const loaded = await loadExportCards(fake.client, ["job-a", "job-b"]);
    expect(loaded.map((card) => card.id)).toEqual(cards.map((card) => card.id));

    const progress = await loadExportProgress(fake.client, "u", loaded.map((card) => card.id));
    expect(progress).toHaveLength(cardCount);
    expect(progress.filter(Boolean)).toHaveLength(reviews.length);
    expect(progress.reduce((n, p) => n + (p?.reviews.length ?? 0), 0)).toBe(reviews.length);
    expect(progress.reduce((n, p) => n + (p?.logs.length ?? 0), 0)).toBe(reviews.length * 5);
    expect(progress[0]!.logs.map((log) => log.responseMs)).toEqual([1000, 1001, 1002, 1003, 1004]);
    expect(progress[1]).toBeUndefined();
  });
});
