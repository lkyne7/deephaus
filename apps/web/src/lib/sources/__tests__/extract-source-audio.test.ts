import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { reserveAiCredits, settleAiCredits, releaseAiCredits, transcribeMedia } = vi.hoisted(() => ({
  reserveAiCredits: vi.fn(),
  settleAiCredits: vi.fn(),
  releaseAiCredits: vi.fn(),
  transcribeMedia: vi.fn(),
}));

vi.mock("@/lib/credits/service", () => ({ reserveAiCredits, settleAiCredits, releaseAiCredits }));
vi.mock("@/lib/video/transcribe", () => ({
  transcriptionUsesPaidProvider: () => true,
  transcribeMedia,
}));

import { extractSourceFromFile } from "@/lib/sources/extract-source";

/** A silent WAV of the given length: 8 kHz, mono, 8-bit, so a minute is 480 KB. */
function wav(seconds: number): Buffer {
  const sampleRate = 8000;
  const dataBytes = seconds * sampleRate;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28); // bytes a second
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits a sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(dataBytes, 0x80)]);
}

const creditContext = {
  userId: "00000000-0000-4000-8000-000000000001",
  idempotencyKey: "video-transcription:test",
};

describe("an audio recording as a source", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reserveAiCredits.mockResolvedValue({ id: "credit-1" });
    settleAiCredits.mockResolvedValue({ id: "credit-1", status: "settled" });
    transcribeMedia.mockResolvedValue({ text: "Today we cover enzyme kinetics.", segmentCount: 0 });
  });

  // music-metadata is real here: the length it reads is what the person is charged for.
  it.each([
    ["with its own type", "audio/wav"],
    ["with no type at all", ""],
  ])("is transcribed like a video and charged by its length, %s", async (_label, mimeType) => {
    const recording = wav(90);
    const result = await extractSourceFromFile(recording, "lecture.wav", mimeType, { creditContext });

    expect(result).toEqual({ sourceType: "video", text: "Today we cover enzyme kinetics.", pageCount: 0 });
    expect(transcribeMedia).toHaveBeenCalledWith(recording, "lecture.wav");
    expect(reserveAiCredits).toHaveBeenCalledWith(
      expect.objectContaining({
        ...creditContext,
        action: "video_transcription",
        // 90 seconds is two started minutes at 6 credits each.
        reservedCredits: 12,
      }),
    );
    expect(settleAiCredits).toHaveBeenCalledWith({ ...creditContext, chargedCredits: 12 });
  });

  it("refuses audio the transcription service does not take", async () => {
    await expect(
      extractSourceFromFile(Buffer.from("aac"), "lecture.aac", "audio/aac", { creditContext }),
    ).rejects.toThrow("Unsupported file type");
    expect(transcribeMedia).not.toHaveBeenCalled();
    expect(reserveAiCredits).not.toHaveBeenCalled();
  });
});
