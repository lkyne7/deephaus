import type { SupabaseClient } from "@supabase/supabase-js";
import type { ImportedCard, ParsedApkg } from "@deephaus/apkg";
import { describe, expect, it, vi } from "vitest";

import { ImportAbortedError, importAnkiPackage, mediaStoragePath } from "../src/index.js";

function card(index: number): ImportedCard {
  return {
    type: "basic",
    front: `Question ${index} <img src="img-${index}.png">`,
    back: "Answer",
    clozeText: null,
    extra: null,
    tags: [],
    sortOrder: index,
    reviews: [],
    history: [],
  } as ImportedCard;
}

function parsedPackage(count: number): ParsedApkg {
  return {
    decks: [{ ankiDeckId: "1", name: "Deck", cards: Array.from({ length: count }, (_, i) => card(i)) }],
    media: new Map(),
    stats: { mediaCount: 0 } as ParsedApkg["stats"],
  } as ParsedApkg;
}

const bytesFor = (name: string) => new TextEncoder().encode(`bytes of ${name}`);

/**
 * Just enough Supabase for importAnkiPackage: tables record inserts, storage
 * records uploads (with a delay so uploads overlap) and removals.
 */
function fakeSupabase(
  options: {
    existing?: Set<string>;
    failCards?: boolean;
    /** Errors handed back, in order, before an upload succeeds. */
    uploadErrors?: Array<{ message: string; status?: number; statusCode?: string }>;
  } = {},
) {
  const uploadErrors = [...(options.uploadErrors ?? [])];
  let attempts = 0;
  const stored = new Set(options.existing ?? []);
  const uploaded: string[] = [];
  const removed: string[] = [];
  const deletedDecks: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  let nextId = 0;

  const storage = {
    from: () => ({
      async upload(path: string) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
        attempts += 1;
        const failure = uploadErrors.shift();
        if (failure) return { data: null, error: failure };
        if (stored.has(path)) {
          return { data: null, error: { message: "The resource already exists", status: 400, statusCode: "409" } };
        }
        stored.add(path);
        uploaded.push(path);
        return { data: { path }, error: null };
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/card-media/${path}` } }),
      async remove(paths: string[]) {
        removed.push(...paths);
        return { data: [], error: null };
      },
    }),
  };

  const from = (table: string) => ({
    insert(input: Record<string, unknown> | Array<Record<string, unknown>>) {
      const rows = (Array.isArray(input) ? input : [input]).map((row) => ({ id: `${table}-${++nextId}`, ...row }));
      const failed = table === "cards" && options.failCards;
      const result = failed
        ? { data: null, error: { message: "insert failed" } }
        : { data: rows.map((row) => ({ id: row.id })), error: null };
      return {
        select: () => ({
          single: async () => ({ data: { id: rows[0]!.id }, error: null }),
          then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject),
        }),
        then: (resolve: (v: { error: null }) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve({ error: null }).then(resolve, reject),
      };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    delete: () => ({
      eq: () => ({
        in: async (_column: string, ids: string[]) => {
          deletedDecks.push(...ids);
          return { error: null };
        },
      }),
    }),
  });

  return {
    client: { from, storage } as unknown as SupabaseClient,
    uploaded,
    removed,
    deletedDecks,
    maxInFlight: () => maxInFlight,
    attempts: () => attempts,
  };
}

const reader = async (name: string) => bytesFor(name);

describe("importing media", () => {
  it("uploads several files at once and rewrites every reference", async () => {
    const fake = fakeSupabase();
    const result = await importAnkiPackage(fake.client, "user-1", parsedPackage(40), { mediaReader: reader });
    expect(result.mediaImported).toBe(40);
    expect(fake.uploaded).toHaveLength(40);
    expect(fake.maxInFlight()).toBeGreaterThan(1);
  });

  it("reuses files a previous import already stored", async () => {
    const existing = new Set([mediaStoragePath("user-1", "img-0.png", bytesFor("img-0.png"))]);
    const fake = fakeSupabase({ existing });
    const result = await importAnkiPackage(fake.client, "user-1", parsedPackage(3), { mediaReader: reader });
    expect(result.mediaImported).toBe(3);
    expect(result.mediaSkipped).toBe(0);
    expect(fake.uploaded).toHaveLength(2);
  });

  it("names a file by its content, so the same image gets the same path", () => {
    const a = mediaStoragePath("user-1", "x.png", bytesFor("one"));
    expect(mediaStoragePath("user-1", "x.png", bytesFor("one"))).toBe(a);
    expect(mediaStoragePath("user-1", "x.png", bytesFor("two"))).not.toBe(a);
    expect(a.startsWith("user-1/anki/")).toBe(true);
  });

  it("removes the media it uploaded, but not files that were already there, when the import fails", async () => {
    const kept = mediaStoragePath("user-1", "img-0.png", bytesFor("img-0.png"));
    const fake = fakeSupabase({ existing: new Set([kept]), failCards: true });
    await expect(
      importAnkiPackage(fake.client, "user-1", parsedPackage(5), { mediaReader: reader }),
    ).rejects.toThrow("insert failed");
    expect(fake.deletedDecks).toHaveLength(1);
    expect([...fake.removed].sort()).toEqual([...fake.uploaded].sort());
    expect(fake.removed).not.toContain(kept);
  });

  it("retries an upload that storage dropped or was too busy for", async () => {
    vi.useFakeTimers();
    try {
      const fake = fakeSupabase({
        uploadErrors: [
          { message: "Internal Server Error", status: 500, statusCode: "500" },
          { message: "fetch failed" },
          { message: "Too many connections issued to the database", status: 429, statusCode: "429" },
        ],
      });
      const run = importAnkiPackage(fake.client, "user-1", parsedPackage(1), { mediaReader: reader });
      await vi.runAllTimersAsync();
      const result = await run;
      expect(result.mediaImported).toBe(1);
      expect(fake.attempts()).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't retry a file the bucket refuses", async () => {
    const fake = fakeSupabase({
      uploadErrors: [{ message: "The object exceeded the maximum allowed size", status: 400, statusCode: "413" }],
    });
    const result = await importAnkiPackage(fake.client, "user-1", parsedPackage(1), { mediaReader: reader });
    expect(result.mediaSkipped).toBe(1);
    expect(fake.attempts()).toBe(1);
  });

  it("stops between files when aborted, keeping uploaded media for the retry", async () => {
    const fake = fakeSupabase();
    const controller = new AbortController();
    let reads = 0;
    const promise = importAnkiPackage(fake.client, "user-1", parsedPackage(200), {
      mediaReader: async (name) => {
        if (++reads === 20) controller.abort();
        return bytesFor(name);
      },
      signal: controller.signal,
    });
    await expect(promise).rejects.toBeInstanceOf(ImportAbortedError);
    expect(fake.uploaded.length).toBeLessThan(200);
    expect(fake.removed).toHaveLength(0);
  });
});
