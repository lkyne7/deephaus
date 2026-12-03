import http from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { fetchMediaBytes, writeApkgStream } from "../../packages/anki-export/src/build";
import type { ExportCardRow } from "../../packages/anki-export/src/data";
import { parseApkg } from "../../packages/apkg/src/importer";
import { ApkgArchive, loadCollectionBytes } from "../../apps/anki-worker/src/zip-reader";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
const MEDIA: Record<string, Uint8Array | null> = {
  "https://cdn.test/card-media/a.png": PNG,
  "https://cdn.test/card-media/noext": JPG,
  "https://cdn.test/card-media/missing.png": null,
};

const cards: ExportCardRow[] = [
  { id: "1", type: "basic", front: 'One <img src="https://cdn.test/card-media/a.png">', back: "Back one", cloze_text: null, extra: null, tags: ["t"] },
  { id: "2", type: "cloze", front: null, back: null, cloze_text: "Two {{c1::x}} ![pic](https://cdn.test/card-media/noext)", extra: '<img src="https://cdn.test/card-media/a.png">', tags: [] },
  { id: "3", type: "basic", front: 'Three <img src="https://cdn.test/card-media/missing.png">', back: "Back three", cloze_text: null, extra: null, tags: [] },
  // Nothing on either side, so there is no card to export.
  { id: "4", type: "basic", front: "", back: "", cloze_text: null, extra: null, tags: [] },
];

const fetchMedia = async (url: string) => MEDIA[url] ?? null;

const dir = await mkdtemp(join(tmpdir(), "anki-export-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("writeApkgStream", () => {
  it("streams media into a package our importer and the worker's reader both accept", async () => {
    const outputPath = join(dir, "stream.apkg");
    const events: string[] = [];
    const result = await writeApkgStream({
      deckName: "Streamed",
      cards,
      progress: [
        { reviews: [{ clozeOrd: 0, due: new Date(Date.now() + 86_400_000).toISOString(), stability: 5, difficulty: 5, scheduledDays: 3, reps: 2, lapses: 0, state: 2, suspended: false }], logs: [] },
      ],
      outputPath,
      fetchMedia,
      onProgress: ({ phase, done, total }) => { events.push(`${phase}:${done}/${total}`); },
    });

    expect(result).toMatchObject({ cardCount: 3, skipped: 1, mediaBundled: 2, mediaSkipped: 1, scheduledExported: 1 });
    expect(result.bytes).toBeGreaterThan(0);
    expect(events).toEqual(["media:1/3", "media:2/3", "media:3/3", "packaging:0/1", "packaging:1/1"]);

    const bytes = await readFile(outputPath);
    const parsed = await parseApkg(new Uint8Array(bytes), { fsrsParamCount: 21 });
    expect(parsed.stats.cardCount).toBe(3);
    expect([...parsed.media.keys()].sort()).toEqual(["deephaus-0001.png", "deephaus-0002.jpg"]);
    expect(parsed.media.get("deephaus-0002.jpg")).toEqual(JPG);
    const byFront = new Map(parsed.decks.flatMap((d) => d.cards).map((c) => [c.front ?? c.clozeText ?? "", c]));
    expect([...byFront.keys()].find((k) => k.startsWith("One"))).toContain("deephaus-0001.png");
    expect([...byFront.keys()].find((k) => k.startsWith("Two"))).toContain("deephaus-0002.jpg");
    // A failed download leaves the reference out rather than pointing at a missing file.
    expect([...byFront.keys()].find((k) => k.startsWith("Three"))).not.toContain("missing");
    expect(byFront.get([...byFront.keys()].find((k) => k.startsWith("One"))!)!.reviews[0].fields.state).toBe(2);

    const archive = await ApkgArchive.open(outputPath);
    try {
      const collection = await loadCollectionBytes(archive);
      expect(new TextDecoder().decode(collection.slice(0, 15))).toBe("SQLite format 3");
    } finally {
      archive.close();
    }
  });

  it("writes a plain package when nothing has media or progress", async () => {
    const outputPath = join(dir, "plain.apkg");
    const result = await writeApkgStream({
      deckName: "Plain",
      cards: [{ id: "1", type: "basic", front: "Q", back: "A", cloze_text: null, extra: null, tags: [] }],
      outputPath,
      fetchMedia: async () => null,
    });
    expect(result).toMatchObject({ cardCount: 1, mediaBundled: 0, mediaSkipped: 0 });
    const parsed = await parseApkg(new Uint8Array(await readFile(outputPath)), { fsrsParamCount: 21 });
    expect(parsed.stats.cardCount).toBe(1);
    expect(parsed.media.size).toBe(0);
  });
});

describe("fetchMediaBytes", () => {
  async function serve(handler: http.RequestListener) {
    const server = http.createServer(handler).listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as { port: number };
    return { base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
  }
  const image = Buffer.concat([Buffer.from(PNG), Buffer.alloc(512 * 1024, 7)]);
  // The test servers listen on loopback, which exports refuse by default.
  beforeEach(() => {
    process.env.ANKI_EXPORT_ALLOW_PRIVATE_MEDIA = "true";
  });
  afterEach(() => {
    delete process.env.ANKI_EXPORT_ALLOW_PRIVATE_MEDIA;
  });

  it("refuses card media on private addresses, directly or through a redirect", async () => {
    let calls = 0;
    const { base, close } = await serve((req, res) => {
      calls += 1;
      if (req.url === "/hop") {
        res.writeHead(302, { location: `${base}/img.png` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(image);
    });
    delete process.env.ANKI_EXPORT_ALLOW_PRIVATE_MEDIA;
    try {
      expect(await fetchMediaBytes(`${base}/img.png`)).toBeNull();
      expect(await fetchMediaBytes(base.replace("127.0.0.1", "localhost") + "/img.png")).toBeNull();
      expect(await fetchMediaBytes("http://169.254.169.254/latest/meta-data")).toBeNull();
      expect(calls).toBe(0);
    } finally {
      await close();
    }
  });

  it("keeps prefetched bodies intact when their responses are garbage-collected", async () => {
    // Node's fetch cancels an unlocked body once its Response is collected.
    // Forced full GCs are slow on shared CI runners, hence the 30 s budget.
    setFlagsFromString("--expose_gc");
    const gc = runInNewContext("gc") as () => void;
    const { base, close } = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "image/png", "content-length": image.length });
      setTimeout(() => res.end(image), 20);
    });
    const timer = setInterval(gc, 25);
    try {
      const outputPath = join(dir, "gc.apkg");
      const result = await writeApkgStream({
        deckName: "GC",
        cards: Array.from({ length: 30 }, (_, i) => ({
          id: String(i), type: "basic" as const, front: `C${i} <img src="${base}/img/${i}.png">`, back: "b", cloze_text: null, extra: null, tags: [],
        })),
        outputPath,
      });
      expect(result).toMatchObject({ mediaBundled: 30, mediaSkipped: 0 });
      const parsed = await parseApkg(new Uint8Array(await readFile(outputPath)), { fsrsParamCount: 21 });
      expect([...parsed.media.values()].every((bytes) => bytes.length === image.length)).toBe(true);
    } finally {
      clearInterval(timer);
      await close();
    }
  }, 30_000);

  it("retries a transient server error before giving up on an image", async () => {
    let calls = 0;
    const { base, close } = await serve((_req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(503);
        res.end("busy");
        return;
      }
      res.writeHead(200, { "content-type": "image/png" });
      res.end(image);
    });
    try {
      const bytes = await fetchMediaBytes(`${base}/img.png`);
      expect(bytes && Buffer.from(bytes).equals(image)).toBe(true);
      expect(calls).toBe(2);
    } finally {
      await close();
    }
  });

  it("retries a download that drops partway through", async () => {
    let calls = 0;
    const { base, close } = await serve((_req, res) => {
      calls += 1;
      res.writeHead(200, { "content-type": "image/png", "content-length": image.length });
      if (calls === 1) {
        // Send half the declared body, then drop the connection.
        res.write(image.subarray(0, image.length / 2), () => res.destroy());
        return;
      }
      res.end(image);
    });
    try {
      const bytes = await fetchMediaBytes(`${base}/img.png`);
      expect(bytes && Buffer.from(bytes).equals(image)).toBe(true);
      expect(calls).toBe(2);
    } finally {
      await close();
    }
  });

  it("skips an image that never downloads completely, without a truncated entry", async () => {
    const { base, close } = await serve((_req, res) => {
      res.writeHead(200, { "content-type": "image/png", "content-length": image.length });
      res.write(image.subarray(0, 1024), () => res.destroy());
    });
    try {
      const outputPath = join(dir, "truncated.apkg");
      const result = await writeApkgStream({
        deckName: "Truncated",
        cards: [{ id: "1", type: "basic", front: `Q <img src="${base}/broken.png">`, back: "A", cloze_text: null, extra: null, tags: [] }],
        outputPath,
      });
      expect(result).toMatchObject({ mediaBundled: 0, mediaSkipped: 1 });
      const parsed = await parseApkg(new Uint8Array(await readFile(outputPath)), { fsrsParamCount: 21 });
      expect(parsed.media.size).toBe(0);
      expect(parsed.decks[0].cards[0].front).not.toContain("broken");
    } finally {
      await close();
    }
  }, 30_000);
});
