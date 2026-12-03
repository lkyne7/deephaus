import type { SourceImageMediaType } from "@/lib/sources/file-types";

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

/**
 * The image format the bytes really are, from their signature. A file's name
 * and reported type can both be wrong, and the model providers refuse an
 * image whose declared type does not match its data.
 */
export function sniffImageMediaType(bytes: Uint8Array): SourceImageMediaType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  // "GIF87a" or "GIF89a"
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return "image/gif";
  }
  // "RIFF" <size> "WEBP"
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/** Scale a width and height down, keeping their ratio, so neither is over `maxEdge`. */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Longest edge of a picture sent to be read; more than this adds cost, not legibility. */
export const SOURCE_IMAGE_MAX_EDGE = 2048;
/**
 * The most one picture may weigh when it reaches the model. Claude takes 5 MB
 * per image counted after base64, and a multipart upload through Vercel stops
 * near 4.5 MB, so both the browser and the server keep to this.
 */
export const SOURCE_IMAGE_MODEL_BYTES = 3_500_000;
