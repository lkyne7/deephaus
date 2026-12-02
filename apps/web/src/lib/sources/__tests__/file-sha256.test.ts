import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileSha256 } from "@/lib/sources/file-sha256";

// Just over one 8 MiB slice, so the sliced path reads two pieces.
const bytes = new Uint8Array(8 * 1024 * 1024 + 1234).map((_, index) => (index * 31) % 251);
const expected = createHash("sha256").update(bytes).digest("hex");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fileSha256", () => {
  it("matches Node's SHA-256 through the browser's native digest", async () => {
    expect(await fileSha256(new Blob([bytes]))).toBe(expected);
  });

  it("matches Node's SHA-256 when hashing slice by slice", async () => {
    vi.stubGlobal("crypto", {});
    expect(await fileSha256(new Blob([bytes]))).toBe(expected);
  });

  it("stops when the task is cancelled", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fileSha256(new Blob([bytes]), controller.signal)).rejects.toThrow();
  });
});
