/**
 * The parts of a resumable upload that need no device: what to tell someone when it
 * fails, and how an upload that didn't finish is recognised when the same file is sent
 * again. tus resumes only when the storage path is the one it used before, so that path
 * is remembered per file until the upload completes.
 */

/** Supabase keeps an unfinished resumable upload for 24 hours; stay inside that. */
export const RESUME_WINDOW_MS = 23 * 60 * 60_000;

const RESUME_KEY_PREFIX = "@deephaus/upload-path:";

export type UploadTarget = { bucket: string; storagePath: string };

/** Thrown by the upload itself for a reason worth showing as it is. */
export class UploadStoppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UploadStoppedError";
  }
}

/** A short, stable hash of some text (FNV-1a), for telling files apart. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Names one file going to one place for one account. `sample` is a hash of part of the
 * file's contents, so another file with the same name and size is not mistaken for it.
 */
export function uploadResumeKey(input: {
  userId: string;
  scope: string;
  filename: string;
  size: number;
  sample: string;
}): string {
  return `${RESUME_KEY_PREFIX}${input.userId}:${input.scope}:${input.size}:${input.sample}:${hashText(input.filename)}`;
}

export function rememberedUpload(target: UploadTarget, now = Date.now()): string {
  return JSON.stringify({ ...target, savedAt: now });
}

/** The path an unfinished upload was using, if it can still be resumed. */
export function readRememberedUpload(
  stored: string | null | undefined,
  now = Date.now(),
): UploadTarget | null {
  if (!stored) return null;
  try {
    const value = JSON.parse(stored) as Partial<UploadTarget> & { savedAt?: unknown };
    if (
      typeof value.bucket !== "string" ||
      typeof value.storagePath !== "string" ||
      typeof value.savedAt !== "number"
    ) {
      return null;
    }
    if (now - value.savedAt >= RESUME_WINDOW_MS || value.savedAt > now) return null;
    return { bucket: value.bucket, storagePath: value.storagePath };
  } catch {
    return null;
  }
}

type TusLikeError = {
  message?: unknown;
  causingError?: unknown;
  originalResponse?: { getStatus?: () => number; getBody?: () => string } | null;
};

/**
 * Turns an upload failure into a sentence for the task's row. tus reports failures as
 * "tus: failed to upload chunk at offset …, caused by …, originated from request (…)",
 * which is no use to the person waiting.
 */
export function uploadErrorMessage(error: unknown): string {
  const detail = (error && typeof error === "object" ? error : {}) as TusLikeError;
  if (error instanceof UploadStoppedError) return error.message;
  if (detail.causingError instanceof UploadStoppedError) {
    return detail.causingError.message;
  }
  const message =
    typeof detail.message === "string" ? detail.message : String(error ?? "");
  let status = 0;
  let body = "";
  try {
    status = detail.originalResponse?.getStatus?.() ?? 0;
    body = detail.originalResponse?.getBody?.() ?? "";
  } catch {
    // The response is gone; the message still names the status.
  }
  if (!status) status = Number(message.match(/response code: (\d{3})/)?.[1] ?? 0);
  const text = `${message} ${body}`;

  if (status === 413 || /maximum size exceeded|payload too large|entitytoolarge/i.test(text)) {
    return "This file is too large to upload.";
  }
  if (status === 401 || /jwt|unauthori[sz]ed/i.test(text)) {
    return "Sign in again before uploading this file.";
  }
  if (status >= 500) {
    return "The upload couldn't be saved right now. Try again in a moment.";
  }
  if (status >= 400) {
    return "The upload was refused. Try again, or choose the file again.";
  }
  if (/^tus:/.test(message) || /network request failed|failed to fetch|timed? ?out/i.test(message)) {
    return "The upload lost its connection. Send the file again to carry on where it stopped.";
  }
  return message || "The upload didn't finish. Try again.";
}
