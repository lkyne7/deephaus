import { describe, expect, it } from "vitest";
import { cardTextForSpeech } from "../../packages/shared/src/card-content";
import { buildQuizletExport } from "../../packages/shared/src/quizlet-export";

/** `<` starts a tag only before a letter, `/` or `!`, as in a browser. */
describe("comparison signs in a card", () => {
  it("stay in a Quizlet export", () => {
    const { text } = buildQuizletExport([
      { type: "basic", front: "5 < 7 & 8 > 2", back: "<b>true</b> if pH <7.35 or >7.45" },
      { type: "cloze", cloze_text: "Normal is {{c1::3.5 < K < 5}} and > 0" },
    ]);
    expect(text.split("\n")).toEqual([
      "5 < 7 & 8 > 2\ttrue if pH <7.35 or >7.45",
      "Normal is [...] and > 0\t3.5 < K < 5",
    ]);
  });

  it("are read aloud with the words between them", () => {
    expect(cardTextForSpeech("<p>5 < 7 and 8 > 2</p>")).toContain("7 and 8");
  });
});
