/**
 * Reading an Anki package's `media` manifest and its media entries. This file
 * depends on nothing from Node, so the browser can use it too (through
 * `@deephaus/apkg/media-manifest`) to see which media a package holds before
 * uploading it.
 */
import { decompress as zstdDecompress } from "fzstd";
import { parseMediaEntries } from "./anki-protobuf.js";

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
export const IMAGE_EXT = /\.(jpe?g|png|gif|webp|svg|bmp|tiff?|avif)$/i;
export const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|webm|flac)$/i;

function isZstd(bytes: Uint8Array): boolean {
  return ZSTD_MAGIC.every((b, i) => bytes[i] === b);
}

/** Newer packages zstd-compress each entry; older ones store the file as is. */
export function maybeDecompress(bytes: Uint8Array): Uint8Array {
  if (isZstd(bytes)) {
    try {
      return zstdDecompress(bytes);
    } catch {
      return bytes;
    }
  }
  return bytes;
}

/** True for image media. */
export function isImageMediaFilename(filename: string): boolean {
  return IMAGE_EXT.test(filename);
}

/** True for the media we import: images and audio clips (video is skipped). */
export function isSupportedMediaFilename(filename: string): boolean {
  return IMAGE_EXT.test(filename) || AUDIO_EXT.test(filename);
}

/**
 * Build an index -> filename map from raw `media` manifest bytes, handling both
 * the legacy JSON format and the modern protobuf `MediaEntries` format. Exposed
 * so non-JSZip readers (e.g. the streaming worker) can reuse manifest parsing.
 */
export function parseMediaManifestBytes(rawInput: Uint8Array): Record<string, string> {
  const raw = maybeDecompress(rawInput);
  // Legacy format: JSON object of { "0": "filename.jpg", ... }.
  try {
    const text = new TextDecoder().decode(raw).trim();
    if (text.startsWith("{")) {
      return JSON.parse(text) as Record<string, string>;
    }
  } catch {
    // fall through to protobuf
  }
  // Modern format: protobuf, entry order maps to zip files "0", "1", ...
  const manifest: Record<string, string> = {};
  parseMediaEntries(raw).forEach((name, index) => {
    if (name) manifest[String(index)] = name;
  });
  return manifest;
}
