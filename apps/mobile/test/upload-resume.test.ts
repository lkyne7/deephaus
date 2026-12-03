import { describe, expect, it } from "vitest";
import {
  RESUME_WINDOW_MS,
  UploadStoppedError,
  hashText,
  readRememberedUpload,
  rememberedUpload,
  uploadErrorMessage,
  uploadResumeKey,
} from "@/lib/upload-resume";

function tusError(
  message: string,
  response: { status: number; body?: string } | null,
  causingError: Error | null = null,
) {
  return Object.assign(new Error(message), {
    originalRequest: {},
    originalResponse: response
      ? { getStatus: () => response.status, getBody: () => response.body ?? "" }
      : null,
    causingError,
  });
}

describe("uploadErrorMessage", () => {
  it("never shows a raw tus error", () => {
    const dropped = tusError(
      "tus: failed to upload chunk at offset 12582912, caused by TypeError: Network request failed, originated from request (method: PATCH, url: https://x.supabase.co/storage/v1/upload/resumable/abc, response code: n/a, response text: n/a, request id: n/a)",
      null,
      new TypeError("Network request failed"),
    );
    const message = uploadErrorMessage(dropped);
    expect(message).toBe(
      "The upload lost its connection. Send the file again to carry on where it stopped.",
    );
    expect(message).not.toMatch(/tus|offset|PATCH/);
  });

  it("says when the file is too large", () => {
    expect(
      uploadErrorMessage(
        tusError("tus: unexpected response while creating upload", {
          status: 413,
          body: "Maximum size exceeded",
        }),
      ),
    ).toBe("This file is too large to upload.");
  });

  it("asks for a sign-in when the token was refused", () => {
    expect(
      uploadErrorMessage(
        tusError("tus: unexpected response while uploading chunk", {
          status: 403,
          body: '{"error":"Unauthorized","message":"jwt expired"}',
        }),
      ),
    ).toBe("Sign in again before uploading this file.");
  });

  it("reads the status from the message when the response is gone", () => {
    expect(
      uploadErrorMessage(
        new Error(
          "tus: unexpected response while uploading chunk, originated from request (method: PATCH, url: u, response code: 503, response text: , request id: n/a)",
        ),
      ),
    ).toBe("The upload couldn't be saved right now. Try again in a moment.");
  });

  it("passes on what the upload itself said, even wrapped by tus", () => {
    const own = new UploadStoppedError("The account changed. Upload stopped.");
    expect(uploadErrorMessage(own)).toBe(own.message);
    expect(
      uploadErrorMessage(tusError(`tus: failed to create upload, caused by ${own}`, null, own)),
    ).toBe(own.message);
  });

  it("keeps a plain message that isn't from tus", () => {
    expect(uploadErrorMessage(new Error("Supabase is not configured."))).toBe(
      "Supabase is not configured.",
    );
  });
});

describe("remembering an unfinished upload", () => {
  const file = { userId: "user-1", scope: "deck-1", filename: "notes.pdf", size: 9_000_000, sample: "abc" };

  it("keys by account, destination, size and contents", () => {
    const key = uploadResumeKey(file);
    expect(uploadResumeKey({ ...file })).toBe(key);
    expect(uploadResumeKey({ ...file, userId: "user-2" })).not.toBe(key);
    expect(uploadResumeKey({ ...file, scope: "deck-2" })).not.toBe(key);
    expect(uploadResumeKey({ ...file, size: 9_000_001 })).not.toBe(key);
    expect(uploadResumeKey({ ...file, sample: "abd" })).not.toBe(key);
    expect(uploadResumeKey({ ...file, filename: "other.pdf" })).not.toBe(key);
  });

  it("gives the same path back while the upload can still be resumed", () => {
    const target = { bucket: "pdfs", storagePath: "user-1/deck-1/1-notes.pdf" };
    const stored = rememberedUpload(target, 1_000);
    expect(readRememberedUpload(stored, 1_000 + RESUME_WINDOW_MS - 1)).toEqual(target);
    expect(readRememberedUpload(stored, 1_000 + RESUME_WINDOW_MS)).toBeNull();
  });

  it("ignores nothing, junk and a time in the future", () => {
    expect(readRememberedUpload(null)).toBeNull();
    expect(readRememberedUpload("not json")).toBeNull();
    expect(readRememberedUpload('{"bucket":"pdfs"}')).toBeNull();
    expect(
      readRememberedUpload(rememberedUpload({ bucket: "pdfs", storagePath: "p" }, 5_000), 1_000),
    ).toBeNull();
  });

  it("hashes the same text the same way", () => {
    expect(hashText("abc")).toBe(hashText("abc"));
    expect(hashText("abc")).not.toBe(hashText("abd"));
    expect(hashText("")).toMatch(/^[0-9a-f]{8}$/);
  });
});
