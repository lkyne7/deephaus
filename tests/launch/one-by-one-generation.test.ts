import { describe, expect, it } from "vitest";
import { GENERATED_CARDS_JSON_SCHEMA, keepsOneByOne, parseCardsResponse } from "../../packages/llm/src/generate";
import { buildSystemPrompt, buildTopicSystemPrompt } from "../../packages/llm/src/prompts";
import { WRITTEN_CARDS_SCHEMA, WRITE_CARDS_SYSTEM } from "../../packages/llm/src/card-writer";
import { parseGenerationSettings } from "../../packages/shared/src/index";

const list = "Virchow's triad: {{c1::stasis}}, {{c1::endothelial injury}} and {{c1::hypercoagulability}}.";
const cloze = (clozeText: string, oneByOne: boolean) => ({
  type: "cloze",
  front: null,
  back: null,
  clozeText,
  extra: null,
  sourceQuote: null,
  tags: [],
  oneByOne,
});

describe("one-by-one generation", () => {
  it("is off unless the run asks for it", () => {
    expect(parseGenerationSettings({}).clozeOneByOne).toBe(false);
    expect(parseGenerationSettings({ clozeOneByOne: true }).clozeOneByOne).toBe(true);
  });

  it("asks every model for the flag", () => {
    const item = GENERATED_CARDS_JSON_SCHEMA.properties.cards.items;
    expect(item.properties.oneByOne).toEqual({ type: "boolean" });
    expect(item.required).toContain("oneByOne");
    expect(WRITTEN_CARDS_SCHEMA.properties.cards.items.required).toContain("one_by_one");
    expect(WRITE_CARDS_SYSTEM).toMatch(/only when the request asks for one-by-one cards/);
  });

  it("explains one-by-one list cards only when they are on", () => {
    const on = buildSystemPrompt({ cardTypes: ["cloze"], clozeOneByOne: true } as never);
    const off = buildSystemPrompt({ cardTypes: ["cloze"] } as never);
    expect(on).toMatch(/One-by-one list cards/);
    expect(on).toMatch(/set oneByOne to true/);
    expect(off).not.toMatch(/One-by-one list cards/);
    expect(off).toMatch(/Set oneByOne to false on every card/);
    expect(buildTopicSystemPrompt({ cardTypes: ["cloze"], clozeOneByOne: true } as never)).toMatch(/One-by-one list cards/);
  });

  it("keeps the flag only on a card where one number hides two or more blanks", () => {
    expect(keepsOneByOne(list, true, true)).toBe(true);
    expect(keepsOneByOne("The {{c1::SA node}} paces the {{c2::heart}}.", true, true)).toBe(false);
    expect(keepsOneByOne(list, false, true)).toBe(false);
    expect(keepsOneByOne(list, true, false)).toBe(false);
  });

  it("drops the flag from a run that didn't ask for it", () => {
    const content = JSON.stringify({ cards: [cloze(list, true)] });
    const on = parseCardsResponse(content, { cardTypes: ["cloze"], clozeOneByOne: true } as never);
    const off = parseCardsResponse(content, { cardTypes: ["cloze"] } as never);
    expect(on.cards[0]).toMatchObject({ type: "cloze", oneByOne: true });
    expect(off.cards[0]?.oneByOne).toBeUndefined();
  });

  it("still reads an answer without the flag", () => {
    const { oneByOne: _drop, ...older } = cloze(list, false);
    const parsed = parseCardsResponse(JSON.stringify({ cards: [older] }), { cardTypes: ["cloze"], clozeOneByOne: true } as never);
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0]?.oneByOne).toBeUndefined();
  });
});
