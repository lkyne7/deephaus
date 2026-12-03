import OpenAI, { toFile } from "openai";

const MIN_TEXT_CHARS = 50;

/**
 * OpenAI's speech-to-text model for recorded audio. whisper-1 shuts down on
 * 2027-02-26. gpt-transcribe returns plain text only (no timestamped
 * segments), handles a 27-minute lecture in one request, and takes a prompt.
 */
export const TRANSCRIBE_MODEL = "gpt-transcribe";

/**
 * The most one transcription request may upload: OpenAI's documented 25 MB cap
 * for audio files (the SDK does not check it). Larger files are refused here
 * with a message a person can act on instead of the service's 413.
 */
export const MAX_TRANSCRIPTION_BYTES = 25 * 1024 * 1024;

/** Sound-only uploads are called recordings in messages; everything else is a video. */
function mediaNoun(filename: string): "recording" | "video" {
  return /\.(mp3|m4a|wav|ogg|flac|mpga)$/i.test(filename) ? "recording" : "video";
}

export async function transcribeMedia(
  buffer: Buffer,
  filename: string,
  options: { apiKey?: string; mock?: boolean } = {},
): Promise<{ text: string; segmentCount: number }> {
  const useMock = options.mock ?? !options.apiKey;

  if (useMock) {
    const mock = [
      "This is a mock transcript used when OpenAI is not configured.",
      "",
      "Upload a video or recording with OPENAI_API_KEY set to generate cards from real speech.",
    ].join("\n");
    return { text: mock, segmentCount: 0 };
  }

  if (buffer.length > MAX_TRANSCRIPTION_BYTES) {
    throw new Error(
      `This ${mediaNoun(filename)} is too large to transcribe (max ${MAX_TRANSCRIPTION_BYTES / (1024 * 1024)} MB).`,
    );
  }

  const openai = new OpenAI({ apiKey: options.apiKey! });
  const file = await toFile(buffer, filename);

  const response = await openai.audio.transcriptions.create({
    file,
    model: TRANSCRIBE_MODEL,
    response_format: "json",
  });

  const text = response.text?.trim() ?? "";
  if (text.length < MIN_TEXT_CHARS) {
    throw new Error(`Could not transcribe enough speech from this ${mediaNoun(filename)}.`);
  }
  // gpt-transcribe has no segments, so a video source reports no page count.
  return { text, segmentCount: 0 };
}

/** Words a voice prompt may lean on, so names like DeepHaus and Anki come back spelled right. */
const DICTATION_PROMPT =
  "A student is dictating instructions for making flashcards in Dekki, for example: Make 20 Anki cards on the Krebs cycle.";

/**
 * Transcribe a short spoken prompt to plain text: no timestamps, no minimum
 * length. Returns an empty string when nothing intelligible was said.
 */
export async function transcribeDictation(
  buffer: Buffer,
  filename: string,
  options: { apiKey?: string; mock?: boolean } = {},
): Promise<{ text: string }> {
  const useMock = options.mock ?? !options.apiKey;
  if (useMock) {
    return { text: "Make flashcards on the main ideas of photosynthesis." };
  }

  const openai = new OpenAI({ apiKey: options.apiKey! });
  const transcribe = async (prompt?: string) => {
    const response = await openai.audio.transcriptions.create({
      file: await toFile(buffer, filename),
      model: TRANSCRIBE_MODEL,
      response_format: "json",
      ...(prompt ? { prompt } : {}),
    });
    return response.text?.trim() ?? "";
  };
  const text = await transcribe(DICTATION_PROMPT);
  if (text) return { text };
  // A spelling prompt can lead the model to return nothing for short or
  // quiet speech; one plain pass costs little and saves asking again.
  return { text: await transcribe() };
}
