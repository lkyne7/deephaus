import { describe, expect, it } from "vitest";
import {
  AUDIO_ACCEPT,
  IMAGE_ACCEPT,
  MAX_SOURCE_IMAGE_BYTES,
  MEDIA_ACCEPT,
  VIDEO_ACCEPT,
  detectSourceFileKind,
  detectSourceType,
  isAudioFile,
  sourceImageMediaType,
  sourceTypeIconClass,
  sourceTypeLabel,
} from "@/lib/sources/file-types";

describe("detectSourceFileKind", () => {
  it("still knows documents and videos", () => {
    expect(detectSourceFileKind("notes.pdf", "application/pdf")).toBe("document");
    expect(detectSourceFileKind("slides.pptx")).toBe("document");
    expect(detectSourceFileKind("lecture.mp4", "video/mp4")).toBe("video");
    expect(detectSourceFileKind("lecture.mov")).toBe("video");
    expect(detectSourceFileKind("clip", "video/x-msvideo")).toBe("video");
  });

  it.each([
    ["lecture.mp3", "audio/mpeg"],
    ["memo.m4a", "audio/x-m4a"],
    ["memo.M4A", ""],
    ["seminar.wav", "audio/wav"],
    ["seminar.ogg", "audio/ogg"],
    ["seminar.flac", "audio/flac"],
    ["seminar.mpga", ""],
  ])("takes %s as a recording", (name, mime) => {
    expect(detectSourceFileKind(name, mime)).toBe("audio");
    expect(isAudioFile(name, mime)).toBe(true);
  });

  it("reads .ogg as a recording even when the browser calls it video/ogg", () => {
    expect(detectSourceFileKind("seminar.ogg", "video/ogg")).toBe("audio");
  });

  it("calls a sound-only .webm or .mp4 a recording", () => {
    expect(detectSourceFileKind("voice.webm", "audio/webm")).toBe("audio");
    expect(detectSourceFileKind("voice.mp4", "audio/mp4")).toBe("audio");
    expect(detectSourceFileKind("voice.webm", "video/webm")).toBe("video");
  });

  it.each([
    ["song.aac", "audio/aac"],
    ["song.opus", "audio/ogg"],
    ["song.wma", "audio/x-ms-wma"],
    ["song.aiff", "audio/aiff"],
    ["recording", "audio/mpeg"],
  ])("turns away %s, which the transcription service does not take", (name, mime) => {
    expect(detectSourceFileKind(name, mime)).toBeNull();
    expect(detectSourceType(name, mime)).toBeNull();
  });

  it.each([
    ["whiteboard.png", "image/png"],
    ["IMG_2034.JPG", "image/jpeg"],
    ["notes.jpeg", ""],
    ["screen.webp", "image/webp"],
    ["diagram.gif", "image/gif"],
    ["image", "image/png"],
  ])("takes %s as an image", (name, mime) => {
    expect(detectSourceFileKind(name, mime)).toBe("image");
  });

  it.each([
    ["IMG_2034.HEIC", "image/heic"],
    ["photo.heif", "image/heif"],
    ["scan.tiff", "image/tiff"],
    ["logo.svg", "image/svg+xml"],
    ["photo.bmp", "image/bmp"],
    ["notes.txt", "text/plain"],
  ])("turns away %s", (name, mime) => {
    expect(detectSourceFileKind(name, mime)).toBeNull();
  });
});

describe("detectSourceType", () => {
  it("stores a recording as a video source, the type its transcript path uses", () => {
    expect(detectSourceType("lecture.mp3", "audio/mpeg")).toBe("video");
    expect(detectSourceType("lecture.mp4", "video/mp4")).toBe("video");
  });

  it("keeps images out of the file upload routes", () => {
    expect(detectSourceType("whiteboard.png", "image/png")).toBeNull();
  });
});

describe("source labels", () => {
  it("calls an audio source a recording when its title is the file name", () => {
    expect(sourceTypeLabel("video", "lecture.mp3")).toBe("Recording");
    expect(sourceTypeIconClass("video", "lecture.mp3")).toBe("ri-mic-line");
  });

  it("leaves videos and untitled sources as they were", () => {
    expect(sourceTypeLabel("video", "lecture.mp4")).toBe("Video");
    expect(sourceTypeLabel("video")).toBe("Video");
    expect(sourceTypeLabel("pdf", "lecture.mp3")).toBe("PDF");
    expect(sourceTypeIconClass("video", null)).toBe("ri-video-line");
  });
});

describe("accept lists", () => {
  it("offers recordings wherever videos are picked", () => {
    expect(MEDIA_ACCEPT).toBe(`${VIDEO_ACCEPT},${AUDIO_ACCEPT}`);
    for (const ext of [".mp3", ".m4a", ".wav", ".ogg", ".flac"]) expect(AUDIO_ACCEPT.split(",")).toContain(ext);
    expect(AUDIO_ACCEPT).not.toContain("aac");
  });

  it("offers only the image formats the model can read", () => {
    expect(IMAGE_ACCEPT.split(",")).toEqual(
      expect.arrayContaining([".png", ".jpg", ".jpeg", ".webp", ".gif", "image/png", "image/jpeg"]),
    );
    expect(IMAGE_ACCEPT).not.toContain("heic");
    expect(MAX_SOURCE_IMAGE_BYTES).toBe(10 * 1024 * 1024);
  });
});

describe("sourceImageMediaType", () => {
  it("prefers the reported type and falls back to the extension", () => {
    expect(sourceImageMediaType("image", "image/png")).toBe("image/png");
    expect(sourceImageMediaType("photo.JPG", "")).toBe("image/jpeg");
    expect(sourceImageMediaType("photo.webp", "application/octet-stream")).toBe("image/webp");
    expect(sourceImageMediaType("photo.heic", "image/heic")).toBeNull();
  });
});
