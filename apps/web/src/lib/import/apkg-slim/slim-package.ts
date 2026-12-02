/**
 * Before a large Anki package uploads, work out which of its images and audio
 * the server already has (from an earlier import, or the shared pool) and
 * build a "slim" package without them. The slim package is still a valid
 * .apkg; it carries one extra entry that lists the key of each file left out,
 * and the importer links those to the stored copies.
 *
 * Nothing here loads the package into memory: entries are read one at a time
 * to hash them, and the slim package is a `Blob` made of slices of the
 * original file.
 */
import { maybeDecompress, parseMediaManifestBytes } from "@deephaus/apkg/media-manifest";
import {
  ANKI_MEDIA_KEYS_ENTRY,
  ANKI_MEDIA_KNOWN_BATCH,
  ANKI_MEDIA_MAX_BYTES,
  ankiMediaContentType,
  ankiMediaKey,
  encodeAnkiMediaKeys,
  hexOfBytes,
} from "@deephaus/shared";
import {
  canReadZipEntries,
  entryDataStart,
  inflateEntry,
  readEntryData,
  readZipDirectory,
  type ZipEntry,
} from "./zip-directory";
import { buildZip, storedEntry, type ZipSource } from "./zip-writer";

/** Entries read and hashed at once. */
const HASH_CONCURRENCY = 6;
/** The slim package must be at least this much smaller, or the original uploads as it is. */
const MIN_SAVING_FRACTION = 0.1;

export interface SlimPackageOptions {
  /** Ask the server which of these keys it already has. */
  fetchKnown: (keys: string[]) => Promise<string[]>;
  /** Called as media entries are checked. */
  onProgress?: (done: number, total: number) => void;
  signal?: AbortSignal;
}

export interface SlimPackageStats {
  /** Media entries in the package. */
  mediaEntries: number;
  /** Left out because the server already has them. */
  alreadyStored: number;
  /** Left out because another entry in the package has the same bytes. */
  duplicates: number;
  /** Left out because the server cannot store them (type or size). */
  unstorable: number;
  originalBytes: number;
  slimBytes: number;
  /** Time spent reading and hashing, in milliseconds. */
  checkMs: number;
}

export interface SlimPackage {
  /** The package to upload in place of the original. */
  file: File;
  stats: SlimPackageStats;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("The import was stopped.", "AbortError");
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return hexOfBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)));
}

function sourceFor(entry: ZipEntry, file: Blob, dataStart: number): ZipSource {
  return {
    nameBytes: entry.nameBytes,
    utf8: Boolean(entry.flags & 0x0800),
    method: entry.method,
    modTime: entry.modTime,
    modDate: entry.modDate,
    crc32: entry.crc32,
    compressedSize: entry.compressedSize,
    uncompressedSize: entry.uncompressedSize,
    data: file.slice(dataStart, dataStart + entry.compressedSize),
  };
}

/** True when this browser has what the slim path needs. */
export function canBuildSlimPackage(): boolean {
  return canReadZipEntries() && typeof crypto !== "undefined" && Boolean(crypto.subtle);
}

/**
 * Build the slim package for `file`, or return null when it would not be
 * meaningfully smaller (the caller uploads the original). Throws on a package
 * it cannot read; the caller falls back to the original then too.
 */
export async function buildSlimPackage(file: File, options: SlimPackageOptions): Promise<SlimPackage | null> {
  const started = performance.now();
  const entries = await readZipDirectory(file);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const manifestEntry = byName.get("media");
  if (!manifestEntry) return null;
  const manifest = parseMediaManifestBytes(
    await inflateEntry(manifestEntry, (await readEntryData(file, manifestEntry)).data),
  );

  // Media entries are the zip members named by the manifest's indexes.
  const media: Array<{ entry: ZipEntry; filename: string }> = [];
  for (const [index, filename] of Object.entries(manifest)) {
    const entry = byName.get(index);
    if (entry) media.push({ entry, filename });
  }
  if (media.length === 0) return null;

  // Hash every file the server could store.
  const keyOf = new Map<ZipEntry, string>();
  const dataStartOf = new Map<ZipEntry, number>();
  const unstorable = new Set<ZipEntry>();
  let checked = 0;
  let next = 0;
  let failure: { error: unknown } | null = null;
  const work = async () => {
    while (!failure && next < media.length) {
      const { entry, filename } = media[next]!;
      next += 1;
      try {
        throwIfAborted(options.signal);
        if (!ankiMediaContentType(filename)) {
          unstorable.add(entry);
        } else {
          const { data, dataStart } = await readEntryData(file, entry);
          dataStartOf.set(entry, dataStart);
          const bytes = maybeDecompress(await inflateEntry(entry, data));
          const key = bytes.length > 0 && bytes.length <= ANKI_MEDIA_MAX_BYTES
            ? ankiMediaKey(await sha256Hex(bytes), filename)
            : null;
          if (key) keyOf.set(entry, key);
          else unstorable.add(entry);
        }
        checked += 1;
        options.onProgress?.(checked, media.length);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(HASH_CONCURRENCY, media.length) }, work));
  if (failure) throw (failure as { error: unknown }).error;

  // Ask which the server already has.
  const distinct = [...new Set(keyOf.values())];
  const known = new Set<string>();
  for (let i = 0; i < distinct.length; i += ANKI_MEDIA_KNOWN_BATCH) {
    throwIfAborted(options.signal);
    for (const key of await options.fetchKnown(distinct.slice(i, i + ANKI_MEDIA_KNOWN_BATCH))) known.add(key);
  }

  // Decide what stays. One entry per new file is kept; the server reads its
  // bytes and every other filename with that key is linked to it.
  const omittedKeys = new Map<string, string>();
  const keptMedia = new Set<ZipEntry>();
  const keptKeys = new Set<string>();
  const stats: SlimPackageStats = {
    mediaEntries: media.length,
    alreadyStored: 0,
    duplicates: 0,
    unstorable: unstorable.size,
    originalBytes: file.size,
    slimBytes: 0,
    checkMs: 0,
  };
  let savedBytes = 0;
  for (const { entry, filename } of media) {
    const key = keyOf.get(entry);
    if (!key) {
      savedBytes += entry.compressedSize;
      continue;
    }
    if (known.has(key)) {
      stats.alreadyStored += 1;
    } else if (keptKeys.has(key)) {
      stats.duplicates += 1;
    } else {
      keptKeys.add(key);
      keptMedia.add(entry);
      continue;
    }
    omittedKeys.set(filename, key);
    savedBytes += entry.compressedSize;
  }
  stats.checkMs = Math.round(performance.now() - started);
  if (savedBytes < file.size * MIN_SAVING_FRACTION) return null;

  // Everything that is not media (the collection, the manifest, meta) stays,
  // in its original order, followed by the list of what was left out.
  const mediaEntries = new Set(media.map((item) => item.entry));
  const sources: ZipSource[] = [];
  for (const entry of entries) {
    if (entry.name === ANKI_MEDIA_KEYS_ENTRY) continue;
    if (mediaEntries.has(entry) && !keptMedia.has(entry)) continue;
    throwIfAborted(options.signal);
    const dataStart = dataStartOf.get(entry) ?? (await entryDataStart(file, entry));
    sources.push(sourceFor(entry, file, dataStart));
  }
  sources.push(storedEntry(ANKI_MEDIA_KEYS_ENTRY, encodeAnkiMediaKeys(omittedKeys)));

  const blob = buildZip(sources);
  stats.slimBytes = blob.size;
  return {
    file: new File([blob], file.name, { type: file.type, lastModified: file.lastModified }),
    stats,
  };
}
