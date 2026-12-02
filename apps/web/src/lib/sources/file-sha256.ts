import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

/** Files up to this size are hashed by the browser's own (native, off-thread) SHA-256 in one go. */
const NATIVE_DIGEST_MAX_BYTES = 256 * 1024 * 1024;
/** Slice read per step when a bigger file is hashed in pieces. */
const CHUNK_BYTES = 8 * 1024 * 1024;

/**
 * The SHA-256 of a file, as lowercase hex. Small files go through
 * `crypto.subtle` (fast, but it needs the whole file in memory); bigger ones
 * are read and hashed in slices so a 1 GB textbook never sits in memory at
 * once.
 */
export async function fileSha256(file: Blob, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  if (file.size <= NATIVE_DIGEST_MAX_BYTES && globalThis.crypto?.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    signal?.throwIfAborted();
    return bytesToHex(new Uint8Array(digest));
  }
  const hash = sha256.create();
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    signal?.throwIfAborted();
    const slice = file.slice(offset, Math.min(file.size, offset + CHUNK_BYTES));
    hash.update(new Uint8Array(await slice.arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}
