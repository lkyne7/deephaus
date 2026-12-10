/**
 * YouTube lists a video's caption tracks by language name, translations and
 * all, and the caption library reads the first one: an English lecture with an
 * Arabic translation came back in Arabic. `spokenLanguageFetch` puts the track
 * in the language being spoken first before the library sees the list.
 */
type CaptionTrack = { languageCode?: string; kind?: string };
type TrackList = {
  captionTracks?: CaptionTrack[];
  audioTracks?: Array<{ defaultCaptionTrackIndex?: number }>;
  defaultAudioTrackIndex?: number;
};

const base = (code: string | undefined) => (code ?? "").toLowerCase().split("-")[0];
const isAutomatic = (track: CaptionTrack) => track.kind === "asr";

/** The track to read: written captions in the spoken language, else the automatic ones. */
export function pickCaptionTrack<T extends CaptionTrack>(tracks: T[], list: TrackList = {}): T | undefined {
  // Automatic captions are made from the audio, so their language is the spoken one.
  const automatic = tracks.find(isAutomatic);
  if (automatic) {
    const written = tracks.filter((track) => !isAutomatic(track));
    return (
      written.find((track) => track.languageCode === automatic.languageCode) ??
      written.find((track) => base(track.languageCode) === base(automatic.languageCode)) ??
      automatic
    );
  }
  const audio = list.audioTracks?.[list.defaultAudioTrackIndex ?? 0] ?? list.audioTracks?.[0];
  const youtubeDefault = audio?.defaultCaptionTrackIndex;
  return (
    (youtubeDefault === undefined ? undefined : tracks[youtubeDefault]) ??
    tracks.find((track) => base(track.languageCode) === "en") ??
    tracks[0]
  );
}

function withSpokenFirst(list: TrackList): CaptionTrack[] | null {
  const tracks = list.captionTracks;
  if (!Array.isArray(tracks) || tracks.length < 2) return null;
  const picked = pickCaptionTrack(tracks, list);
  return picked ? [picked, ...tracks.filter((track) => track !== picked)] : null;
}

/** The JSON object that starts at `start`, or null when it doesn't close. */
function objectAt(text: string, start: number): string | null {
  let depth = 0;
  let quoted = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && (depth -= 1) === 0) return text.slice(start, index + 1);
  }
  return null;
}

const LIST_KEY = '"playerCaptionsTracklistRenderer":';

/** The same player data (the API's JSON, or the watch page holding it) with the spoken track first. */
export function reorderCaptionTracks(body: string): string {
  const key = body.indexOf(LIST_KEY);
  if (key < 0) return body;
  const start = body.indexOf("{", key + LIST_KEY.length);
  const source = start < 0 ? null : objectAt(body, start);
  if (!source) return body;
  try {
    const list = JSON.parse(source) as TrackList;
    const captionTracks = withSpokenFirst(list);
    if (!captionTracks) return body;
    return body.slice(0, start) + JSON.stringify({ ...list, captionTracks }) + body.slice(start + source.length);
  } catch {
    return body;
  }
}

/** `fetch` for the caption library. */
export const spokenLanguageFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!response.ok || !/\/(youtubei\/v1\/player|watch)\b/.test(url)) return response;
  return new Response(reorderCaptionTracks(await response.text()), { status: response.status });
};
