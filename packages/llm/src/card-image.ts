import OpenAI from "openai";

/**
 * Pictures the deck assistant draws for a card's front or back. One square
 * image a call, at low quality, as WebP, small enough for the card-media bucket's 5 MB limit.
 * GPT-Image-2.6 Flare is OpenAI's fast everyday image model, at the same $30 per
 * 1M image output tokens as gpt-image-2, which shuts down on 2027-02-10.
 */
export const CARD_IMAGE_MODEL = "gpt-image-2.6-flare";
/**
 * Low quality draws in about 10 seconds against about 30 for medium, at a
 * quarter of the price, and still reads clearly at card size.
 */
export const CARD_IMAGE_QUALITY = "low";

/** Longest request kept from the assistant. */
const MAX_PROMPT_CHARS = 1200;

export interface GenerateCardImageOptions {
  /** What to draw, in the assistant's words. */
  prompt: string;
  apiKey?: string;
  /** Overrides CARD_IMAGE_MODEL (OPENAI_IMAGE_MODEL in the app). */
  model?: string;
  mock?: boolean;
  signal?: AbortSignal;
}

export interface GeneratedCardImage {
  bytes: Uint8Array;
  mimeType: "image/webp" | "image/png";
  model: string;
}

/** The request as the image model gets it: the picture asked for, drawn for studying. */
export function cardImagePrompt(prompt: string): string {
  const asked = prompt.replace(/\s+/g, " ").trim().slice(0, MAX_PROMPT_CHARS);
  return [
    `An illustration for a study flashcard: ${asked}`,
    "Draw it accurately and simply, as a textbook figure would: one clear subject, a plain light background, clean flat colours, nothing decorative.",
    "Leave out words, letters, numbers, labels and watermarks unless the request asks for them; if it does, spell them exactly as given.",
  ].join("\n");
}

/** A 1×1 transparent PNG, for mock runs. */
const MOCK_PNG = Uint8Array.from(
  Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64"),
);

export async function generateCardImage(options: GenerateCardImageOptions): Promise<GeneratedCardImage> {
  if (options.mock) return { bytes: MOCK_PNG, mimeType: "image/png", model: "mock" };
  if (!options.apiKey) throw new Error("Image generation isn't set up.");
  const model = options.model?.trim() || CARD_IMAGE_MODEL;
  const client = new OpenAI({ apiKey: options.apiKey });
  const response = await client.images.generate(
    {
      model,
      prompt: cardImagePrompt(options.prompt),
      n: 1,
      size: "1024x1024",
      quality: CARD_IMAGE_QUALITY,
      output_format: "webp",
      output_compression: 82,
    },
    { signal: options.signal },
  );
  const encoded = response.data?.[0]?.b64_json;
  if (!encoded) throw new Error("The image model returned no picture.");
  return { bytes: Uint8Array.from(Buffer.from(encoded, "base64")), mimeType: "image/webp", model };
}
