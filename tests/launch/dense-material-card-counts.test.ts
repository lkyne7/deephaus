import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkCardPrompt, chunkGenerationPasses } from "../../packages/llm/src/generate";
import {
  DENSE_CARD_SCALE_MAX,
  DETAIL_LEVEL_CARDS_PER_1K,
  MAX_CARDS_PER_JOB,
  cardDensityScale,
  cardTargetForText,
  countFactRows,
  parseGenerationSettings,
} from "../../packages/shared/src/index";

const fixture = (...parts: string[]) => readFileSync(path.join(__dirname, "../fixtures", ...parts), "utf8");
const words = (count: number, word = "word") => Array(count).fill(word).join(" ");
const PROSE = Array(30)
  .fill("The Estates-General met in 1789 for the first time in over a century, and the argument over how it should vote soon became an argument over who spoke for the nation.")
  .join(" ");

describe("rows of facts", () => {
  it("counts list items, table rows, labelled lines and short equations", () => {
    const notes = [
      "# Alkenes",
      "- Hydrogenation: CH2=CH2 + H2 -> CH3CH3 with a nickel catalyst",
      "2. Bromine water goes from orange to colourless",
      "| Ion | Flame colour |",
      "| --- | --- |",
      "| Li+ | red |",
      "Markovnikov's rule: the hydrogen adds to the carbon with more hydrogens.",
      "F = ma",
      "- Uses",
      "",
      "Alkenes are attacked by electrophiles because the double bond is a region of high electron density, which is why addition is their typical reaction and substitution is not.",
    ].join("\n");
    // The heading, the table rule, the two-word bullet and the paragraph are not rows.
    expect(countFactRows(notes)).toBe(6);
  });

  it("finds none in prose", () => {
    expect(countFactRows(PROSE)).toBe(0);
    expect(cardDensityScale(PROSE)).toBe(1);
    expect(cardDensityScale("")).toBe(1);
    expect(cardDensityScale(null)).toBe(1);
  });
});

describe("how many cards a text should get", () => {
  it("keeps the usual rate for prose", () => {
    expect(cardTargetForText(words(1000), "low")).toBe(2);
    expect(cardTargetForText(words(1000), "medium")).toBe(5);
    expect(cardTargetForText(words(1000), "high")).toBe(10);
  });

  it("gives a row of facts a card of its own at High and one in two at Medium", () => {
    // 15 rows in 1,000 words: more than the 10 and 5 the length alone gives.
    const notes = `${Array(15).fill("- The reagent for this step is sodium borohydride in ethanol").join("\n")}\n\n${words(850)}`;
    expect(Math.round(cardTargetForText(notes, "high"))).toBe(15);
    expect(cardTargetForText(notes, "medium")).toBeCloseTo(7.5, 0);
  });

  it("never goes past three times the usual rate, however many rows there are", () => {
    const slides = Array(300).fill("- One short bullet of four words").join("\n");
    expect(cardDensityScale(slides)).toBe(DENSE_CARD_SCALE_MAX);
    const count = slides.split(/\s+/).length;
    expect(cardTargetForText(slides, "medium")).toBeCloseTo((count / 1000) * DETAIL_LEVEL_CARDS_PER_1K.medium * 3, 5);
  });

  it("treats revision notes as dense and gives them more at every level", () => {
    for (const file of [["chemistry", "organic-reactions.md"], ["chemistry", "qualitative-analysis.md"], ["subjects", "spanish-language.md"]]) {
      const text = fixture(...file);
      expect(cardDensityScale(text), file[1]).toBeGreaterThan(2);
      expect(cardTargetForText(text, "low")).toBeLessThan(cardTargetForText(text, "medium"));
      expect(cardTargetForText(text, "medium")).toBeLessThan(cardTargetForText(text, "high"));
    }
  });
});

describe("the card writer's instructions", () => {
  const settings = parseGenerationSettings({ cardTypes: ["basic"], detailLevel: "medium" });

  it("asks for the usual count from prose and says nothing about density", () => {
    const { system } = chunkCardPrompt({ text: PROSE, sourceRef: "notes", index: 0 }, settings);
    expect(system).toContain("Target roughly 5 cards per 1000 words of source text.\n");
    expect(system).not.toContain("this material is dense");
  });

  it("asks for more from dense notes, with a number, and says to spread them", () => {
    const { system } = chunkCardPrompt({ text: fixture("chemistry", "organic-reactions.md"), sourceRef: "notes", index: 0 }, settings);
    expect(system).toContain("Target roughly 15 cards per 1000 words of source text. That is more than a text of this length usually gets");
    // Asking for a card per row is what once took a passage from 8 cards to 120.
    expect(system).toContain("do not write a card for every line");
    const high = chunkCardPrompt({ text: fixture("chemistry", "organic-reactions.md"), sourceRef: "notes", index: 0 }, { ...settings, detailLevel: "high" });
    expect(high.system).toContain("Target roughly 30 cards per 1000 words");
  });

  it("still splits the count between card types", () => {
    const both = parseGenerationSettings({ cardTypes: ["basic", "cloze"], detailLevel: "medium" });
    const chunk = { text: fixture("chemistry", "organic-reactions.md"), sourceRef: "notes", index: 0 };
    const [first] = chunkGenerationPasses([chunk], both);
    expect(chunkCardPrompt(chunk, both, first).system).toContain("Target roughly 8 cards per 1000 words");
  });

  it("counts dense sections at their higher rate when keeping a huge run under the card cap", () => {
    const dense = { text: Array(2000).fill("- The reagent for this step is sodium borohydride in ethanol").join("\n"), sourceRef: "notes", index: 0 };
    const chunks = Array.from({ length: 200 }, (_, index) => ({ ...dense, index }));
    const high = parseGenerationSettings({ cardTypes: ["basic"], detailLevel: "high" });
    const [pass] = chunkGenerationPasses(chunks, high);
    const expected = chunks.reduce((sum, chunk) => sum + cardTargetForText(chunk.text, "high"), 0);
    expect(expected).toBeGreaterThan(MAX_CARDS_PER_JOB);
    expect(pass!.cardCountScale).toBeCloseTo(MAX_CARDS_PER_JOB / expected, 5);
  });
});
