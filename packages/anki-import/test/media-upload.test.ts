import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { ImportedCard, ParsedApkg } from "../../apkg/src/importer.js";
import { importAnkiPackage } from "../src/index.js";

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

type UploadOutcome = { error: null | { status?: number; statusCode?: string; message: string } };

const EXISTS: UploadOutcome = { error: { status: 400, statusCode: "409", message: "The resource already exists" } };

/**
 * A Supabase stand-in with a bucket, the stored-media index and tables. It
 * records uploads, how many ran at once, and inserted rows. An upload to a
 * path that already holds a file answers "already exists", as Storage does.
 */
function fakeSupabase(
  upload: (path: string, attempt: number) => Promise<UploadOutcome> | UploadOutcome = () => ({ error: null }),
  options: { indexDown?: boolean } = {},
) {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const attempts = new Map<string, number>();
  const objects = new Set<string>();
  const index: Array<{ owner: string | null; key: string; size: number }> = [];
  let nextId = 0;
  let running = 0;
  const stats = { maxRunning: 0, uploads: 0, removes: 0 };

  const from = (table: string) => ({
    insert(input: Record<string, unknown> | Array<Record<string, unknown>>) {
      const rows = (Array.isArray(input) ? input : [input]).map((row) => ({ id: `${table}-${++nextId}`, ...row }));
      (tables[table] ??= []).push(...rows);
      const ids = { data: rows.map((row) => ({ id: row.id })), error: null };
      return {
        select: () => ({
          single: async () => ({ data: { id: rows[0]!.id }, error: null }),
          then: (resolve: (v: typeof ids) => unknown, reject?: (e: unknown) => unknown) =>
            Promise.resolve(ids).then(resolve, reject),
        }),
        then: (resolve: (v: { error: null }) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve({ error: null }).then(resolve, reject),
      };
    },
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
  });

  const storage = {
    from: () => ({
      async upload(path: string) {
        const attempt = (attempts.get(path) ?? 0) + 1;
        attempts.set(path, attempt);
        stats.uploads += 1;
        running += 1;
        stats.maxRunning = Math.max(stats.maxRunning, running);
        try {
          await tick();
          if (objects.has(path)) return EXISTS;
          const outcome = await upload(path, attempt);
          if (!outcome.error) objects.add(path);
          return outcome;
        } finally {
          running -= 1;
        }
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/card-media/${path}` } }),
      async remove(paths: string[]) {
        stats.removes += 1;
        for (const path of paths) objects.delete(path);
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };

  const rpc = async (fn: string, args: { p_owner: string | null; p_keys: string[]; p_sizes?: number[] }) => {
    if (options.indexDown) return { data: null, error: { message: "permission denied for function", code: "42501" } };
    if (fn === "lookup_anki_media") {
      const data = index
        .filter((row) => args.p_keys.includes(row.key) && (row.owner === null || row.owner === args.p_owner))
        .map((row) => ({ key: row.key, shared: row.owner === null }));
      return { data, error: null };
    }
    if (fn === "record_anki_media") {
      args.p_keys.forEach((key, i) => {
        if (!index.some((row) => row.owner === args.p_owner && row.key === key)) {
          index.push({ owner: args.p_owner, key, size: args.p_sizes![i]! });
        }
      });
      return { data: null, error: null };
    }
    return { data: null, error: { message: `unknown function ${fn}` } };
  };

  return { client: { from, storage, rpc } as unknown as SupabaseClient, tables, stats, attempts, objects, index };
}

function imageCard(index: number, filename: string): ImportedCard {
  return {
    type: "basic",
    front: `Card ${index} <img src="${filename}">`,
    back: "Answer",
    clozeText: null,
    extra: null,
    tags: [],
    sortOrder: index,
    reviews: [],
    history: [],
  };
}

function packageWith(filenames: string[]): ParsedApkg {
  return {
    decks: [{ ankiDeckId: "1", name: "Media", cards: filenames.map((name, i) => imageCard(i, name)) }],
    media: new Map(),
    stats: {
      deckCount: 1,
      noteCount: filenames.length,
      cardCount: filenames.length,
      scheduledCount: 0,
      suspendedCount: 0,
      reviewLogCount: 0,
      mediaCount: 0,
      fsrsPresetCount: 0,
      occlusionNoteCount: 0,
      occlusionNotesSkipped: 0,
      occlusionShapesSkipped: 0,
      clozeOrdinalsSkipped: 0,
    },
  };
}

const content = (name: string) => new TextEncoder().encode(`bytes of ${name}`);
const bytes = async (name: string) => content(name);
const files = (count: number) => Array.from({ length: count }, (_, i) => `img${i}.png`);
/** The key for a file called `name` whose bytes are those of `of`. */
const keyOf = (name: string, of = name) =>
  `${createHash("sha256").update(content(of)).digest("hex")}.${name.split(".").pop()}`;
/** Where `user-1`'s own copy of a file goes. */
const pathOf = (name: string) => `user-1/anki/sha256/${keyOf(name)}`;
const urlOf = (name: string) => `https://cdn.test/card-media/${pathOf(name)}`;
const quick = { mediaReader: bytes, importScheduling: false, mediaUploadRetryMs: 1 } as const;

describe("uploading a package's media", () => {
  it("uploads several files at once and points every card at its own file", async () => {
    const { client, tables, stats, index } = fakeSupabase();
    const result = await importAnkiPackage(client, "user-1", packageWith(files(40)), {
      ...quick,
      mediaUploadConcurrency: 8,
    });

    expect(result).toMatchObject({ mediaImported: 40, mediaReused: 0, mediaSkipped: 0, mediaFailed: 0 });
    expect(stats.maxRunning).toBe(8);
    const fronts = tables.cards!.map((row) => row.front);
    expect(fronts).toEqual(files(40).map((name, i) => `Card ${i} ![image](${urlOf(name)})`));
    // Every stored file is recorded, so the next import can skip it.
    expect(index.map((row) => row.key).sort()).toEqual(files(40).map((name) => keyOf(name)).sort());
    expect(index.every((row) => row.owner === "user-1" && row.size > 0)).toBe(true);
  });

  it("never runs more uploads than the limit", async () => {
    const { client, stats } = fakeSupabase();
    await importAnkiPackage(client, "user-1", packageWith(files(10)), { ...quick, mediaUploadConcurrency: 1 });
    expect(stats.maxRunning).toBe(1);
    expect(stats.uploads).toBe(10);
  });

  it("tries again after a passing failure and keeps the file", async () => {
    const { client, stats } = fakeSupabase((_path, attempt) =>
      attempt === 1 ? { error: { status: 503, message: "Service unavailable" } } : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), quick);
    expect(result.mediaImported).toBe(3);
    expect(result.mediaFailed).toBe(0);
    expect(stats.uploads).toBe(6);
  });

  it("counts a file that is already there as stored, even on the first try", async () => {
    // In the bucket but not in the index: an earlier import stored the files
    // and stopped before recording them.
    const { client, tables, objects, index, stats } = fakeSupabase();
    files(2).forEach((name) => objects.add(pathOf(name)));
    const result = await importAnkiPackage(client, "user-1", packageWith(files(2)), quick);
    expect(result).toMatchObject({ mediaImported: 2, mediaSkipped: 0, mediaFailed: 0 });
    expect(stats.uploads).toBe(2);
    expect(tables.cards!.map((row) => row.front)[0]).toBe(`Card 0 ![image](${urlOf("img0.png")})`);
    expect(index).toHaveLength(2);
  });

  it("skips a file the bucket rejects without trying again, and drops its reference", async () => {
    const { client, tables, stats, index } = fakeSupabase((path) =>
      path === pathOf("img1.png")
        ? { error: { status: 400, statusCode: "413", message: "The object exceeded the maximum allowed size" } }
        : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), quick);
    expect(result).toMatchObject({ mediaImported: 2, mediaSkipped: 1, mediaFailed: 0 });
    expect(stats.uploads).toBe(3);
    expect(tables.cards!.map((row) => row.front)[1]).toBe("Card 1");
    expect(index).toHaveLength(2);
  });

  it("skips files that are missing, of a type the bucket refuses, or too large, without uploading them", async () => {
    const { client, stats } = fakeSupabase();
    const names = ["gone.png", "clip.mov", "drawing.svg", "huge.png", "empty.png", "ok.png"];
    const result = await importAnkiPackage(client, "user-1", packageWith(names), {
      ...quick,
      mediaReader: async (name) => {
        if (name === "gone.png") return null;
        if (name === "huge.png") return new Uint8Array(10 * 1024 * 1024 + 1);
        if (name === "empty.png") return new Uint8Array(0);
        return content(name);
      },
    });
    expect(result).toMatchObject({ mediaImported: 1, mediaSkipped: 5, mediaFailed: 0 });
    expect(stats.uploads).toBe(1);
  });

  it("fails the import when an upload keeps throwing", async () => {
    const { client, tables } = fakeSupabase((path) => {
      if (path === pathOf("img2.png")) throw new TypeError("fetch failed");
      return { error: null };
    });
    await expect(
      importAnkiPackage(client, "user-1", packageWith(files(5)), { ...quick, mediaUploadConcurrency: 2 }),
    ).rejects.toThrow("fetch failed");
    expect(tables.cards).toBeUndefined();
  });

  it("rides out an outage that outlasts a file's first tries", async () => {
    // Every upload fails for the first 8 tries overall, as when the network
    // drops for a few seconds with 16 uploads in flight.
    let calls = 0;
    const { client, tables, stats } = fakeSupabase(() => {
      calls += 1;
      return calls <= 8 ? { error: { message: "fetch failed" } } : { error: null };
    });
    const result = await importAnkiPackage(client, "user-1", packageWith(files(6)), {
      ...quick,
      mediaUploadConcurrency: 1,
    });
    expect(result).toMatchObject({ mediaImported: 6, mediaSkipped: 0, mediaFailed: 0 });
    expect(tables.cards!.every((row) => String(row.front).includes("![image]("))).toBe(true);
    expect(stats.removes).toBe(0);
  });

  it("gives a file that failed its first tries another round once the rest are done", async () => {
    // img1 fails all six tries of its first round, then goes through.
    const { client, tables } = fakeSupabase((path, attempt) =>
      path === pathOf("img1.png") && attempt <= 6
        ? { error: { status: 503, message: "Service unavailable" } }
        : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), quick);
    expect(result).toMatchObject({ mediaImported: 3, mediaFailed: 0 });
    expect(tables.cards!.map((row) => row.front)[1]).toBe(`Card 1 ![image](${urlOf("img1.png")})`);
  });

  it("keeps a file that landed in an earlier round when the later round finds it there", async () => {
    // Round one: the file is stored but every reply is lost. Round two: "already exists".
    const { client, tables } = fakeSupabase((path, attempt) => {
      if (path !== pathOf("img0.png")) return { error: null };
      return attempt <= 6 ? { error: { message: "fetch failed" } } : EXISTS;
    });
    const result = await importAnkiPackage(client, "user-1", packageWith(files(2)), quick);
    expect(result).toMatchObject({ mediaImported: 2, mediaFailed: 0 });
    expect(tables.cards!.map((row) => row.front)[0]).toBe(`Card 0 ![image](${urlOf("img0.png")})`);
  });

  it("reports a file that never uploads as failed, apart from skipped ones, and removes nothing", async () => {
    const { client, tables, stats, index } = fakeSupabase((path) =>
      path === pathOf("img2.png") ? { error: { message: "fetch failed" } } : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith([...files(3), "clip.mov"]), quick);
    expect(result).toMatchObject({ mediaImported: 2, mediaSkipped: 1, mediaFailed: 1, cardsImported: 4 });
    // Two files in one try each, the failing one in three rounds of six tries.
    expect(stats.uploads).toBe(2 + 18);
    expect(tables.cards!.map((row) => row.front)[2]).toBe("Card 2");
    expect(stats.removes).toBe(0);
    expect(index.map((row) => row.key)).not.toContain(keyOf("img2.png"));
  });

  it("writes media progress on a timer, not once per file", async () => {
    const { client } = fakeSupabase();
    const mediaReports: number[] = [];
    await importAnkiPackage(client, "user-1", packageWith(files(200)), {
      ...quick,
      onProgress: (progress, phase) => {
        if (phase === "media") mediaReports.push(progress);
      },
    });
    // 200 files finish well inside one reporting interval.
    expect(mediaReports.length).toBeLessThanOrEqual(1);
  });
});

describe("storing each distinct file once", () => {
  it("stores the same bytes once when two filenames carry them", async () => {
    const { client, tables, stats, objects } = fakeSupabase();
    const result = await importAnkiPackage(client, "user-1", packageWith(["a.png", "copy-of-a.png", "b.png"]), {
      ...quick,
      mediaReader: async (name) => content(name === "copy-of-a.png" ? "a.png" : name),
    });
    expect(result).toMatchObject({ mediaImported: 3, mediaReused: 0 });
    expect(stats.uploads).toBe(2);
    expect(objects.size).toBe(2);
    const fronts = tables.cards!.map((row) => row.front);
    expect(fronts[0]).toBe(`Card 0 ![image](${urlOf("a.png")})`);
    expect(fronts[1]).toBe(`Card 1 ![image](${urlOf("a.png")})`);
  });

  it("keeps files with the same bytes but different types apart", async () => {
    const { client, objects } = fakeSupabase();
    await importAnkiPackage(client, "user-1", packageWith(["a.png", "a.gif"]), {
      ...quick,
      mediaReader: async () => content("a.png"),
    });
    expect([...objects].sort()).toEqual(
      [`user-1/anki/sha256/${keyOf("a.gif", "a.png")}`, pathOf("a.png")].sort(),
    );
  });

  it("uploads nothing when the same package is imported again", async () => {
    const fake = fakeSupabase();
    await importAnkiPackage(fake.client, "user-1", packageWith(files(25)), quick);
    expect(fake.stats.uploads).toBe(25);

    const again = await importAnkiPackage(fake.client, "user-1", packageWith(files(25)), quick);
    expect(again).toMatchObject({ mediaImported: 25, mediaReused: 25, mediaSkipped: 0, mediaFailed: 0 });
    expect(fake.stats.uploads).toBe(25);
    expect(fake.objects.size).toBe(25);
    const fronts = fake.tables.cards!.map((row) => row.front);
    expect(fronts.slice(25)).toEqual(fronts.slice(0, 25));
  });

  it("uploads only the files a newer version of a deck added or changed", async () => {
    const fake = fakeSupabase();
    await importAnkiPackage(fake.client, "user-1", packageWith(files(20)), quick);
    const newer = await importAnkiPackage(fake.client, "user-1", packageWith([...files(20), "added.png"]), {
      ...quick,
      mediaReader: async (name) => content(name === "img3.png" ? "img3 redrawn" : name),
    });
    expect(newer).toMatchObject({ mediaImported: 21, mediaReused: 19 });
    expect(fake.stats.uploads).toBe(20 + 2);
  });

  it("does not reuse another user's copy", async () => {
    const fake = fakeSupabase();
    await importAnkiPackage(fake.client, "user-1", packageWith(files(4)), quick);
    const other = await importAnkiPackage(fake.client, "user-2", packageWith(files(4)), quick);
    expect(other).toMatchObject({ mediaImported: 4, mediaReused: 0 });
    expect(fake.stats.uploads).toBe(8);
    expect([...fake.objects].filter((path) => path.startsWith("user-2/"))).toHaveLength(4);
  });

  it("points at the shared copy without uploading when the file is in the shared pool", async () => {
    const fake = fakeSupabase();
    fake.index.push({ owner: null, key: keyOf("img0.png"), size: 20 });
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(2)), quick);
    expect(result).toMatchObject({ mediaImported: 2, mediaReused: 1 });
    expect(fake.stats.uploads).toBe(1);
    const fronts = fake.tables.cards!.map((row) => row.front);
    expect(fronts[0]).toBe(`Card 0 ![image](https://cdn.test/card-media/shared/${keyOf("img0.png")})`);
    expect(fronts[1]).toBe(`Card 1 ![image](${urlOf("img1.png")})`);
  });

  it("prefers the shared copy when the user also has their own", async () => {
    const fake = fakeSupabase();
    fake.index.push({ owner: "user-1", key: keyOf("img0.png"), size: 20 });
    fake.index.push({ owner: null, key: keyOf("img0.png"), size: 20 });
    await importAnkiPackage(fake.client, "user-1", packageWith(files(1)), quick);
    expect(fake.tables.cards![0]!.front).toBe(
      `Card 0 ![image](https://cdn.test/card-media/shared/${keyOf("img0.png")})`,
    );
  });

  it("still imports every file when the index cannot be read", async () => {
    const fake = fakeSupabase(undefined, { indexDown: true });
    files(2).forEach((name) => fake.objects.add(pathOf(name)));
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(5)), quick);
    expect(result).toMatchObject({ mediaImported: 5, mediaFailed: 0, mediaSkipped: 0 });
    expect(fake.stats.uploads).toBe(5);
  });

  it("uses a separate client for the index when given one", async () => {
    const asUser = fakeSupabase(undefined, { indexDown: true });
    const asServer = fakeSupabase();
    asServer.index.push({ owner: "user-1", key: keyOf("img0.png"), size: 20 });
    const result = await importAnkiPackage(asUser.client, "user-1", packageWith(files(3)), {
      ...quick,
      mediaIndex: asServer.client,
    });
    expect(result).toMatchObject({ mediaImported: 3, mediaReused: 1 });
    expect(asUser.stats.uploads).toBe(2);
    expect(asServer.index).toHaveLength(3);
  });
});

describe("media a slim package left out", () => {
  const absent = (missing: string[]) => async (name: string) => (missing.includes(name) ? null : content(name));

  it("links a left-out file the user already has, and one from the shared pool", async () => {
    const fake = fakeSupabase();
    fake.index.push({ owner: "user-1", key: keyOf("img0.png"), size: 20 });
    fake.index.push({ owner: null, key: keyOf("img1.png"), size: 20 });
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(3)), {
      ...quick,
      mediaReader: absent(["img0.png", "img1.png"]),
      clientMediaKeys: new Map([
        ["img0.png", keyOf("img0.png")],
        ["img1.png", keyOf("img1.png")],
      ]),
    });
    expect(result).toMatchObject({ mediaImported: 3, mediaReused: 2, mediaSkipped: 0, mediaFailed: 0 });
    expect(fake.stats.uploads).toBe(1);
    const fronts = fake.tables.cards!.map((row) => row.front);
    expect(fronts[0]).toBe(`Card 0 ![image](${urlOf("img0.png")})`);
    expect(fronts[1]).toBe(`Card 1 ![image](https://cdn.test/card-media/shared/${keyOf("img1.png")})`);
  });

  it("counts a left-out file the server does not have as failed and drops its reference", async () => {
    const fake = fakeSupabase();
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(2)), {
      ...quick,
      mediaReader: absent(["img0.png"]),
      clientMediaKeys: new Map([["img0.png", keyOf("img0.png")]]),
    });
    expect(result).toMatchObject({ mediaImported: 1, mediaFailed: 1, mediaSkipped: 0 });
    expect(fake.tables.cards![0]!.front).toBe("Card 0");
  });

  it("never links a key to another user's file", async () => {
    const fake = fakeSupabase();
    fake.index.push({ owner: "user-2", key: keyOf("img0.png"), size: 20 });
    fake.objects.add(`user-2/anki/sha256/${keyOf("img0.png")}`);
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(1)), {
      ...quick,
      mediaReader: absent(["img0.png"]),
      clientMediaKeys: new Map([["img0.png", keyOf("img0.png")]]),
    });
    expect(result).toMatchObject({ mediaImported: 0, mediaFailed: 1 });
    expect(JSON.stringify(fake.tables.cards)).not.toContain("user-2");
  });

  it("hashes the bytes itself when the package does carry the file, whatever key the client gave", async () => {
    const fake = fakeSupabase();
    fake.index.push({ owner: null, key: keyOf("img1.png"), size: 20 });
    await importAnkiPackage(fake.client, "user-1", packageWith(files(1)), {
      ...quick,
      clientMediaKeys: new Map([["img0.png", keyOf("img1.png")]]),
    });
    expect(fake.tables.cards![0]!.front).toBe(`Card 0 ![image](${urlOf("img0.png")})`);
  });

  it("ignores a key whose type differs from the filename's", async () => {
    const fake = fakeSupabase();
    const gifKey = keyOf("img0.gif", "img0.png");
    fake.index.push({ owner: "user-1", key: gifKey, size: 20 });
    const result = await importAnkiPackage(fake.client, "user-1", packageWith(files(1)), {
      ...quick,
      mediaReader: absent(["img0.png"]),
      clientMediaKeys: new Map([["img0.png", gifKey]]),
    });
    expect(result).toMatchObject({ mediaImported: 0, mediaSkipped: 1 });
  });
});
