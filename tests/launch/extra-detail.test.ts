import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkCardPrompt, topicCardPrompt } from "../../packages/llm/src/generate";
import { cardTargetForText, detailFields, parseGenerationSettings } from "../../packages/shared/src/index";

const read = (file: string) => readFileSync(path.join(__dirname, "../fixtures", file), "utf8");
const prose = read("medicine/renal-physiology.md");
const slides = read("medicine/meningitis-slides.md");
const prompt = (text: string, choice: "high" | "extra") =>
  chunkCardPrompt(
    { text, sourceRef: "notes", index: 0 },
    parseGenerationSettings({ cardTypes: ["basic"], ...detailFields(choice) }),
  ).system;
const target = (text: string, choice: "high" | "extra") =>
  Number(/Target roughly (\d+) cards/.exec(prompt(text, choice))?.[1]);

describe("what Extra high asks for", () => {
  it("is four times High for prose, and twice for rows of facts", () => {
    expect(target(prose, "extra")).toBe(4 * target(prose, "high"));
    expect(cardTargetForText(prose, "extra")).toBeCloseTo(4 * cardTargetForText(prose, "high"), 5);
    expect(target(slides, "extra")).toBe(2 * target(slides, "high"));
  });

  it("keeps the number as the limit", () => {
    // Asked to leave nothing out, models wrote up to seven times the target.
    expect(prompt(prose, "extra")).toContain("The target is still the limit");
  });

  it("is said in the prompt, for sources and topics", () => {
    expect(prompt(prose, "extra")).toContain("EXTRA HIGH");
    expect(prompt(prose, "high")).not.toContain("EXTRA HIGH");
    const topic = topicCardPrompt("Heart failure", parseGenerationSettings({ cardTypes: ["basic"], ...detailFields("extra") }));
    expect(topic.system).toContain("exactly 40 cards");
  });
});
