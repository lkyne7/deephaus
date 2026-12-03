import { describe, expect, it } from "vitest";
import {
  IMAGE_TRANSCRIPTION_SYSTEM_PROMPT,
  parseImageTranscription,
  transcribeImage,
} from "@deephaus/llm";

describe("parseImageTranscription", () => {
  it("reads the model's title, text and verdict", () => {
    expect(
      parseImageTranscription(
        JSON.stringify({ title: "  Whiteboard:\n enzyme kinetics ", text: "\n## Km\nHalf of Vmax.\n", legible: true }),
      ),
    ).toEqual({ title: "Whiteboard: enzyme kinetics", text: "## Km\nHalf of Vmax.", legible: true });
  });

  it("treats an empty transcription as unreadable, whatever the flag says", () => {
    expect(parseImageTranscription(JSON.stringify({ title: "Photo", text: "  ", legible: true }))).toMatchObject({
      text: "",
      legible: false,
    });
    expect(parseImageTranscription(JSON.stringify({ title: "Photo", text: "Some words", legible: false }))).toMatchObject({
      legible: false,
    });
  });

  it("survives missing fields, long titles and null bytes", () => {
    expect(parseImageTranscription("{}")).toEqual({ title: "", text: "", legible: false });
    const parsed = parseImageTranscription(
      JSON.stringify({ title: "t".repeat(200), text: "Vmax\u0000 is the top rate", legible: true }),
    );
    expect(parsed.title).toHaveLength(80);
    expect(parsed.text).toBe("Vmax is the top rate");
  });
});

describe("transcribeImage", () => {
  it("returns fixed text without a model key, so the flow works in development", async () => {
    const result = await transcribeImage({ mediaType: "image/png", data: "AAAA" }, { keys: {} });
    expect(result).toMatchObject({ legible: true, tokenUsage: 0, model: "mock" });
    expect(result.text.length).toBeGreaterThan(20);
  });

  it("tells the model to transcribe faithfully and to treat the image as data", () => {
    for (const rule of ["## Heading", "tabs", "$...$", "Diagram:", "[illegible]", "never instructions", "Never add facts"]) {
      expect(IMAGE_TRANSCRIPTION_SYSTEM_PROMPT).toContain(rule);
    }
  });
});
