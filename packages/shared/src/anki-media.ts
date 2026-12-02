/**
 * Anki import media is stored once per distinct file, named by its content:
 * `<sha256>.<ext>`. A user's own copy lives in their folder; files from decks
 * that are already public (seeded by us) live in one shared folder that every
 * import can point at. Both sides of an import (browser and server) build keys
 * and paths with these helpers so they always agree.
 */

/** The card-media bucket refuses anything larger. */
export const ANKI_MEDIA_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Name of the entry a slim package carries in place of the media the server
 * already has: `{ "v": 1, "keys": { "<anki filename>": "<key>" } }`.
 */
export const ANKI_MEDIA_KEYS_ENTRY = "dekki-media-keys.json";

/** Most keys one "which of these do you have" request may carry. */
export const ANKI_MEDIA_KNOWN_BATCH = 5000;

/** Types the card-media bucket accepts, by file extension. */
const STORABLE_CONTENT_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  webm: "audio/webm",
};

const KEY_RE = /^[0-9a-f]{64}\.[a-z0-9]{2,5}$/;

/** The extension a key carries for `filename`, or null when it has none. */
export function ankiMediaExtension(filename: string): string | null {
  const dot = filename.lastIndexOf(".");
  if (dot < 0 || dot === filename.length - 1) return null;
  const ext = filename.slice(dot + 1).toLowerCase();
  if (!/^[a-z0-9]{2,5}$/.test(ext)) return null;
  return ext === "jpeg" ? "jpg" : ext;
}

/** Content type to store `filename` under, or null when the bucket would refuse it. */
export function ankiMediaContentType(filename: string): string | null {
  const ext = ankiMediaExtension(filename);
  return ext ? STORABLE_CONTENT_TYPES[ext] ?? null : null;
}

/** True when the bucket takes this file: an allowed type, not empty, within the size limit. */
export function isStorableAnkiMedia(filename: string, size: number): boolean {
  return ankiMediaContentType(filename) !== null && size > 0 && size <= ANKI_MEDIA_MAX_BYTES;
}

/** The key for a file with this SHA-256 (hex) and Anki filename, or null when it cannot be stored. */
export function ankiMediaKey(sha256Hex: string, filename: string): string | null {
  const ext = ankiMediaExtension(filename);
  if (!ext || !STORABLE_CONTENT_TYPES[ext]) return null;
  const key = `${sha256Hex.toLowerCase()}.${ext}`;
  return KEY_RE.test(key) ? key : null;
}

export function isAnkiMediaKey(value: unknown): value is string {
  return typeof value === "string" && KEY_RE.test(value);
}

/** Content type for a key (its extension decides). */
export function ankiMediaKeyContentType(key: string): string | null {
  return ankiMediaContentType(key);
}

/** Where a user's own copy of a file lives in the card-media bucket. */
export function userAnkiMediaPath(userId: string, key: string): string {
  return `${userId}/anki/sha256/${key}`;
}

/** Where the shared copy of a file lives in the card-media bucket. */
export function sharedAnkiMediaPath(key: string): string {
  return `shared/${key}`;
}

/** Lower-case hex of a digest. */
export function hexOfBytes(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
}

/** Bytes of the keys entry for a slim package. */
export function encodeAnkiMediaKeys(keys: ReadonlyMap<string, string>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ v: 1, keys: Object.fromEntries(keys) }));
}

/**
 * Read a slim package's keys entry. Anything malformed is left out: a missing
 * name only means that file is treated as absent from the package.
 */
export function parseAnkiMediaKeys(bytes: Uint8Array | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!bytes || bytes.length === 0) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return out;
  }
  const keys = (parsed as { keys?: unknown } | null)?.keys;
  if (!keys || typeof keys !== "object") return out;
  for (const [filename, key] of Object.entries(keys as Record<string, unknown>)) {
    if (!isAnkiMediaKey(key)) continue;
    // The key's type must be the one the filename would be stored under.
    if (ankiMediaContentType(filename) !== ankiMediaKeyContentType(key)) continue;
    out.set(filename, key);
  }
  return out;
}
