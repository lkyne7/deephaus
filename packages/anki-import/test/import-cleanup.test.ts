import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { ImportedCard, ParsedApkg } from "../../apkg/src/importer.js";
import { ImportAbortedError, importAnkiPackage } from "../src/index.js";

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

const reader = async (name: string) => new TextEncoder().encode(`bytes of ${name}`);

/** Just enough Supabase for importAnkiPackage; storage records uploads and removals. */
function fakeSupabase(options: { failCards?: boolean } = {}) {
  const uploaded: string[] = [];
  const removed: string[] = [];
  const deletedDecks: string[] = [];
  const deletedCards: string[] = [];
  let nextId = 0;

  const storage = {
    from: () => ({
      async upload(path: string) {
        await new Promise((resolve) => setTimeout(resolve, 1));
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
      const result =
        table === "cards" && options.failCards
          ? { data: null, error: { message: "insert failed" } }
          : { data: rows.map((row) => ({ id: row.id })), error: null };
      return {
        select: () => ({
          single: async () => ({ data: { id: rows[0]!.id }, error: null }),
          then: (resolve: (v: typeof result) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject),
        }),
        then: (resolve: (v: { error: { message: string } | null }) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve({ error: result.error }).then(resolve, reject),
      };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    delete: () => ({
      // Cards go first, by id; then the decks, by owner and id.
      in: async (_column: string, ids: string[]) => {
        deletedCards.push(...ids);
        return { error: null };
      },
      eq: () => ({
        in: async (_column: string, ids: string[]) => {
          deletedDecks.push(...ids);
          return { error: null };
        },
      }),
    }),
  });

  /** Keys the import recorded in the stored-media index. */
  const recorded: string[] = [];
  const rpc = async (fn: string, args: { p_keys: string[] }) => {
    if (fn === "record_anki_media") recorded.push(...args.p_keys);
    return { data: fn === "lookup_anki_media" ? [] : null, error: null };
  };

  return {
    client: { from, storage, rpc } as unknown as SupabaseClient,
    uploaded,
    removed,
    recorded,
    deletedDecks,
    deletedCards,
  };
}

/** The key at the end of a stored path. */
const keysOf = (paths: string[]) => paths.map((path) => path.split("/").pop()!).sort();

describe("cleaning up after an import that doesn't finish", () => {
  // Media is named by its content and may be used by an earlier deck, so a
  // failed import leaves it stored and recorded: the next try uploads nothing.
  it("removes the decks it created when inserting cards fails, and keeps the media", async () => {
    const fake = fakeSupabase({ failCards: true });
    await expect(
      importAnkiPackage(fake.client, "user-1", parsedPackage(5), { mediaReader: reader }),
    ).rejects.toThrow("insert failed");
    expect(fake.deletedDecks).toHaveLength(1);
    expect(fake.uploaded).toHaveLength(5);
    expect(fake.removed).toEqual([]);
    expect([...fake.recorded].sort()).toEqual(keysOf(fake.uploaded));
  });

  it("stops while reading the media when aborted, before anything uploads", async () => {
    const fake = fakeSupabase();
    const controller = new AbortController();
    let reads = 0;
    const run = importAnkiPackage(fake.client, "user-1", parsedPackage(200), {
      mediaReader: async (name) => {
        if (++reads === 20) controller.abort();
        return reader(name);
      },
      signal: controller.signal,
    });
    await expect(run).rejects.toBeInstanceOf(ImportAbortedError);
    expect(fake.uploaded).toHaveLength(0);
    expect(fake.deletedDecks).toHaveLength(0);
  });

  it("stops between uploads when aborted, and records what it had stored", async () => {
    const fake = fakeSupabase();
    const controller = new AbortController();
    let reads = 0;
    const run = importAnkiPackage(fake.client, "user-1", parsedPackage(200), {
      mediaReader: async (name) => {
        // Each file is read once to hash it and once more to upload it.
        if (++reads === 200 + 40) controller.abort();
        return reader(name);
      },
      signal: controller.signal,
    });
    await expect(run).rejects.toBeInstanceOf(ImportAbortedError);
    expect(fake.uploaded.length).toBeGreaterThan(0);
    expect(fake.uploaded.length).toBeLessThan(200);
    expect(fake.removed).toEqual([]);
    expect([...fake.recorded].sort()).toEqual(keysOf(fake.uploaded));
    expect(fake.deletedDecks).toHaveLength(0);
  });

  it("stops between card batches when aborted and removes the partial deck", async () => {
    const fake = fakeSupabase();
    const controller = new AbortController();
    const run = importAnkiPackage(fake.client, "user-1", parsedPackage(3), {
      mediaReader: reader,
      onProgress: (_progress, phase) => {
        if (phase === "decks") controller.abort();
      },
      signal: controller.signal,
    });
    await expect(run).rejects.toBeInstanceOf(ImportAbortedError);
    expect(fake.deletedDecks).toHaveLength(1);
    expect(fake.removed).toEqual([]);
  });
});
