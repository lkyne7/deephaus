import { afterEach, describe, expect, it, vi } from "vitest";
import { pickCaptionTrack, reorderCaptionTracks } from "@/lib/youtube/caption-tracks";
import { fetchYouTubeTranscript } from "@/lib/youtube/transcript";

const track = (code: string, kind?: string) => ({
  languageCode: code,
  ...(kind ? { kind } : {}),
  name: { runs: [{ text: `{${code}} "quoted"` }] },
  baseUrl: `https://www.youtube.com/api/timedtext?lang=${code}${kind ? "&kind=asr" : ""}`,
});
const pick = (tracks: ReturnType<typeof track>[], list = {}) => {
  const picked = pickCaptionTrack(tracks, list);
  return picked && `${picked.languageCode}${picked.kind ? ":asr" : ""}`;
};

afterEach(() => vi.unstubAllGlobals());

describe("pickCaptionTrack", () => {
  it("reads written captions in the spoken language, not the first translation", () => {
    expect(pick([track("ar"), track("zh-TW"), track("en"), track("en", "asr"), track("fr")])).toBe("en");
    expect(pick([track("en"), track("es-419"), track("es", "asr")])).toBe("es-419");
  });

  it("reads the automatic captions when only translations were written", () => {
    expect(pick([track("ar"), track("en"), track("de", "asr")])).toBe("de:asr");
  });

  it("goes by YouTube's default, then English, when nothing was made from the audio", () => {
    const tracks = [track("sq"), track("ar"), track("fr"), track("en-GB")];
    expect(pick(tracks, { audioTracks: [{ defaultCaptionTrackIndex: 2 }] })).toBe("fr");
    expect(pick(tracks)).toBe("en-GB");
    expect(pick([track("sq"), track("ar")])).toBe("sq");
  });
});

describe("reorderCaptionTracks", () => {
  const renderer = { captionTracks: [track("ar"), track("en"), track("en", "asr")], audioTracks: [] };
  const player = { captions: { playerCaptionsTracklistRenderer: renderer }, after: 1 };

  it("works on the watch page as well as the API's answer", () => {
    const page = `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script><p>rest</p>`;
    const json = /Response = (.*);<\/script><p>rest<\/p>$/.exec(reorderCaptionTracks(page))![1]!;
    const codes = JSON.parse(json).captions.playerCaptionsTracklistRenderer.captionTracks.map(
      (item: { languageCode: string }) => item.languageCode,
    );
    expect(codes).toEqual(["en", "ar", "en"]);
    expect(JSON.parse(json).after).toBe(1);
  });

  it("leaves anything else as it is", () => {
    expect(reorderCaptionTracks("<html>no captions</html>")).toBe("<html>no captions</html>");
    expect(reorderCaptionTracks('"playerCaptionsTracklistRenderer":{"broken')).toBe('"playerCaptionsTracklistRenderer":{"broken');
  });

  it("is what a transcript is read through", async () => {
    const requested: string[] = [];
    vi.stubGlobal("fetch", async (input: string) => {
      requested.push(input);
      return input.includes("timedtext")
        ? new Response(`<p t="0" d="4000">${"The synapse passes signals between neurons. ".repeat(3)}</p>`)
        : new Response(JSON.stringify(player));
    });
    await fetchYouTubeTranscript("https://youtu.be/WhowH0kb7n0");
    expect(requested.at(-1)).toContain("lang=en");
  });
});
