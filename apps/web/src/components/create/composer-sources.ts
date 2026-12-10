import { MAX_PDF_BYTES, MAX_SOURCE_FILE_BYTES } from "@deephaus/shared";
import type { GoogleDriveFileSummary } from "@/components/google-drive-picker";
import type { NotionPageSummary } from "@/components/notion-page-picker";
import {
  MAX_SOURCE_IMAGE_BYTES,
  MAX_SOURCE_IMAGE_MB,
  detectSourceFileKind,
  fileExtension,
  isAudioFile,
} from "@/lib/sources/file-types";
import { titleFromText, truncateTitle } from "@/lib/sources/text-title";
import { MAX_TRANSCRIBE_VIDEO_BYTES, MAX_TRANSCRIBE_VIDEO_MB } from "@/lib/video/limits";
import { parseYouTubeVideoId } from "@/lib/youtube/parse";

/**
 * Sources attached to a Create composer draft. Each one becomes a deck source
 * when the message is sent.
 */
export type ComposerAttachment =
  | { id: string; kind: "document"; file: File; extractImages: boolean }
  /** A video, or a sound-only recording: both are transcribed the same way. */
  | { id: string; kind: "video"; file: File }
  /** A photo or screenshot, read into text by a vision model. */
  | { id: string; kind: "image"; file: File }
  | { id: string; kind: "youtube"; url: string }
  | { id: string; kind: "website"; url: string }
  | { id: string; kind: "text"; text: string }
  | { id: string; kind: "notion"; page: NotionPageSummary }
  | { id: string; kind: "drive"; file: GoogleDriveFileSummary };

/** Shortest pasted text that is worth storing as a source. */
export const MIN_SOURCE_TEXT_CHARS = 20;
/** Pastes at least this long become a source chip instead of message text. */
export const PASTE_AS_SOURCE_MIN_CHARS = 1200;

const MAX_FILE_MB = MAX_SOURCE_FILE_BYTES / (1024 * 1024);
const MAX_PDF_MB = MAX_PDF_BYTES / (1024 * 1024);
// Keep PDF uploads on the hybrid worker by default so mathematical notation is
// reconstructed by OCR instead of flattened by the legacy text-only parser.
const PDF_EXTRACTION_V2 = process.env.NEXT_PUBLIC_PDF_EXTRACTION_V2 !== "false";

export const DOCUMENT_SIZE_HINT = `PDF, Word, PowerPoint, Excel · up to ${
  PDF_EXTRACTION_V2 ? MAX_PDF_MB : MAX_FILE_MB
} MB`;
export const VIDEO_SIZE_HINT = `MP4, WebM, MOV, MP3, M4A, WAV · up to ${MAX_TRANSCRIBE_VIDEO_MB} MB`;
export const IMAGE_SIZE_HINT = `PNG, JPG, WebP, GIF · up to ${MAX_SOURCE_IMAGE_MB} MB`;

export function newAttachmentId(): string {
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function isPdfFile(file: File): boolean {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function stripFileExtension(filename: string): string {
  const base = filename.replace(/^.*[/\\]/, "");
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? base : base.slice(0, dot);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Turn a picked or dropped file into an attachment, or explain why it can't be used. */
export function attachmentFromFile(
  file: File,
): { attachment: ComposerAttachment } | { error: string } {
  const kind = detectSourceFileKind(file.name, file.type);
  if (kind === "document") {
    const hybridPdf = PDF_EXTRACTION_V2 && isPdfFile(file);
    const maxBytes = hybridPdf ? MAX_PDF_BYTES : MAX_SOURCE_FILE_BYTES;
    if (file.size > maxBytes) {
      return { error: `${file.name} is too large. Files must be under ${hybridPdf ? MAX_PDF_MB : MAX_FILE_MB} MB.` };
    }
    return { attachment: { id: newAttachmentId(), kind: "document", file, extractImages: true } };
  }
  if (kind === "video") {
    // The transcription request takes 25 MB; say so before the upload, not after it.
    if (file.size > MAX_TRANSCRIBE_VIDEO_BYTES) {
      return {
        error: `${file.name} is too large. Videos must be under ${MAX_TRANSCRIBE_VIDEO_MB} MB. Trim or compress it, or use a YouTube link.`,
      };
    }
    return { attachment: { id: newAttachmentId(), kind: "video", file } };
  }
  if (kind === "audio") {
    // Same transcription request as a video, so the same 25 MB.
    if (file.size > MAX_TRANSCRIBE_VIDEO_BYTES) {
      return {
        error: `${file.name} is too large. Recordings must be under ${MAX_TRANSCRIBE_VIDEO_MB} MB. Trim or compress it.`,
      };
    }
    return { attachment: { id: newAttachmentId(), kind: "video", file } };
  }
  if (kind === "image") {
    if (file.size > MAX_SOURCE_IMAGE_BYTES) {
      return { error: `${file.name} is too large. Photos must be under ${MAX_SOURCE_IMAGE_MB} MB.` };
    }
    return { attachment: { id: newAttachmentId(), kind: "image", file } };
  }
  if (/^\.hei[cf]$/.test(fileExtension(file.name)) || /^image\/hei[cf]/i.test(file.type)) {
    return { error: `${file.name} is a HEIC photo, which isn't supported. Save it as a JPEG or PNG first.` };
  }
  return {
    error: `${file.name} isn't a supported file. Use a PDF, Word, PowerPoint, or Excel document, a photo, a video, or a recording.`,
  };
}

/** Several files at once: the ones that can be used, and why the first other one can't. */
export function attachmentsFromFiles(files: File[]): { attachments: ComposerAttachment[]; error: string | null } {
  const attachments: ComposerAttachment[] = [];
  let error: string | null = null;
  for (const file of files) {
    const result = attachmentFromFile(file);
    if ("attachment" in result) attachments.push(result.attachment);
    else error ??= result.error;
  }
  return { attachments, error };
}

/**
 * What a paste into a composer adds as sources: files, a lone link, or text
 * long enough to be study material. Null for text that belongs in the message.
 */
export function attachmentsFromPaste(
  data: Pick<DataTransfer, "files" | "types" | "getData">,
): { attachments: ComposerAttachment[]; error: string | null } | null {
  const files = Array.from(data.files ?? []);
  const pasted = data.getData("text/plain");
  // Word and Excel put a picture of the copied text on the clipboard beside
  // the text itself, as rich text. The text is what was meant. A screenshot
  // comes alone, and a file copied from a folder brings only its plain name.
  const types = Array.from(data.types ?? []);
  const pictureOfText =
    pasted.trim().length > 0 &&
    (types.includes("text/html") || types.includes("text/rtf")) &&
    files.every((file) => file.type.startsWith("image/"));
  if (files.length > 0 && !pictureOfText) return attachmentsFromFiles(files);
  const link = attachmentFromUrl(pasted);
  if (link) return { attachments: [link], error: null };
  if (pasted.trim().length >= PASTE_AS_SOURCE_MIN_CHARS) {
    return { attachments: [{ id: newAttachmentId(), kind: "text", text: pasted.trim() }], error: null };
  }
  return null;
}

/** A pasted or typed http(s) link → YouTube or website attachment. */
export function attachmentFromUrl(raw: string): ComposerAttachment | null {
  const value = raw.trim();
  if (!value || /\s/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (parseYouTubeVideoId(value)) {
    return { id: newAttachmentId(), kind: "youtube", url: value };
  }
  return { id: newAttachmentId(), kind: "website", url: value };
}

export function attachmentIcon(attachment: ComposerAttachment): string {
  switch (attachment.kind) {
    case "document":
      return "ri-file-text-line";
    case "video":
      return isAudioFile(attachment.file.name, attachment.file.type) ? "ri-mic-line" : "ri-video-line";
    case "image":
      return "ri-image-line";
    case "youtube":
      return "ri-youtube-line";
    case "website":
      return "ri-global-line";
    case "text":
      return "ri-align-left";
    case "notion":
      return "ri-notion-line";
    case "drive":
      return "ri-cloud-line";
  }
}

export function attachmentTitle(attachment: ComposerAttachment): string {
  switch (attachment.kind) {
    case "document":
    case "video":
    case "image":
      return attachment.file.name;
    case "youtube":
      return "YouTube video";
    case "website":
      return hostnameOf(attachment.url);
    case "text":
      return titleFromText(attachment.text, 44) || "Pasted text";
    case "notion":
      return attachment.page.title?.trim() || "Notion page";
    case "drive":
      return attachment.file.name?.trim() || "Google Drive file";
  }
}

export function attachmentDetail(attachment: ComposerAttachment): string {
  switch (attachment.kind) {
    case "document": {
      const ext = fileExtension(attachment.file.name).replace(".", "").toUpperCase() || "Document";
      return `${ext} · ${formatBytes(attachment.file.size)}`;
    }
    case "video": {
      const label = isAudioFile(attachment.file.name, attachment.file.type) ? "Recording" : "Video";
      return `${label} · ${formatBytes(attachment.file.size)}`;
    }
    case "image":
      return `Photo · ${formatBytes(attachment.file.size)}`;
    case "youtube":
      return truncateTitle(attachment.url.replace(/^https?:\/\/(www\.)?/, ""), 34);
    case "website":
      return "Website";
    case "text":
      return `Pasted text · ${attachment.text.length.toLocaleString()} characters`;
    case "notion":
      return "Notion page";
    case "drive":
      return "Google Drive";
  }
}

/** Deck name suggested for a brand-new deck, from the first source or the message. */
export function suggestDeckName(attachments: ComposerAttachment[], message: string): string {
  const first = attachments[0];
  if (!first) return truncateTitle(message) || "New deck";
  switch (first.kind) {
    case "document":
    case "video":
      return stripFileExtension(first.file.name) || "Imported deck";
    case "image":
      // Camera and clipboard names (IMG_2034, image) say nothing about the notes.
      return truncateTitle(message) || "Photo notes";
    case "youtube":
      return "YouTube import";
    case "website":
      return hostnameOf(first.url) || "Website import";
    case "text":
      return titleFromText(first.text) || "Text notes";
    case "notion":
      return first.page.title?.trim() || "Notion import";
    case "drive":
      return first.file.name?.trim() || "Google Drive import";
  }
}
