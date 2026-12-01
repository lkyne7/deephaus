import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchTranscript } = vi.hoisted(() => ({ fetchTranscript: vi.fn() }));
vi.mock("youtube-transcript", () => ({
  YoutubeTranscript: { fetchTranscript },
  YoutubeTranscriptError: class YoutubeTranscriptError extends Error {},
}));

import { fetchYouTubeTranscript } from "@/lib/youtube/transcript";

const URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
const sentence = "The mitochondria is the powerhouse of the cell.";
const timestamps = (text: string) => [...text.matchAll(/--- (\d+:\d{2}(?::\d{2})?) ---/g)].map((match) => match[1]);

describe("YouTube transcript timestamps", () => {
  beforeEach(() => fetchTranscript.mockReset());

  it("reads the millisecond caption format", async () => {
    fetchTranscript.mockResolvedValue(
      Array.from({ length: 40 }, (_, index) => ({ text: sentence, offset: index * 4000, duration: 4000 })),
    );
    const result = await fetchYouTubeTranscript(URL);
    expect(timestamps(result.text)).toEqual(["0:00", "0:48", "1:36", "2:24"]);
    expect(result.segmentCount).toBe(4);
  });

  it("reads the seconds caption format", async () => {
    fetchTranscript.mockResolvedValue(
      Array.from({ length: 40 }, (_, index) => ({ text: sentence, offset: index * 4.2, duration: 4.2 })),
    );
    const result = await fetchYouTubeTranscript(URL);
    expect(timestamps(result.text)).toEqual(["0:00", "0:46", "1:32", "2:18"]);
  });

  it("keeps a seconds transcript in seconds when one caption is held for a minute", async () => {
    fetchTranscript.mockResolvedValue([
      { text: "[Music]", offset: 0, duration: 60 },
      ...Array.from({ length: 30 }, (_, index) => ({ text: sentence, offset: 60 + index * 4, duration: 4 })),
    ]);
    const result = await fetchYouTubeTranscript(URL);
    expect(timestamps(result.text)).toEqual(["0:00", "1:00", "1:48", "2:36"]);
  });
});
