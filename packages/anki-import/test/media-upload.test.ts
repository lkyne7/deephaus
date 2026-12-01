import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import type { ImportedCard, ParsedApkg } from "../../apkg/src/importer.js";
import { importAnkiPackage } from "../src/index.js";

const tick = (ms = 1) => new Promise((resolve) => setTimeout(resolve, ms));

type UploadOutcome = { error: null | { status?: number; statusCode?: string; message: string } };

/** A Supabase stand-in that records uploads, how many ran at once, and inserted rows. */
function fakeSupabase(upload: (path: string, attempt: number) => Promise<UploadOutcome> | UploadOutcome) {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const attempts = new Map<string, number>();
  let nextId = 0;
  let running = 0;
  const stats = { maxRunning: 0, uploads: 0 };
  const removed: string[] = [];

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
          return await upload(path, attempt);
        } finally {
          running -= 1;
        }
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/${path.split("-").pop()}` } }),
      async remove(paths: string[]) {
        removed.push(...paths);
        return { data: paths.map((name) => ({ name })), error: null };
      },
    }),
  };

  return { client: { from, storage } as unknown as SupabaseClient, tables, stats, removed, attempts };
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

const bytes = async () => new Uint8Array([1, 2, 3]);
const files = (count: number) => Array.from({ length: count }, (_, i) => `img${i}.png`);

describe("uploading a package's media", () => {
  it("uploads several files at once and points every card at its own file", async () => {
    const { client, tables, stats } = fakeSupabase(() => ({ error: null }));
    const result = await importAnkiPackage(client, "user-1", packageWith(files(40)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadConcurrency: 8,
    });

    expect(result.mediaImported).toBe(40);
    expect(result.mediaSkipped).toBe(0);
    expect(stats.maxRunning).toBe(8);
    const fronts = tables.cards!.map((row) => row.front);
    expect(fronts).toEqual(files(40).map((name, i) => `Card ${i} ![image](https://cdn.test/${name})`));
  });

  it("never runs more uploads than the limit", async () => {
    const { client, stats } = fakeSupabase(() => ({ error: null }));
    await importAnkiPackage(client, "user-1", packageWith(files(10)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadConcurrency: 1,
    });
    expect(stats.maxRunning).toBe(1);
    expect(stats.uploads).toBe(10);
  });

  it("tries again after a passing failure and keeps the file", async () => {
    const { client, stats } = fakeSupabase((_path, attempt) =>
      attempt === 1 ? { error: { status: 503, message: "Service unavailable" } } : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadRetryMs: 1,
    });
    expect(result.mediaImported).toBe(3);
    expect(result.mediaFailed).toBe(0);
    expect(stats.uploads).toBe(6);
  });

  it("counts a retry that finds the file already there as uploaded", async () => {
    const { client } = fakeSupabase((_path, attempt) =>
      attempt === 1
        ? { error: { status: 500, message: "Timed out" } }
        : { error: { status: 400, statusCode: "409", message: "The resource already exists" } },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(2)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadRetryMs: 1,
    });
    expect(result.mediaImported).toBe(2);
  });

  it("skips a file the bucket rejects without trying again, and drops its reference", async () => {
    const { client, tables, stats } = fakeSupabase((path) =>
      path.endsWith("img1.png")
        ? { error: { status: 400, statusCode: "413", message: "The object exceeded the maximum allowed size" } }
        : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), {
      mediaReader: bytes,
      importScheduling: false,
    });
    expect(result.mediaImported).toBe(2);
    expect(result.mediaSkipped).toBe(1);
    expect(result.mediaFailed).toBe(0);
    expect(stats.uploads).toBe(3);
    expect(tables.cards!.map((row) => row.front)[1]).toBe("Card 1");
  });

  it("skips files that are missing from the package or not a supported type", async () => {
    const { client, stats } = fakeSupabase(() => ({ error: null }));
    const result = await importAnkiPackage(client, "user-1", packageWith(["gone.png", "clip.mov", "ok.png"]), {
      mediaReader: async (name) => (name === "gone.png" ? null : new Uint8Array([1])),
      importScheduling: false,
    });
    expect(result.mediaImported).toBe(1);
    expect(result.mediaSkipped).toBe(2);
    expect(stats.uploads).toBe(1);
  });

  it("fails the import when an upload keeps throwing", async () => {
    const { client, tables } = fakeSupabase((path) => {
      if (path.endsWith("img2.png")) throw new TypeError("fetch failed");
      return { error: null };
    });
    await expect(
      importAnkiPackage(client, "user-1", packageWith(files(5)), {
        mediaReader: bytes,
        importScheduling: false,
        mediaUploadConcurrency: 2,
        mediaUploadRetryMs: 1,
      }),
    ).rejects.toThrow("fetch failed");
    expect(tables.cards).toBeUndefined();
  });

  it("rides out an outage that outlasts a file's first tries", async () => {
    // Every upload fails for the first 8 tries overall, as when the network
    // drops for a few seconds with 16 uploads in flight.
    let calls = 0;
    const { client, tables, removed } = fakeSupabase(() => {
      calls += 1;
      return calls <= 8 ? { error: { message: "fetch failed" } } : { error: null };
    });
    const result = await importAnkiPackage(client, "user-1", packageWith(files(6)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadConcurrency: 1,
      mediaUploadRetryMs: 1,
    });
    expect(result).toMatchObject({ mediaImported: 6, mediaSkipped: 0, mediaFailed: 0 });
    expect(tables.cards!.every((row) => String(row.front).includes("![image]("))).toBe(true);
    expect(removed).toEqual([]);
  });

  it("gives a file that failed its first tries another round once the rest are done", async () => {
    // img1 fails all six tries of its first round, then goes through.
    const { client, tables, attempts } = fakeSupabase((path, attempt) =>
      path.endsWith("img1.png") && attempt <= 6 ? { error: { status: 503, message: "Service unavailable" } } : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith(files(3)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadRetryMs: 1,
    });
    expect(result).toMatchObject({ mediaImported: 3, mediaFailed: 0 });
    expect(tables.cards!.map((row) => row.front)[1]).toBe("Card 1 ![image](https://cdn.test/img1.png)");
    // The later round used the same storage path, not a second copy.
    expect([...attempts.keys()].filter((path) => path.endsWith("img1.png"))).toHaveLength(1);
  });

  it("keeps a file that landed in an earlier round when the later round finds it there", async () => {
    // Round one: the file is stored but every reply is lost. Round two: "already exists".
    const { client, tables } = fakeSupabase((path, attempt) => {
      if (!path.endsWith("img0.png")) return { error: null };
      return attempt <= 6
        ? { error: { message: "fetch failed" } }
        : { error: { status: 400, statusCode: "409", message: "The resource already exists" } };
    });
    const result = await importAnkiPackage(client, "user-1", packageWith(files(2)), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadRetryMs: 1,
    });
    expect(result).toMatchObject({ mediaImported: 2, mediaFailed: 0 });
    expect(tables.cards!.map((row) => row.front)[0]).toBe("Card 0 ![image](https://cdn.test/img0.png)");
  });

  it("reports a file that never uploads as failed, apart from skipped ones, and clears its leftover", async () => {
    const { client, tables, removed, stats } = fakeSupabase((path) =>
      path.endsWith("img2.png") ? { error: { message: "fetch failed" } } : { error: null },
    );
    const result = await importAnkiPackage(client, "user-1", packageWith([...files(3), "clip.mov"]), {
      mediaReader: bytes,
      importScheduling: false,
      mediaUploadRetryMs: 1,
    });
    expect(result).toMatchObject({ mediaImported: 2, mediaSkipped: 1, mediaFailed: 1, cardsImported: 4 });
    // Two files in one try each, the failing one in three rounds of six tries.
    expect(stats.uploads).toBe(2 + 18);
    expect(tables.cards!.map((row) => row.front)[2]).toBe("Card 2");
    expect(removed).toHaveLength(1);
    expect(removed[0]).toMatch(/^user-1\/anki\/.+-img2\.png$/);
  });

  it("writes media progress on a timer, not once per file", async () => {
    const { client } = fakeSupabase(() => ({ error: null }));
    const mediaReports: number[] = [];
    await importAnkiPackage(client, "user-1", packageWith(files(200)), {
      mediaReader: bytes,
      importScheduling: false,
      onProgress: (progress, phase) => {
        if (phase === "media") mediaReports.push(progress);
      },
    });
    // 200 files finish well inside one reporting interval.
    expect(mediaReports.length).toBeLessThanOrEqual(1);
  });
});
