import { describe, expect, it, vi } from "vitest";
import { MAX_TRANSCRIPTION_BYTES, transcribeMedia } from "../../packages/llm/src/transcribe";

describe("video transcription size limit", () => {
  it("refuses a file larger than one transcription request before sending it", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(
      transcribeMedia(Buffer.alloc(MAX_TRANSCRIPTION_BYTES + 1), "lecture.mp4", { apiKey: "test-key", mock: false }),
    ).rejects.toThrow("This video is too large to transcribe (max 25 MB).");
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
