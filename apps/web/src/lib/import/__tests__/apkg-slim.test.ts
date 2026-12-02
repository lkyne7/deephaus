import { createHash } from "node:crypto";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { ANKI_MEDIA_KEYS_ENTRY, parseAnkiMediaKeys } from "@deephaus/shared";
import { buildSlimPackage } from "@/lib/import/apkg-slim/slim-package";
import { readEntryData, readZipDirectory, inflateEntry } from "@/lib/import/apkg-slim/zip-directory";
import { buildZip, crc32, storedEntry } from "@/lib/import/apkg-slim/zip-writer";

const text = (value: string) => new TextEncoder().encode(value);
const keyFor = (bytes: Uint8Array, ext: string) => `${createHash("sha256").update(bytes).digest("hex")}.${ext}`;

/** Pseudo-random bytes that do not compress, like image data. */
function noise(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < length; i += 1) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

type MediaFile = { name: string; bytes: Uint8Array };

/** An older-format package: JSON manifest, media as plain zip members "0", "1", … */
async function legacyPackage(media: MediaFile[], options: { streamFiles?: boolean; deflateMedia?: boolean } = {}) {
  const zip = new JSZip();
  zip.file("collection.anki2", text("sqlite ".repeat(2000)), { compression: "DEFLATE" });
  zip.file("media", JSON.stringify(Object.fromEntries(media.map((file, i) => [String(i), file.name]))));
  media.forEach((file, i) =>
    zip.file(String(i), file.bytes, { compression: options.deflateMedia ? "DEFLATE" : "STORE" }),
  );
  const bytes = await zip.generateAsync({ type: "uint8array", streamFiles: options.streamFiles ?? false });
  return new File([bytes as BlobPart], "deck.apkg", { lastModified: 1_700_000_000_000 });
}

/** A zstd frame holding `bytes` as one raw block (what a newer package wraps each member in). */
function zstdRaw(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 255) throw new Error("test helper handles short inputs only");
  const blockHeader = (bytes.length << 3) | 1; // last block, raw
  return new Uint8Array([
    0x28, 0xb5, 0x2f, 0xfd, // magic
    0x20, // single segment, one-byte content size
    bytes.length,
    blockHeader & 0xff, (blockHeader >> 8) & 0xff, (blockHeader >> 16) & 0xff,
    ...bytes,
  ]);
}

/** A newer-format package: protobuf manifest and every member zstd-compressed. */
async function modernPackage(media: MediaFile[]) {
  const entries = media.flatMap((file) => {
    const name = text(file.name);
    return [0x0a, name.length + 2, 0x0a, name.length, ...name];
  });
  const zip = new JSZip();
  zip.file("collection.anki21b", zstdRaw(text("collection")));
  zip.file("media", zstdRaw(new Uint8Array(entries)));
  zip.file("meta", new Uint8Array([8, 3]));
  media.forEach((file, i) => zip.file(String(i), zstdRaw(file.bytes)));
  const bytes = await zip.generateAsync({ type: "uint8array" });
  return new File([bytes as BlobPart], "modern.apkg");
}

async function open(file: Blob) {
  return JSZip.loadAsync(await file.arrayBuffer());
}

const names = (zip: JSZip) => Object.keys(zip.files).sort();

describe("reading a zip's entries from a file", () => {
  it("lists stored and deflated entries and reads each one back", async () => {
    const media = [
      { name: "a.png", bytes: noise(5000, 1) },
      { name: "b.png", bytes: text("compressible ".repeat(500)) },
    ];
    const file = await legacyPackage(media, { deflateMedia: true });
    const entries = await readZipDirectory(file);
    expect(entries.map((entry) => entry.name).sort()).toEqual(["0", "1", "collection.anki2", "media"]);
    for (const [i, expected] of media.entries()) {
      const entry = entries.find((item) => item.name === String(i))!;
      const { data } = await readEntryData(file, entry);
      expect(await inflateEntry(entry, data)).toEqual(expected.bytes);
      expect(entry.crc32).toBe(crc32(expected.bytes));
    }
  });

  it("reads entries written with trailing size records", async () => {
    const media = [{ name: "a.png", bytes: noise(3000, 2) }];
    const file = await legacyPackage(media, { streamFiles: true, deflateMedia: true });
    const entry = (await readZipDirectory(file)).find((item) => item.name === "0")!;
    expect(entry.flags & 0x8).toBe(0x8);
    expect(await inflateEntry(entry, (await readEntryData(file, entry)).data)).toEqual(media[0]!.bytes);
  });

  it("rejects a file that is not a zip", async () => {
    await expect(readZipDirectory(new Blob([noise(4000, 3) as BlobPart]))).rejects.toThrow("Not a zip file");
  });
});

describe("writing a zip from pieces", () => {
  // Entries past 4 GB are checked with a real file in a browser: Node's Blob
  // cannot slice one that large.
  it("round-trips more than 65,535 entries", async () => {
    const small = text("first");
    const sources = [
      storedEntry("small.txt", small),
      ...Array.from({ length: 66_000 }, (_, i) => storedEntry(`n${i}`, new Uint8Array([i & 0xff]))),
    ];
    const zip = buildZip(sources);
    const entries = await readZipDirectory(zip);
    expect(entries).toHaveLength(66_001);
    expect((await readEntryData(zip, entries[0]!)).data).toEqual(small);
    const last = entries[66_000]!;
    expect(last.name).toBe("n65999");
    expect((await readEntryData(zip, last)).data).toEqual(new Uint8Array([65_999 & 0xff]));
    // Another reader agrees.
    const other = await JSZip.loadAsync(await zip.arrayBuffer());
    expect(Object.keys(other.files)).toHaveLength(66_001);
    expect(await other.file("n65999")!.async("uint8array")).toEqual(new Uint8Array([65_999 & 0xff]));
  });

  it("writes a small zip another reader opens", async () => {
    const zip = buildZip([storedEntry("a.txt", text("alpha")), storedEntry("b/c.txt", text("beta"))]);
    const other = await JSZip.loadAsync(await zip.arrayBuffer());
    expect(await other.file("a.txt")!.async("string")).toBe("alpha");
    expect(await other.file("b/c.txt")!.async("string")).toBe("beta");
  });
});

describe("building a slim package", () => {
  const media = [
    { name: "known.png", bytes: noise(40_000, 10) },
    { name: "new.jpg", bytes: noise(30_000, 11) },
    { name: "drawing.svg", bytes: text("<svg/>".repeat(2000)) },
    { name: "copy-of-known.png", bytes: noise(40_000, 10) },
    { name: "sound.mp3", bytes: noise(20_000, 12) },
    { name: "new-again.jpeg", bytes: noise(30_000, 11) },
  ];
  const knownKeys = [keyFor(media[0]!.bytes, "png"), keyFor(media[4]!.bytes, "mp3")];

  it("leaves out what the server has, duplicates and files it cannot store, and lists their keys", async () => {
    const file = await legacyPackage(media);
    const asked: string[][] = [];
    const slim = await buildSlimPackage(file, {
      fetchKnown: async (keys) => {
        asked.push(keys);
        return knownKeys;
      },
    });
    expect(slim).not.toBeNull();
    // Each distinct storable file is asked about once.
    expect(asked.flat().sort()).toEqual([...knownKeys, keyFor(media[1]!.bytes, "jpg")].sort());
    expect(slim!.stats).toMatchObject({ mediaEntries: 6, alreadyStored: 3, duplicates: 1, unstorable: 1 });
    expect(slim!.file.size).toBeLessThan(file.size);
    expect(slim!.file.name).toBe("deck.apkg");

    const zip = await open(slim!.file);
    expect(names(zip)).toEqual(["1", "collection.anki2", ANKI_MEDIA_KEYS_ENTRY, "media"].sort());
    // What stays is byte-for-byte what the package held.
    const original = await open(file);
    for (const name of ["1", "collection.anki2", "media"]) {
      expect(await zip.file(name)!.async("uint8array")).toEqual(await original.file(name)!.async("uint8array"));
    }
    const keys = parseAnkiMediaKeys(await zip.file(ANKI_MEDIA_KEYS_ENTRY)!.async("uint8array"));
    expect(Object.fromEntries(keys)).toEqual({
      "known.png": knownKeys[0],
      "copy-of-known.png": knownKeys[0],
      "sound.mp3": knownKeys[1],
      "new-again.jpeg": keyFor(media[1]!.bytes, "jpg"),
    });
  });

  it("handles deflated media and trailing size records", async () => {
    const file = await legacyPackage(media, { deflateMedia: true, streamFiles: true });
    const slim = await buildSlimPackage(file, { fetchKnown: async () => knownKeys });
    const zip = await open(slim!.file);
    expect(names(zip)).toEqual(["1", "collection.anki2", ANKI_MEDIA_KEYS_ENTRY, "media"].sort());
    expect(await zip.file("1")!.async("uint8array")).toEqual(media[1]!.bytes);
  });

  it("hashes the real bytes of a newer package's compressed members", async () => {
    const small = [
      { name: "known.png", bytes: noise(200, 20) },
      { name: "new.png", bytes: noise(200, 21) },
      { name: "also-known.gif", bytes: noise(200, 22) },
    ];
    const file = await modernPackage(small);
    const known = [keyFor(small[0]!.bytes, "png"), keyFor(small[2]!.bytes, "gif")];
    const slim = await buildSlimPackage(file, { fetchKnown: async () => known });
    expect(slim!.stats).toMatchObject({ mediaEntries: 3, alreadyStored: 2 });
    const zip = await open(slim!.file);
    expect(names(zip)).toEqual(["1", "collection.anki21b", ANKI_MEDIA_KEYS_ENTRY, "media", "meta"].sort());
    const keys = parseAnkiMediaKeys(await zip.file(ANKI_MEDIA_KEYS_ENTRY)!.async("uint8array"));
    expect(Object.fromEntries(keys)).toEqual({ "known.png": known[0], "also-known.gif": known[1] });
  });

  it("returns nothing when too little would be saved, so the original uploads", async () => {
    const file = await legacyPackage([
      { name: "a.png", bytes: noise(50_000, 30) },
      { name: "b.png", bytes: noise(50_000, 31) },
      { name: "tiny.png", bytes: noise(500, 32) },
    ]);
    const slim = await buildSlimPackage(file, {
      fetchKnown: async (keys) => keys.filter((key) => key === keyFor(noise(500, 32), "png")),
    });
    expect(slim).toBeNull();
  });

  it("returns nothing for a package with no media", async () => {
    const zip = new JSZip();
    zip.file("collection.anki2", text("sqlite"));
    zip.file("media", "{}");
    const file = new File([(await zip.generateAsync({ type: "uint8array" })) as BlobPart], "plain.apkg");
    expect(await buildSlimPackage(file, { fetchKnown: async () => [] })).toBeNull();
  });

  it("does not carry over a keys list the package already held", async () => {
    const zip = new JSZip();
    zip.file("collection.anki2", text("sqlite"));
    zip.file("media", JSON.stringify({ "0": "a.png" }));
    zip.file("0", noise(9000, 40));
    zip.file(ANKI_MEDIA_KEYS_ENTRY, JSON.stringify({ v: 1, keys: { "planted.png": `${"0".repeat(64)}.png` } }));
    const file = new File([(await zip.generateAsync({ type: "uint8array" })) as BlobPart], "odd.apkg");
    const slim = await buildSlimPackage(file, { fetchKnown: async (keys) => keys });
    const keys = parseAnkiMediaKeys(await (await open(slim!.file)).file(ANKI_MEDIA_KEYS_ENTRY)!.async("uint8array"));
    expect([...keys.keys()]).toEqual(["a.png"]);
  });

  it("reports progress and stops when asked to", async () => {
    const file = await legacyPackage(media);
    const seen: number[] = [];
    await buildSlimPackage(file, { fetchKnown: async () => knownKeys, onProgress: (done) => seen.push(done) });
    expect(seen.at(-1)).toBe(media.length);

    const controller = new AbortController();
    controller.abort();
    await expect(
      buildSlimPackage(file, { fetchKnown: async () => knownKeys, signal: controller.signal }),
    ).rejects.toThrow("stopped");
  });
});
