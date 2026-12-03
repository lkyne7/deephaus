import type { SourceType } from "@deephaus/shared";
import { MAX_SOURCE_FILE_BYTES, MAX_VIDEO_BYTES } from "@deephaus/shared";

/**
 * What a picked file is. Audio goes down the video path (the same
 * transcription request) and is stored as a `video` source; an image is
 * transcribed by a vision model and stored as a `text` source.
 */
export type SourceFileKind = "document" | "video" | "audio" | "image";

const DOCUMENT_EXTENSIONS = new Set([".pdf", ".docx", ".pptx", ".xlsx", ".doc"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".m4v", ".mpeg", ".mpg", ".mkv"]);

const DOCUMENT_MIMES = new Set([
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/msword",
  "application/vnd.ms-powerpoint",
]);

const VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "video/mpeg",
  "video/x-matroska",
]);

/**
 * Audio the transcription request takes: OpenAI lists flac, mp3, mp4, mpeg,
 * mpga, m4a, ogg, wav and webm. AAC (.aac), Opus (.opus) and WMA are not on
 * that list, so they are left out. An audio file needs one of these
 * extensions: the service is told the format by the file name.
 */
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".wav", ".ogg", ".flac", ".mpga"]);

const AUDIO_MIMES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
  "audio/ogg",
  "audio/flac",
  "audio/x-flac",
  "audio/webm",
]);

/**
 * Pictures the vision request takes (PNG, JPEG, WebP, GIF). HEIC is left out:
 * neither model provider accepts it and the server cannot convert it.
 */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export type SourceImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

/** The largest photo or screenshot a source can be made from. */
export const MAX_SOURCE_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_SOURCE_IMAGE_MB = MAX_SOURCE_IMAGE_BYTES / (1024 * 1024);

export const DOCUMENT_ACCEPT =
  ".pdf,.docx,.pptx,.xlsx,.doc,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/msword";

export const VIDEO_ACCEPT =
  ".mp4,.webm,.mov,.m4v,.mpeg,.mpg,.mkv,video/mp4,video/webm,video/quicktime,video/x-m4v,video/mpeg,video/x-matroska";

export const AUDIO_ACCEPT =
  ".mp3,.m4a,.wav,.ogg,.flac,.mpga,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,audio/flac";

/** The "Video or recording" picker: everything that is transcribed from speech. */
export const MEDIA_ACCEPT = `${VIDEO_ACCEPT},${AUDIO_ACCEPT}`;

export const IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif";

export function fileExtension(filename: string): string {
  const match = filename.toLowerCase().match(/(\.[a-z0-9]+)$/);
  return match?.[1] ?? "";
}

export function detectSourceFileKind(filename: string, mimeType = ""): SourceFileKind | null {
  const ext = fileExtension(filename);
  const mime = mimeType.toLowerCase();

  if (DOCUMENT_EXTENSIONS.has(ext) || DOCUMENT_MIMES.has(mime)) return "document";
  // Extension first: Firefox reports .ogg as video/ogg.
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  // A sound-only .webm or .mp4 is a recording, not a video.
  if (VIDEO_EXTENSIONS.has(ext)) return AUDIO_MIMES.has(mime) ? "audio" : "video";
  if (IMAGE_EXTENSIONS.has(ext) || IMAGE_MIMES.has(mime)) return "image";
  if (VIDEO_MIMES.has(mime) || mime.startsWith("video/")) return "video";
  return null;
}

/** True for a sound-only file, which the UI calls a recording. */
export function isAudioFile(filename: string, mimeType = ""): boolean {
  return detectSourceFileKind(filename, mimeType) === "audio";
}

/** The media type to send a picture to the vision model as, or null if it can't be sent. */
export function sourceImageMediaType(filename: string, mimeType = ""): SourceImageMediaType | null {
  const mime = mimeType.toLowerCase();
  if (IMAGE_MIMES.has(mime)) return mime as SourceImageMediaType;
  switch (fileExtension(filename)) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    default:
      return null;
  }
}

export function detectSourceType(filename: string, mimeType = ""): SourceType | null {
  const ext = fileExtension(filename);
  const mime = mimeType.toLowerCase();

  if (ext === ".pdf" || mime === "application/pdf") return "pdf";
  if (
    ext === ".docx" ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return "docx";
  }
  if (
    ext === ".pptx" ||
    mime === "application/vnd.openxmlformats-officedocument.presentationml.presentation"
  ) {
    return "pptx";
  }
  if (
    ext === ".xlsx" ||
    mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "xlsx";
  }
  if (ext === ".doc" || mime === "application/msword") return "docx";
  // A recording is transcribed like a video and stored as one.
  const kind = detectSourceFileKind(filename, mimeType);
  if (kind === "video" || kind === "audio") return "video";
  return null;
}

/**
 * A source type in words. An uploaded recording is stored as a `video`
 * source under its file name; pass that title and it reads "Recording".
 */
export function sourceTypeLabel(type: SourceType, title?: string | null): string {
  if (type === "video" && title && isAudioFile(title)) return "Recording";
  switch (type) {
    case "pdf":
      return "PDF";
    case "docx":
      return "Word";
    case "pptx":
      return "PowerPoint";
    case "xlsx":
      return "Spreadsheet";
    case "video":
      return "Video";
    case "youtube":
      return "YouTube";
    case "text":
      return "Text";
    case "topic":
      return "Topic";
    case "notion":
      return "Notion";
    case "website":
      return "Website";
  }
}

/** Remix Icon class for a source type (Create top bar, Notes library). */
export function sourceTypeIconClass(type: SourceType | null, title?: string | null): string {
  if (type === "video" && title && isAudioFile(title)) return "ri-mic-line";
  switch (type) {
    case "pdf":
      return "ri-file-pdf-line";
    case "docx":
      return "ri-file-word-line";
    case "pptx":
      return "ri-file-ppt-line";
    case "xlsx":
      return "ri-file-excel-2-line";
    case "video":
      return "ri-video-line";
    case "youtube":
      return "ri-youtube-line";
    case "text":
      return "ri-file-text-line";
    case "notion":
      return "ri-notion-line";
    case "website":
      return "ri-global-line";
    default:
      return "ri-sparkling-2-line";
  }
}

export function maxBytesForSourceType(type: SourceType): number {
  return type === "video" ? MAX_VIDEO_BYTES : MAX_SOURCE_FILE_BYTES;
}

/**
 * Practical ceiling for multipart uploads through the Next.js / Vercel request
 * body. Larger files must use resumable direct-to-storage uploads instead.
 */
export const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
export const DIRECT_UPLOAD_MAX_MB = DIRECT_UPLOAD_MAX_BYTES / (1024 * 1024);
