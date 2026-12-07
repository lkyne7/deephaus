import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import type JSZipType from "jszip";
import { afterAll, describe, expect, it } from "vitest";
import {
  buildOcclusionCardFront,
  parseImageOcclusionData,
  type ImageOcclusionData,
  type OcclusionRect,
} from "../../packages/shared/src/image-occlusion";
import { writeApkgStream } from "../../packages/anki-export/src/build";
import type { ExportCardRow } from "../../packages/anki-export/src/data";
import { buildApkg } from "../../packages/apkg/src/builder";
import { parseApkg, parseApkgCollectionBytes } from "../../packages/apkg/src/importer";
import { importAnkiPackage } from "../../packages/anki-import/src/index";
import { ApkgArchive, loadCollectionBytes } from "../../apps/anki-worker/src/zip-reader";

// jszip is a dependency of the apkg package, not of the workspace root.
const JSZip = createRequire(new URL("../../packages/apkg/package.json", import.meta.url))("jszip") as typeof JSZipType;

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const IMAGE = "https://cdn.test/card-media/heart.png";
const DAY = 86_400_000;

const rect = (id: string, x: number, y: number, ord: number, extra: Partial<OcclusionRect> = {}): OcclusionRect => ({
  id, x, y, width: 0.1, height: 0.05, ord, enabled: true, ...extra,
});

const data: ImageOcclusionData = {
  imageUrl: IMAGE,
  rects: [
    rect("a", 0.2457, 0.3627, 1, { width: 0.1672, height: 0.0482 }),
    rect("b", 0.5, 0.1, 2),
    rect("c", 0.5, 0.3, 2),
    rect("d", 0.7, 0.7, 3, { enabled: false }),
  ],
};

const review = (clozeOrd: number, days: number) => ({
  clozeOrd,
  due: new Date(Date.now() + days * DAY).toISOString(),
  stability: days * 2,
  difficulty: 5,
  scheduledDays: days,
  reps: 2,
  lapses: 0,
  state: 2,
  suspended: false,
});

const dir = await mkdtemp(join(tmpdir(), "anki-io-import-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Just enough of the Supabase client for importAnkiPackage, recording every insert. */
function fakeSupabase() {
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  const uploads: string[] = [];
  let nextId = 0;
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
      upload: async (path: string) => {
        uploads.push(path);
        return { data: { path }, error: null };
      },
      getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn.test/card-media/${path}` } }),
    }),
  };
  return { client: { from, storage } as unknown as SupabaseClient, tables, uploads };
}

async function exportOcclusionDeck(): Promise<string> {
  const cards: ExportCardRow[] = [
    { id: "1", type: "basic", front: "Q", back: "A", cloze_text: null, extra: null, tags: [] },
    {
      id: "2",
      type: "image-occlusion",
      front: buildOcclusionCardFront(IMAGE, "Heart"),
      back: "Remember the valves",
      cloze_text: null,
      extra: null,
      occlusion_data: data,
      tags: ["anatomy"],
    },
  ];
  const outputPath = join(dir, "export.apkg");
  await writeApkgStream({
    deckName: "Anatomy",
    cards,
    progress: [undefined, { reviews: [review(1, 3), review(2, 9)], logs: [] }],
    outputPath,
    fetchMedia: async (url) => (url === IMAGE ? PNG : null),
  });
  return outputPath;
}

describe("importing Anki Image Occlusion notes", () => {
  it("parses a DeepHaus export back into an image-occlusion card with its masks and schedule", async () => {
    const parsed = await parseApkg(await readFile(await exportOcclusionDeck()));

    expect(parsed.stats).toMatchObject({ noteCount: 2, cardCount: 2, occlusionNoteCount: 1, occlusionShapesSkipped: 0 });
    const cards = parsed.decks[0]!.cards;
    expect(cards.map((c) => c.type)).toEqual(["basic", "image-occlusion"]);

    const io = cards[1]!;
    expect(io).toMatchObject({ front: "Heart", back: "Remember the valves", clozeText: null, tags: ["anatomy"] });
    expect(io.occlusion?.mode).toBe("hide-all");
    expect(io.occlusion?.imageFilename).toMatch(/\.png$/);
    expect(parsed.media.get(io.occlusion!.imageFilename)).toEqual(PNG);
    // The disabled C3 region was never exported; the rest keep their groups and positions.
    expect(io.occlusion?.rects.map((r) => [r.ord, r.x, r.y, r.width, r.height])).toEqual([
      [1, 0.2457, 0.3627, 0.1672, 0.0482],
      [2, 0.5, 0.1, 0.1, 0.05],
      [2, 0.5, 0.3, 0.1, 0.05],
    ]);
    // Each group keeps its own schedule: Anki card ord N is group N + 1.
    expect(io.reviews.map((r) => [r.clozeOrd, r.fields.scheduled_days])).toEqual([[1, 3], [2, 9]]);
  });

  it("reads the same notes through the worker's streaming archive", async () => {
    const archive = await ApkgArchive.open(await exportOcclusionDeck());
    const collection = await loadCollectionBytes(archive).finally(() => archive.close());
    const parsed = await parseApkgCollectionBytes(collection);
    expect(parsed.decks[0]!.cards[1]).toMatchObject({ type: "image-occlusion", occlusion: { mode: "hide-all" } });
  });

  it("writes image-occlusion rows with the hosted image, masks and per-group reviews", async () => {
    const parsed = await parseApkg(await readFile(await exportOcclusionDeck()));
    const supabase = fakeSupabase();
    const result = await importAnkiPackage(supabase.client, "user-1", parsed);

    expect(result).toMatchObject({
      cardsImported: 2,
      scheduledImported: 2,
      mediaImported: 1,
      occlusionCardsImported: 1,
      occlusionCardsSkipped: 0,
      occlusionShapesSkipped: 0,
    });
    const row = supabase.tables.cards!.find((c) => c.type === "image-occlusion")!;
    const hosted = `https://cdn.test/card-media/${supabase.uploads[0]}`;
    expect(row.front).toBe(buildOcclusionCardFront(hosted, "Heart"));
    expect(row.back).toBe("Remember the valves");
    expect(row.cloze_text).toBeNull();

    const stored = parseImageOcclusionData(row.occlusion_data);
    expect(stored).not.toBeNull();
    expect(stored!.imageUrl).toBe(hosted);
    expect(stored!.mode).toBe("hide-all");
    expect(stored!.rects.map((r) => r.ord)).toEqual([1, 2, 2]);

    const reviews = supabase.tables.card_reviews!.filter((r) => r.card_id === row.id);
    expect(reviews.map((r) => [r.cloze_ord, r.scheduled_days])).toEqual([[1, 3], [2, 9]]);
  });

  it("reads Anki-made shapes: percentages, ellipses, hide-one, groups up to C99, and skips groups above it", async () => {
    const occlusion =
      "{{c1::image-occlusion:rect:left=10:top=20:width=30:height=5}}<br>" +
      "{{c2::image-occlusion:ellipse:left=.1:top=.6:rx=.05:ry=.02}}<br>" +
      "{{c10::image-occlusion:rect:left=.5:top=.5:width=.1:height=.1}}<br>" +
      "{{c100::image-occlusion:rect:left=.3:top=.3:width=.1:height=.1}}<br>";
    const pkg = await buildApkg({
      deckName: "Anki IO",
      cards: [
        { type: "image-occlusion", image: `![image](${IMAGE})`, occlusion, header: "Bones", tags: [] },
      ],
      progress: [{ reviews: [review(2, 4), review(10, 6), review(100, 8)], logs: [] }],
      fetchMedia: async (url) => (url === IMAGE ? PNG : null),
    });
    const parsed = await parseApkg(pkg.bytes);
    expect(parsed.stats).toMatchObject({ occlusionNoteCount: 1, occlusionShapesSkipped: 1 });

    const card = parsed.decks[0]!.cards[0]!;
    expect(card.type).toBe("image-occlusion");
    expect(card.front).toBe("Bones");
    expect(card.occlusion?.mode).toBe("hide-one");
    expect(card.occlusion?.rects.map((r) => [r.ord, r.x, r.y, r.width])).toEqual([
      [1, 0.1, 0.2, 0.3],
      [2, 0.1, 0.6, 0.1],
      [10, 0.5, 0.5, 0.1],
    ]);
    // C100's schedule has nowhere to go and is dropped with its shape.
    expect(card.reviews.map((r) => r.clozeOrd)).toEqual([2, 10]);

    const supabase = fakeSupabase();
    const result = await importAnkiPackage(supabase.client, "user-1", parsed);
    expect(result).toMatchObject({ cardsImported: 1, occlusionCardsImported: 1, occlusionShapesSkipped: 1 });
    expect(supabase.tables.card_reviews!.map((r) => r.cloze_ord)).toEqual([2, 10]);
  });

  it("recognises occlusion shapes on a note type that is not marked as Image Occlusion", async () => {
    const pkg = await buildApkg({
      deckName: "Plain cloze",
      cards: [
        {
          type: "cloze",
          clozeText: "{{c1::image-occlusion:rect:left=.2:top=.2:width=.1:height=.1:oi=1}}",
          extra: `![image](${IMAGE})`,
          tags: [],
        },
      ],
      fetchMedia: async (url) => (url === IMAGE ? PNG : null),
    });
    const parsed = await parseApkg(pkg.bytes);
    const card = parsed.decks[0]!.cards[0]!;
    expect(card.type).toBe("image-occlusion");
    expect(card.clozeText).toBeNull();
    expect(card.occlusion?.rects).toHaveLength(1);
    expect(parsed.media.has(card.occlusion!.imageFilename)).toBe(true);
  });

  it("leaves out occlusion notes whose image is missing, and counts them", async () => {
    const shape = "{{c1::image-occlusion:rect:left=.2:top=.2:width=.1:height=.1}}";
    const pkg = await buildApkg({
      deckName: "No image",
      cards: [
        { type: "basic", front: "Q", back: "A", tags: [] },
        { type: "image-occlusion", image: `![image](${IMAGE})`, occlusion: shape, tags: [] },
        // No image at all in the note.
        { type: "image-occlusion", image: "<b>no picture</b>", occlusion: shape, tags: [] },
      ],
      fetchMedia: async (url) => (url === IMAGE ? PNG : null),
    });
    // Drop the bundled file, as a package with broken media would.
    const zip = await JSZip.loadAsync(pkg.bytes);
    zip.file("media", "{}");
    const parsed = await parseApkg(await zip.generateAsync({ type: "uint8array" }));
    expect(parsed.stats).toMatchObject({ occlusionNoteCount: 1, occlusionNotesSkipped: 1 });
    const supabase = fakeSupabase();
    const result = await importAnkiPackage(supabase.client, "user-1", parsed);
    expect(result).toMatchObject({ cardsImported: 1, occlusionCardsImported: 0, occlusionCardsSkipped: 2 });
    expect(supabase.tables.cards!.map((c) => c.type)).toEqual(["basic"]);
  });
});
