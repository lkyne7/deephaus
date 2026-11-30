import { beforeEach, describe, expect, it, vi } from "vitest";
const { openaiCreate, anthropicStream } = vi.hoisted(() => ({ openaiCreate: vi.fn(), anthropicStream: vi.fn() }));
vi.mock("../../packages/llm/node_modules/openai/index.mjs", () => ({ default: class { chat = { completions: { create: openaiCreate } }; } }));
vi.mock("../../packages/llm/node_modules/@anthropic-ai/sdk/index.mjs", () => ({ default: class { beta = { messages: { stream: anthropicStream } }; } }));
import { generateCardsFromChunks, generateCardsFromTopic } from "../../packages/llm/src/generate";
import { buildSystemPrompt, buildTopicSystemPrompt, styleGuidanceBlock } from "../../packages/llm/src/prompts";
import { writeCardsSystem, WRITE_CARDS_SYSTEM } from "../../packages/llm/src/card-writer";
import {
  buildStyleProfileUser,
  distillStylePreferences,
  fallbackStylePreferences,
} from "../../packages/llm/src/style-profile";
import {
  cleanStyleGuidance,
  clozeShape,
  countWords,
  deckStyleNotes,
  editTendencyNotes,
  hasGenerationStyle,
  measureDeckStyle,
  measureEditTendencies,
  parseGenerationSettings,
  parseGenerationStyle,
  selectStyleExamples,
  usableStyleSignals,
  type GenerationStyle,
  type StyleCard,
  type StyleSignal,
} from "../../packages/shared/src/index";

const settings = parseGenerationSettings({ cardTypes: ["basic", "cloze"] });
const cloze = (cloze_text: string, extra: string | null = null): StyleCard => ({ type: "cloze", cloze_text, extra });
const basic = (front: string, back: string): StyleCard => ({ type: "basic", front, back });

function edited(before: StyleCard, after: StyleCard, projectId = "deck-1", at = "2026-11-30T10:00:00Z"): StyleSignal {
  return { kind: "edited", projectId, before, after, at };
}
function deleted(before: StyleCard, projectId = "deck-1", at = "2026-11-30T11:00:00Z"): StyleSignal {
  return { kind: "deleted", projectId, before, at };
}

describe("reading a card's style", () => {
  it("counts cloze deletions, numbers, hidden words and hints", () => {
    const shape = clozeShape("The {{c1::left ventricle::chamber}} pumps blood into the {{c2::aorta}} and {{c2::body}}.");
    expect(shape).toEqual({ deletions: 3, ordinals: 2, answerWords: [2, 1, 1], hinted: 1 });
    expect(clozeShape("No deletions here").deletions).toBe(0);
  });

  it("counts words as a reader sees them", () => {
    expect(countWords("The **{{c1::mitochondria::organelle}}** is the <b>powerhouse</b>")).toBe(5);
    expect(countWords("Look ![diagram](https://x.test/a.png)")).toBe(1);
    expect(countWords(null)).toBe(0);
  });
});

describe("a deck's style", () => {
  const terseClozeDeck = [
    cloze("The {{c1::amygdala}} processes fear."),
    cloze("{{c1::Dopamine}} drives reward-seeking behaviour."),
    cloze("The {{c1::hippocampus}} forms new long-term memories."),
    cloze("{{c1::Serotonin}} helps regulate mood and sleep."),
    cloze("Broca's area sits in the {{c1::frontal}} lobe."),
  ];

  it("describes single-deletion cloze cards", () => {
    const notes = deckStyleNotes(measureDeckStyle(terseClozeDeck));
    expect(notes).toContain("Cloze cards have 1 deletion each.");
    expect(notes).toContain("A deletion hides a single word, term or number.");
    expect(notes).toContain("Extra is left empty on cloze cards.");
    expect(notes.join(" ")).not.toMatch(/Fronts|Answers/);
  });

  it("describes grouped multi-deletion cards with Extra notes", () => {
    const cards = Array.from({ length: 6 }, (_, index) =>
      cloze(`Item ${index}: {{c1::alpha beta}} is paired with {{c1::gamma delta}} and {{c1::epsilon zeta}}.`, "Seen in lecture 4."),
    );
    const notes = deckStyleNotes(measureDeckStyle(cards));
    expect(notes).toContain("Cloze cards have 3 deletions each.");
    expect(notes).toContain("Deletions on one card share a number (all {{c1::…}}), so they are hidden together.");
    expect(notes).toContain("Most cloze cards carry a note in Extra.");
  });

  it("tells a vocabulary deck from a question deck", () => {
    const vocab = ["perro", "gato", "casa", "libro", "mesa"].map((word, index) => basic(word, `word ${index}`));
    expect(deckStyleNotes(measureDeckStyle(vocab))).toContain("Fronts are a bare term or short prompt, not a full question.");

    const questions = Array.from({ length: 5 }, (_, index) =>
      basic(`What is the main function of organ number ${index}?`, "It filters blood and removes waste from the body every day."),
    );
    const notes = deckStyleNotes(measureDeckStyle(questions));
    expect(notes[0]).toMatch(/^Fronts are full questions of about \d+ words\.$/);
    expect(notes[1]).toMatch(/^Answers are one short sentence/);
  });

  it("says nothing about a type with too few cards, or about image occlusion", () => {
    const cards: StyleCard[] = [
      cloze("The {{c1::amygdala}} processes fear."),
      basic("What is fear?", "An emotion"),
      { type: "image-occlusion", front: "Heart diagram" },
    ];
    expect(measureDeckStyle(cards).cards).toBe(2);
    expect(deckStyleNotes(measureDeckStyle(cards))).toEqual([]);
  });

  it("picks typical examples, split by type, without media or outliers", () => {
    const cards = [
      ...terseClozeDeck,
      cloze(`A very long card ${"word ".repeat(120)} {{c1::end}}`),
      cloze("See ![scan](https://x.test/a.png) {{c1::tumour}}"),
      basic("What does the amygdala process?", "Fear"),
      basic("What does the hippocampus form?", "Long-term memories"),
    ];
    const examples = selectStyleExamples(cards, 4);
    expect(examples).toHaveLength(4);
    expect(examples.filter((example) => example.type === "cloze").length).toBe(3);
    expect(examples.filter((example) => example.type === "basic").length).toBe(1);
    expect(examples.every((example) => (example.cloze_text ?? example.front ?? "").length < 120)).toBe(true);
    expect(JSON.stringify(examples)).not.toContain("x.test");
  });
});

describe("the learner's edits", () => {
  const trims = [
    edited(cloze("The {{c1::amygdala}} processes {{c2::fear}} in the {{c3::limbic system}}."), cloze("The {{c1::amygdala}} processes fear in the limbic system.")),
    edited(cloze("{{c1::Dopamine}} drives {{c2::reward-seeking}} behaviour."), cloze("{{c1::Dopamine}} drives reward-seeking behaviour.")),
    edited(cloze("The {{c1::hippocampus}} forms {{c2::long-term}} memories."), cloze("The {{c1::hippocampus}} forms long-term memories.")),
    edited(cloze("{{c1::Serotonin}} regulates {{c2::mood}}."), cloze("{{c1::Serotonin}} regulates mood.", "Low in depression.")),
  ];

  it("notices deletions being cut back", () => {
    const tendencies = measureEditTendencies(trims);
    expect(tendencies).toMatchObject({ edits: 4, clozeEdits: 4, fewerDeletions: 4, moreDeletions: 0, deletionsAfter: 1 });
    expect(editTendencyNotes(tendencies)).toEqual([
      "Use fewer cloze deletions: the learner cuts them back to about 1 per card.",
    ]);
  });

  it("notices shorter answers, type changes and added notes", () => {
    const long = "It is the part of the brain that is responsible for processing fear and other emotions.";
    const signals = [
      edited(basic("What does the amygdala do?", long), basic("What does the amygdala do?", "Processes fear")),
      edited(basic("What does the thalamus do?", long), basic("What does the thalamus do?", "Relays senses")),
      edited(basic("What does the cerebellum do?", long), basic("What does the cerebellum do?", "Coordinates movement")),
    ];
    expect(editTendencyNotes(measureEditTendencies(signals))).toContain("Keep answers shorter: the learner trims them.");

    const conversions = [1, 2, 3].map((n) =>
      edited(basic(`What is term ${n}?`, `Definition ${n}`), cloze(`Term ${n} is {{c1::definition ${n}}}.`, "From chapter 2.")),
    );
    const notes = editTendencyNotes(measureEditTendencies(conversions));
    expect(notes.join(" ")).toMatch(/turns question-and-answer cards into cloze cards/);
    expect(notes).toContain("Add a short note in Extra: the learner often adds one.");
  });

  it("needs three consistent edits before it says anything", () => {
    expect(editTendencyNotes(measureEditTendencies(trims.slice(0, 2)))).toEqual([]);
  });

  it("ignores whitespace-only edits and bulk clear-outs", () => {
    const noop = edited(basic("Q?", "A"), basic("Q? ", " A"));
    const bulk = Array.from({ length: 12 }, (_, index) => deleted(basic(`Q${index}?`, "A"), "deck-1", "2026-11-30T12:00:00Z"));
    // The phone uploads a bulk delete one row at a time, milliseconds apart.
    const phoneBulk = Array.from({ length: 10 }, (_, index) =>
      deleted(basic(`P${index}?`, "A"), "deck-1", `2026-11-30T12:02:00.${String(index * 90).padStart(3, "0")}Z`),
    );
    const single = deleted(basic("Who ran the 1971 study?", "Zimbardo"), "deck-1", "2026-11-30T12:05:00Z");
    const another = deleted(basic("When was the study run?", "1971"), "deck-1", "2026-11-30T12:05:30Z");
    expect(usableStyleSignals([noop, ...bulk, ...phoneBulk, single, another])).toEqual([single, another]);
  });
});

describe("the learned style in prompts", () => {
  const style: GenerationStyle = {
    learner: ["Use one cloze deletion per card, hiding only the key term."],
    deck: {
      name: 'Psych "101"',
      learned: ["Skip cards about researcher names and dates."],
      notes: ["Cloze cards have 1 deletion each."],
      examples: [
        { type: "cloze", cloze_text: "The {{c1::amygdala}} processes fear." },
        { type: "basic", front: "What does the amygdala process?", back: "Fear" },
      ],
    },
  };

  it("adds nothing without a style", () => {
    expect(styleGuidanceBlock(undefined)).toBe("");
    expect(styleGuidanceBlock({ learner: [], deck: { notes: [] } })).toBe("");
    expect(buildSystemPrompt(settings, { style: null })).toBe(buildSystemPrompt(settings));
    expect(writeCardsSystem(null)).toBe(WRITE_CARDS_SYSTEM);
  });

  it("puts the learner, the deck and its examples after the quality rules", () => {
    const prompt = buildSystemPrompt(settings, { style });
    expect(prompt.indexOf("Learned style.")).toBeGreaterThan(prompt.indexOf("Card quality rules"));
    expect(prompt).toContain("- Use one cloze deletion per card, hiding only the key term.");
    expect(prompt).toContain(`The deck these cards are going into ("Psych '101'"):`);
    expect(prompt).toContain("- Skip cards about researcher names and dates.");
    expect(prompt).toContain("1. [cloze] The {{c1::amygdala}} processes fear.");
    expect(prompt).toContain("2. [basic] Front: What does the amygdala process? | Back: Fear");
    expect(buildTopicSystemPrompt(settings, { style })).toContain("Learned style.");
    expect(writeCardsSystem(style)).toContain("Learned style.");
  });

  it("only shows examples of the type a pass is writing", () => {
    const basicPass = buildSystemPrompt(settings, { style, forceType: "basic" });
    expect(basicPass).toContain("[basic] Front:");
    expect(basicPass).not.toContain("[cloze] The");
  });

  it("drops malformed or oversized style that crossed the network", () => {
    expect(parseGenerationStyle(null)).toBeUndefined();
    expect(parseGenerationStyle({ learner: "nope", deck: { notes: [] } })).toBeUndefined();
    const parsed = parseGenerationStyle({
      learner: ["  - Keep answers short. ", "Keep answers short.", "x".repeat(500), 42],
      deck: { name: " Bio ", notes: ["Cloze cards have 1 deletion each."], examples: [{ type: "cloze", cloze_text: "no deletion" }, { type: "basic", front: "Q?", back: "A" }] },
    });
    expect(parsed).toEqual({
      learner: ["Keep answers short."],
      deck: { name: "Bio", notes: ["Cloze cards have 1 deletion each."], examples: [{ type: "basic", front: "Q?", back: "A" }] },
    });
    expect(hasGenerationStyle(parsed)).toBe(true);
    expect(cleanStyleGuidance(Array.from({ length: 20 }, (_, index) => `Rule ${index}`))).toHaveLength(6);
  });
});

describe("generation runs with a learned style", () => {
  const card = { type: "basic", front: "What does the amygdala process?", back: "Fear", clozeText: null, extra: null, sourceQuote: null, tags: [] };
  const chunk = { index: 0, sourceRef: "Notes::Chunk1", text: "The amygdala processes fear. ".repeat(40) };
  const style: GenerationStyle = { learner: ["Keep answers to a single word."] };

  beforeEach(() => {
    openaiCreate.mockReset();
    anthropicStream.mockReset();
    openaiCreate.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ cards: [card] }) } }], usage: { total_tokens: 10 } });
  });

  it("sends it with every chunk and topic request", async () => {
    const basicOnly = parseGenerationSettings({ cardTypes: ["basic"] });
    await generateCardsFromChunks([chunk], basicOnly, { apiKey: "k" }, undefined, { style });
    await generateCardsFromTopic("The amygdala", basicOnly, { apiKey: "k" }, { style });
    expect(openaiCreate).toHaveBeenCalledTimes(2);
    for (const call of openaiCreate.mock.calls) {
      expect(call[0].messages[0].content).toContain("- Keep answers to a single word.");
    }
  });

  it("sends none when adaptive generation is off", async () => {
    await generateCardsFromChunks([chunk], parseGenerationSettings({ cardTypes: ["basic"] }), { apiKey: "k" });
    expect(openaiCreate.mock.calls[0]![0].messages[0].content).not.toContain("Learned style");
  });
});

describe("learning preferences from edits", () => {
  const signals: StyleSignal[] = [
    edited(cloze("The {{c1::amygdala}} processes {{c2::fear}}."), cloze("The {{c1::amygdala}} processes fear.")),
    edited(cloze("{{c1::Dopamine}} drives {{c2::reward}}."), cloze("{{c1::Dopamine}} drives reward.")),
    edited(cloze("The {{c1::hippocampus}} forms {{c2::memories}}."), cloze("The {{c1::hippocampus}} forms memories.")),
    deleted(basic("Who ran the Stanford prison experiment?", "Philip Zimbardo")),
    edited(basic("Hola means?", "Hello, a greeting"), basic("Hola", "Hello"), "deck-2"),
  ];
  const evidence = {
    deck: { id: "deck-1", name: "Psych 101" },
    deckNames: { "deck-2": "Spanish" },
    signals,
    handWritten: [basic("What is classical conditioning?", "Learning by association")],
    deckInstructions: ["Focus on brain regions", "focus on brain regions"],
    previous: { learner: ["Keep answers short."], deck: [] },
  };

  beforeEach(() => {
    openaiCreate.mockReset();
    anthropicStream.mockReset();
  });

  it("lays the evidence out by deck", () => {
    const user = buildStyleProfileUser(evidence);
    expect(user).toContain('This deck: "Psych 101"');
    // Newest first: the deletion happened after the edits.
    expect(user).toContain("1. DELETED basic card\n   front: Who ran the Stanford prison experiment?");
    expect(user).toMatch(/\d\. EDITED cloze card\n {3}before:\n {5}text: The \{\{c1::amygdala\}\} processes \{\{c2::fear\}\}\.\n {3}after:/);
    expect(user).toContain("WRITTEN BY HAND basic card");
    expect(user).toContain("EDITED basic card (deck: Spanish)");
    expect(user.match(/focus on brain regions/gi)).toHaveLength(1);
    expect(user).toContain("Counted across this deck's edits:\n- Use fewer cloze deletions");
    expect(user).toContain("Preferences on file for the learner:\n- Keep answers short.");
    expect(user).toContain("Preferences on file for this deck:\n(none)");
  });

  it("asks the helper model and tidies its answer", async () => {
    anthropicStream.mockReturnValue({
      finalMessage: async () => ({
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify({
          learner: ["Use one cloze deletion per card.", "Keep answers short."],
          deck: ["Use one cloze deletion per card.", "Skip cards about researcher names."],
        }) }],
        usage: { input_tokens: 900, output_tokens: 60, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      }),
    });
    const result = await distillStylePreferences(evidence, { apiKey: "", anthropicApiKey: "a" }, {});
    expect(result).toEqual({
      learner: ["Use one cloze deletion per card.", "Keep answers short."],
      deck: ["Skip cards about researcher names."],
      tokenUsage: 960,
      distilled: true,
    });
    const request = anthropicStream.mock.calls[0]![0];
    expect(request.model).toBe("claude-haiku-5-5");
    expect(request.system[0].text).toContain("Only write a preference that at least two pieces of evidence agree on");
    expect(request.system[0].text).toContain("A typed instruction was a request for one run.");
  });

  it("falls back to counting when the model fails or there is no key", async () => {
    anthropicStream.mockImplementation(() => { throw new Error("overloaded"); });
    const failed = await distillStylePreferences(evidence, { apiKey: "", anthropicApiKey: "a" }, {});
    expect(failed).toMatchObject({ learner: ["Keep answers short."], distilled: false });
    expect(failed.deck[0]).toMatch(/^Use fewer cloze deletions/);

    const fresh = fallbackStylePreferences({ ...evidence, previous: undefined });
    expect(fresh.learner[0]).toMatch(/^Use fewer cloze deletions/);
    expect(fresh.deck).toEqual([]);
    expect((await distillStylePreferences(evidence, { apiKey: "" }, {})).distilled).toBe(false);
    expect(anthropicStream).toHaveBeenCalledTimes(1);
  });
});
