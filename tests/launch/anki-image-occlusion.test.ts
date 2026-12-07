import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  assignOcclusionOrdinals,
  occlusionFromAnkiCloze,
  occlusionToAnkiCloze,
  type ImageOcclusionData,
  type OcclusionRect,
} from "../../packages/shared/src/image-occlusion";
import { writeApkgStream } from "../../packages/anki-export/src/build";
import type { ExportCardRow } from "../../packages/anki-export/src/data";
import { getSql } from "../../packages/apkg/src/sql";
import { ApkgArchive, loadCollectionBytes } from "../../apps/anki-worker/src/zip-reader";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const IMAGE = "https://cdn.test/card-media/heart.png";

const rect = (id: string, x: number, y: number, ord?: number, extra: Partial<OcclusionRect> = {}): OcclusionRect => ({
  id, x, y, width: 0.1, height: 0.05, ord, enabled: true, ...extra,
});

const data: ImageOcclusionData = {
  imageUrl: IMAGE,
  rects: [
    rect("a", 0.2457, 0.3627, 1, { width: 0.1672, height: 0.0482, label: "Aorta" }),
    rect("b", 0.5, 0.1, 2),
    rect("c", 0.5, 0.3, 2),
    rect("d", 0.7, 0.7, 3, { enabled: false }),
  ],
};

const dir = await mkdtemp(join(tmpdir(), "anki-io-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("Anki image occlusion format", () => {
  it("writes Anki's rect shapes in fractions, grouping shared ords and skipping disabled regions", () => {
    expect(occlusionToAnkiCloze(data)).toBe(
      "{{c1::image-occlusion:rect:left=.2457:top=.3627:width=.1672:height=.0482:oi=1}}<br>" +
        "{{c2::image-occlusion:rect:left=.5:top=.1:width=.1:height=.05:oi=1}}<br>" +
        "{{c2::image-occlusion:rect:left=.5:top=.3:width=.1:height=.05:oi=1}}<br>",
    );
    expect(occlusionToAnkiCloze({ ...data, mode: "hide-one" })).not.toContain("oi=1");
  });

  it("reads Anki's shapes back, including old percentage values and ellipses", () => {
    const parsed = occlusionFromAnkiCloze(occlusionToAnkiCloze(data));
    expect(parsed.mode).toBe("hide-all");
    expect(parsed.rects.map((r) => [r.ord, r.x, r.y])).toEqual([[1, 0.2457, 0.3627], [2, 0.5, 0.1], [2, 0.5, 0.3]]);

    const legacy = occlusionFromAnkiCloze(
      "{{c1::image-occlusion:rect:left=10:top=20:width=30:height=5}}<br>{{c3::image-occlusion:ellipse:left=.1:top=.2:rx=.05:ry=.02}}",
    );
    expect(legacy.mode).toBe("hide-one");
    expect(legacy.rects[0]).toMatchObject({ x: 0.1, y: 0.2, width: 0.3, ord: 1 });
    expect(legacy.rects[1]).toMatchObject({ x: 0.1, y: 0.2, width: 0.1, ord: 3 });
  });

  it("gives each region its own group up to 99, then shares groups in reading order", () => {
    const grid = (n: number) => Array.from({ length: n }, (_, i) => rect(`r${i}`, i % 2 ? 0.7 : 0.1, 0.005 + Math.floor(i / 2) * 0.0075));
    expect(assignOcclusionOrdinals(grid(26)).map((r) => r.ord)).toEqual(Array.from({ length: 26 }, (_, i) => i + 1));
    const assigned = assignOcclusionOrdinals(grid(130));
    expect(assigned).toHaveLength(130);
    const ords = assigned.map((r) => r.ord!);
    expect(new Set(ords).size).toBe(99);
    expect(ords).toEqual([...ords].sort((a, b) => a - b));
    expect(assignOcclusionOrdinals(grid(5)).map((r) => r.ord)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("image occlusion in .apkg exports", () => {
  it("exports an Image Occlusion note Anki recognises, with the image bundled", async () => {
    const cards: ExportCardRow[] = [
      { id: "1", type: "basic", front: "Q", back: "A", cloze_text: null, extra: null, tags: [] },
      {
        id: "2",
        type: "image-occlusion",
        front: `Heart\n\n![image](${IMAGE})`,
        back: "Remember the valves",
        cloze_text: null,
        extra: null,
        occlusion_data: data,
        tags: ["anatomy"],
      },
      { id: "3", type: "image-occlusion", front: null, back: null, cloze_text: null, extra: null, occlusion_data: null, tags: [] },
    ];
    const outputPath = join(dir, "io.apkg");
    const result = await writeApkgStream({
      deckName: "Anatomy",
      cards,
      progress: [undefined, { reviews: [{ clozeOrd: 2, due: new Date(Date.now() + 86_400_000).toISOString(), stability: 4, difficulty: 5, scheduledDays: 2, reps: 1, lapses: 0, state: 2, suspended: false }], logs: [] }],
      outputPath,
      fetchMedia: async (url) => (url === IMAGE ? PNG : null),
    });
    // The basic card and both groups (c1, c2) of the occlusion note; the empty occlusion card is skipped.
    expect(result).toMatchObject({ cardCount: 2, skipped: 1, mediaBundled: 1, scheduledExported: 1 });

    const archive = await ApkgArchive.open(outputPath);
    const collection = await loadCollectionBytes(archive).finally(() => archive.close());
    const SQL = await getSql();
    const db = new SQL.Database(collection);
    try {
      const [[ntid, name]] = db.exec("select id, name from notetypes where name = 'Image Occlusion'")[0]!.values;
      expect(name).toBe("Image Occlusion");
      const fields = db.exec(`select name from fields where ntid = ${ntid} order by ord`)[0]!.values.flat();
      expect(fields).toEqual(["Occlusion", "Image", "Header", "Back Extra", "Comments"]);
      const [[qfmt]] = db.exec(`select config from templates where ntid = ${ntid}`)[0]!.values;
      expect(new TextDecoder().decode(qfmt as Uint8Array)).toContain("anki.imageOcclusion.setup()");

      const [[flds, tags]] = db.exec(`select flds, tags from notes where mid = ${ntid}`)[0]!.values;
      const [occlusion, image, header, backExtra] = String(flds).split("\x1f");
      expect(occlusion).toBe(occlusionToAnkiCloze(data));
      expect(image).toBe('<img src="deephaus-0001.png" alt="image">');
      expect(header).toBe("Heart");
      expect(backExtra).toBe("Remember the valves");
      expect(String(tags).trim()).toBe("anatomy");

      const ords = db.exec(`select c.ord, c.ivl from cards c join notes n on n.id = c.nid where n.mid = ${ntid} order by c.ord`)[0]!.values;
      expect(ords.map(([ord]) => ord)).toEqual([0, 1]);
      // Group C2's schedule lands on card ord 1.
      expect(ords[1]![1]).toBe(2);

      // The notetype carries Anki's image-occlusion stock kind (6) in its protobuf config (field 9).
      const [[config]] = db.exec(`select config from notetypes where id = ${ntid}`)[0]!.values;
      const bytes = config as Uint8Array;
      const stockKind = [...bytes.keys()].some((i) => bytes[i] === (9 << 3) && bytes[i + 1] === 6);
      expect(stockKind).toBe(true);
    } finally {
      db.close();
    }
  });
});
