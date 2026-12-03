import { describe, expect, it } from "vitest";
import {
  attachmentDetail,
  attachmentFromFile,
  attachmentIcon,
  attachmentTitle,
  suggestDeckName,
} from "@/components/create/composer-sources";
import { titleFromText } from "@/lib/sources/text-title";

describe("titleFromText", () => {
  it("uses a whole first sentence when it fits", () => {
    expect(
      titleFromText("Photosynthesis converts light energy into chemical energy. In the light"),
    ).toBe("Photosynthesis converts light energy into chemical energy");
  });

  it("cuts long text at a word boundary without stray punctuation", () => {
    const title = titleFromText(
      "Cyclic electron flow, which uses only photosystem one, makes ATP without any NADPH at all",
      44,
    );
    expect(title).toBe("Cyclic electron flow, which uses only…");
  });

  it("doesn't treat a short abbreviation as a sentence", () => {
    expect(titleFromText("Dr. Smith on memory", 60)).toBe("Dr. Smith on memory");
  });

  it("only reads the first line", () => {
    expect(titleFromText("Chapter 4\nEncoding and retrieval")).toBe("Chapter 4");
  });
});

describe("attachmentFromFile", () => {
  const video = (bytes: number) => {
    const file = new File([], "lecture.mp4", { type: "video/mp4" });
    Object.defineProperty(file, "size", { value: bytes });
    return file;
  };

  it("takes a video that fits in one transcription request", () => {
    expect(attachmentFromFile(video(25 * 1024 * 1024))).toMatchObject({ attachment: { kind: "video" } });
  });

  it("turns a larger video away before it is uploaded", () => {
    expect(attachmentFromFile(video(25 * 1024 * 1024 + 1))).toEqual({
      error: "lecture.mp4 is too large. Videos must be under 25 MB. Trim or compress it, or use a YouTube link.",
    });
  });
});

describe("attachmentFromFile: recordings", () => {
  const audio = (name: string, type: string, bytes = 12 * 1024 * 1024) => {
    const file = new File([], name, { type });
    Object.defineProperty(file, "size", { value: bytes });
    return file;
  };

  it("takes an audio file down the video path, labelled as a recording", () => {
    const result = attachmentFromFile(audio("lecture.mp3", "audio/mpeg"));
    expect(result).toMatchObject({ attachment: { kind: "video" } });
    if (!("attachment" in result)) throw new Error("expected an attachment");
    expect(attachmentIcon(result.attachment)).toBe("ri-mic-line");
    expect(attachmentTitle(result.attachment)).toBe("lecture.mp3");
    expect(attachmentDetail(result.attachment)).toBe("Recording · 12 MB");
  });

  it("still labels a video as a video", () => {
    const result = attachmentFromFile(audio("lecture.mp4", "video/mp4"));
    if (!("attachment" in result)) throw new Error("expected an attachment");
    expect(attachmentIcon(result.attachment)).toBe("ri-video-line");
    expect(attachmentDetail(result.attachment)).toBe("Video · 12 MB");
  });

  it("holds a recording to the transcription request's 25 MB", () => {
    expect(attachmentFromFile(audio("lecture.m4a", "audio/x-m4a", 25 * 1024 * 1024))).toMatchObject({
      attachment: { kind: "video" },
    });
    expect(attachmentFromFile(audio("lecture.m4a", "audio/x-m4a", 25 * 1024 * 1024 + 1))).toEqual({
      error: "lecture.m4a is too large. Recordings must be under 25 MB. Trim or compress it.",
    });
  });

  it("turns away audio the transcription service does not take", () => {
    expect(attachmentFromFile(audio("lecture.aac", "audio/aac"))).toEqual({
      error:
        "lecture.aac isn't a supported file. Use a PDF, Word, PowerPoint, or Excel document, a photo, a video, or a recording.",
    });
  });
});

describe("attachmentFromFile: photos and screenshots", () => {
  const image = (name: string, type: string, bytes = 1.2 * 1024 * 1024) => {
    const file = new File([], name, { type });
    Object.defineProperty(file, "size", { value: bytes });
    return file;
  };

  it.each([
    ["whiteboard.png", "image/png"],
    ["IMG_2034.jpg", "image/jpeg"],
    ["notes.jpeg", "image/jpeg"],
    ["screen.webp", "image/webp"],
    ["diagram.gif", "image/gif"],
    // A screenshot pasted from the clipboard.
    ["image.png", "image/png"],
  ])("takes %s as an image attachment", (name, type) => {
    const result = attachmentFromFile(image(name, type));
    expect(result).toMatchObject({ attachment: { kind: "image" } });
    if (!("attachment" in result)) throw new Error("expected an attachment");
    expect(attachmentIcon(result.attachment)).toBe("ri-image-line");
    expect(attachmentTitle(result.attachment)).toBe(name);
    expect(attachmentDetail(result.attachment)).toBe("Photo · 1.2 MB");
  });

  it("gives each image its own attachment", () => {
    const first = attachmentFromFile(image("a.png", "image/png"));
    const second = attachmentFromFile(image("b.png", "image/png"));
    if (!("attachment" in first) || !("attachment" in second)) throw new Error("expected attachments");
    expect(first.attachment.id).not.toBe(second.attachment.id);
  });

  it("caps an image at 10 MB, with a message that says so", () => {
    expect(attachmentFromFile(image("scan.png", "image/png", 10 * 1024 * 1024))).toMatchObject({
      attachment: { kind: "image" },
    });
    expect(attachmentFromFile(image("scan.png", "image/png", 10 * 1024 * 1024 + 1))).toEqual({
      error: "scan.png is too large. Photos must be under 10 MB.",
    });
  });

  it("says what to do with a HEIC photo", () => {
    expect(attachmentFromFile(image("IMG_2034.HEIC", "image/heic"))).toEqual({
      error: "IMG_2034.HEIC is a HEIC photo, which isn't supported. Save it as a JPEG or PNG first.",
    });
    expect(attachmentFromFile(image("IMG_2034.heic", ""))).toMatchObject({
      error: expect.stringContaining("HEIC photo"),
    });
  });

  it("names a new deck after the message, not the camera's file name", () => {
    const result = attachmentFromFile(image("IMG_2034.jpg", "image/jpeg"));
    if (!("attachment" in result)) throw new Error("expected an attachment");
    expect(suggestDeckName([result.attachment], "Enzyme kinetics")).toBe("Enzyme kinetics");
    expect(suggestDeckName([result.attachment], "")).toBe("Photo notes");
  });
});

describe("suggestDeckName", () => {
  it("names a deck after the message when there are no sources", () => {
    expect(suggestDeckName([], "The light reactions of photosynthesis")).toBe(
      "The light reactions of photosynthesis",
    );
  });

  it("names a deck after pasted text", () => {
    expect(
      suggestDeckName(
        [{ id: "a", kind: "text", text: "Memory has three stages. Encoding comes first." }],
        "Focus on encoding",
      ),
    ).toBe("Memory has three stages");
  });
});
