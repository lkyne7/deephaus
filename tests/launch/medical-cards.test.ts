import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeCardsSystem } from "../../packages/llm/src/card-writer";
import { chunkCardPrompt, topicCardPrompt } from "../../packages/llm/src/generate";
import { MEDICAL_CARD_RULES, MEDICAL_NOTATION_RULES } from "../../packages/llm/src/medical-rules";
import { subjectNotationRules, subjectRules, subjectTutorRules } from "../../packages/llm/src/subject-rules";
import {
  CARD_REGION_OPTIONS,
  MEDICAL_CARD_SCALE,
  TARGET_EXAM_OPTIONS,
  cardDensityScale,
  cardTargetForText,
  looksLikeMedicine,
  parseGenerationSettings,
} from "../../packages/shared/src/index";

const FIXTURES = path.join(__dirname, "../fixtures");
const passages = (dir: string) => readdirSync(path.join(FIXTURES, dir)).filter((file) => file.endsWith(".md"));
const read = (dir: string, file: string) => readFileSync(path.join(FIXTURES, dir, file), "utf8");
const WHAT_TO_TEST = "What medical cards should test";

describe("telling medicine from other subjects", () => {
  it("sees it in every medical passage, from slides to a resident's shorthand", () => {
    expect(passages("medicine").length).toBe(12);
    for (const file of passages("medicine")) expect(looksLikeMedicine(read("medicine", file)), file).toBe(true);
    expect(looksLikeMedicine(read("subjects", "pharmacology.md"))).toBe(true);
  });

  it("leaves the life sciences to the general rules", () => {
    // Rules written for biology lost blind votes to the general ones.
    expect(passages("life-sciences").length).toBe(6);
    for (const file of passages("life-sciences")) {
      const text = read("life-sciences", file);
      expect(looksLikeMedicine(text), file).toBe(false);
      expect(subjectRules(text), file).toBe("");
      expect(cardDensityScale(text), file).toBe(1);
    }
  });

  it("leaves every other subject alone, cell biology and psychology-like topics included", () => {
    const others = passages("subjects").filter((file) => file !== "pharmacology.md");
    expect(others.length).toBeGreaterThan(15);
    for (const file of others) expect(looksLikeMedicine(read("subjects", file)), file).toBe(false);
    for (const file of passages("chemistry")) expect(looksLikeMedicine(read("chemistry", file)), file).toBe(false);
  });

  it("reads a topic line or a single card", () => {
    for (const topic of [
      "Heart failure guidelines",
      "ECG interpretation basics",
      "NCLEX fluid and electrolytes",
      "Top 200 drugs",
      "Brachial plexus injuries",
      "Make 20 cards on warfarin interactions",
      "Crohn's disease vs ulcerative colitis",
      "Ottawa ankle rules",
      "Lithium toxicity",
      "Neuroanatomy of the brainstem",
      "Histology of the kidney",
      "Physiotherapy: rotator cuff rehabilitation",
      "Nutrition: vitamin deficiencies",
      "Dentistry: dental caries",
      "Occupational therapy assessments",
      "Midwifery",
    ]) {
      expect(looksLikeMedicine(topic), topic).toBe(true);
    }
    for (const topic of [
      "The French Revolution",
      "Krebs cycle",
      "Mitosis and meiosis",
      "SN1 vs SN2 reactions",
      "Memory and the brain",
      "Treatment of prisoners of war in World War II",
      "Amino acids: histidine and cytidine",
      "The heart of the matter by Graham Greene",
      "April in Paris",
      "Criminal rehabilitation",
      "Hydrogen fluoride",
      "",
      null,
    ]) {
      expect(looksLikeMedicine(topic), String(topic)).toBe(false);
    }
  });
});

describe("medical rules in prompts", () => {
  const settings = parseGenerationSettings({ cardTypes: ["basic", "cloze"] });
  const system = (text: string, opts = {}) => chunkCardPrompt({ text, sourceRef: "Notes::Chunk1", index: 0 }, settings, opts).system;

  it("join source, topic and chat-written cards only when the material is medical", () => {
    expect(system(read("medicine", "dka-protocol.md"))).toContain(WHAT_TO_TEST);
    expect(system(read("subjects", "history.md"))).not.toContain("medical");
    expect(topicCardPrompt("Heart failure guidelines", settings).system).toContain(WHAT_TO_TEST);
    expect(topicCardPrompt("The Vietnam War", settings).system).not.toContain(WHAT_TO_TEST);
    expect(writeCardsSystem(null, "Deck: Cardiology\nMake 10 cards on beta blockers")).toContain(WHAT_TO_TEST);
    expect(writeCardsSystem(null, "Deck: Psych 101\nMake 10 cards on memory")).not.toContain(WHAT_TO_TEST);
  });

  it("come before the learned style, so the learner's habits still win", () => {
    const prompt = system(read("medicine", "renal-physiology.md"), { style: { learner: ["Keeps answers under ten words."] } });
    expect(prompt.indexOf(WHAT_TO_TEST)).toBeGreaterThan(prompt.indexOf("Card quality rules"));
    expect(prompt.indexOf("Learned style")).toBeGreaterThan(prompt.indexOf(WHAT_TO_TEST));
  });

  it("give rewrites the rules on values and names alone", () => {
    const rules = subjectNotationRules("First-line treatment for anaphylaxis is intramuscular epinephrine 0.5 mg");
    expect(rules).toContain("Never convert, round or supply a value");
    expect(rules).not.toContain(WHAT_TO_TEST);
  });

  it("leave chemistry's rules as they were, and give material that is both subjects both", () => {
    const chemistry = subjectRules(read("chemistry", "redox-electrochemistry.md"));
    expect(chemistry).toContain("What chemistry cards should test");
    expect(chemistry).not.toContain(WHAT_TO_TEST);
    const both = subjectRules(`${read("chemistry", "acids-bases-buffers.md").slice(0, 5000)}\n${read("medicine", "dka-protocol.md")}`);
    expect(both).toContain("What chemistry cards should test");
    expect(both).toContain(WHAT_TO_TEST);
  });

  it("shape the review tutor's explanations", () => {
    expect(subjectTutorRules("Which nerve is injured in wrist drop? Radial nerve")).toContain("This card is medical");
    expect(subjectTutorRules("When was the Battle of Hastings? 1066")).toBe("");
  });

  it("are a short version at the Low quality level", () => {
    // Under the full rules Low's model wrote a third fewer cards and lost blind votes to its own cards without them.
    const low = parseGenerationSettings({ cardTypes: ["basic", "cloze"], qualityLevel: "low" });
    const prompt = chunkCardPrompt({ text: read("medicine", "dka-protocol.md"), sourceRef: "Notes::Chunk1", index: 0 }, low).system;
    expect(prompt).toContain("Never convert, round or supply a value");
    expect(prompt).toContain("Never move a recommendation");
    expect(prompt).not.toContain(WHAT_TO_TEST);
    expect(writeCardsSystem(null, "Deck: Cardiology\nMake 10 cards on beta blockers", false, "low")).not.toContain(WHAT_TO_TEST);
    expect(writeCardsSystem(null, "Deck: Cardiology\nMake 10 cards on beta blockers", false, "high")).toContain(WHAT_TO_TEST);
  });

  it("never ask for more cards", () => {
    expect(MEDICAL_CARD_RULES).toContain("never how many");
    // Together these doubled the count at the Low quality level.
    expect(MEDICAL_CARD_RULES).not.toMatch(/enough to reach|both as separate cards|\bfor each\b|\ba card for every\b/i);
  });
});

describe("the deck's exam and region", () => {
  const dka = read("medicine", "dka-protocol.md");
  const chunk = (text: string) => ({ text, sourceRef: "Notes::Chunk1", index: 0 });
  const system = (settings: Record<string, unknown>, text = dka) =>
    chunkCardPrompt(chunk(text), parseGenerationSettings({ cardTypes: ["basic", "cloze"], ...settings })).system;

  it("are unset unless chosen, and an unknown or cleared value reads as unset", () => {
    expect(parseGenerationSettings({})).toMatchObject({ targetExam: undefined, region: undefined });
    expect(parseGenerationSettings({ targetExam: "nclex", region: "uk" })).toMatchObject({ targetExam: "nclex", region: "uk" });
    expect(parseGenerationSettings({ targetExam: null, region: null })).toMatchObject({ targetExam: undefined, region: undefined });
    // A deck saved by a newer app with an exam this version does not know still loads.
    expect(parseGenerationSettings({ targetExam: "plab", region: "mars", detailLevel: "high" })).toMatchObject({
      targetExam: undefined,
      region: undefined,
      detailLevel: "high",
    });
  });

  it("change nothing when unset", () => {
    expect(system({})).toBe(system({ targetExam: null, region: null }));
    expect(system({})).toContain(MEDICAL_NOTATION_RULES);
  });

  it("tell the writer which exam the learner is sitting", () => {
    for (const exam of TARGET_EXAM_OPTIONS) {
      for (const qualityLevel of ["medium", "high"]) {
        const prompt = system({ targetExam: exam.value, qualityLevel });
        expect(prompt, `${exam.value} ${qualityLevel}`).toContain(`The learner is preparing for ${exam.prompt}`);
      }
    }
    expect(system({ targetExam: "nclex" })).toContain("call the patient the client");
    expect(topicCardPrompt("Heart failure guidelines", parseGenerationSettings({ targetExam: "naplex" })).system).toContain("NAPLEX");
    expect(writeCardsSystem(null, "Deck: Cardiology\nMake 10 cards on beta blockers", false, "medium", { targetExam: "usmle_step1" })).toContain("USMLE Step 1");
  });

  it("give the Low quality level one sentence about the exam", () => {
    // Given the full line its model wrote about half as many cards and lost blind votes 3 to 17.
    for (const exam of TARGET_EXAM_OPTIONS) {
      const prompt = system({ targetExam: exam.value, qualityLevel: "low" });
      expect(prompt, exam.value).toContain(`- The learner is preparing for ${exam.label}. Put each question the way that exam would ask it.`);
      expect(prompt, exam.value).not.toContain(exam.prompt);
      expect(prompt, exam.value).not.toContain("which facts come first");
    }
  });

  it("never let the exam change how many cards are made or add facts", () => {
    const prompt = system({ targetExam: "usmle_step2" });
    expect(prompt).toContain("the number of cards stays as the target sets it");
    expect(prompt).toContain("no fact is added that the material lacks");
    const target = /Target roughly \d+ cards per 1000 words/;
    expect(prompt.match(target)?.[0]).toBe(system({}).match(target)?.[0]);
    for (const exam of TARGET_EXAM_OPTIONS) expect(exam.prompt, exam.value).not.toMatch(/\bmore cards\b|\bfewer cards\b|\bat least \d|\bfor each\b/i);
  });

  it("put the region's units, drug names and spelling in place of the source's, never beside them", () => {
    // Appended as a second, contradicting line, the Low level's model kept the source's spelling and unit order.
    for (const region of CARD_REGION_OPTIONS) {
      for (const qualityLevel of ["low", "medium", "high"]) {
        const prompt = system({ region: region.value, qualityLevel });
        expect(prompt, region.value).toContain(region.units);
        expect(prompt, region.value).toContain(region.names);
        expect(prompt, region.value).not.toContain("in the material's own spelling,");
        expect(prompt, region.value).not.toContain("keep both: 250 mg/dL");
        expect(prompt, region.value).toContain("Never convert, round or supply a value the material does not give.");
      }
    }
    expect(system({ region: "uk" })).toContain("13.9 mmol/L (250 mg/dL)");
    expect(system({ region: "uk" })).toContain("adrenaline (epinephrine)");
    expect(system({ region: "us" })).toContain("250 mg/dL (13.9 mmol/L)");
  });

  it("leave other subjects alone", () => {
    const history = "The treaty was signed in the spring after long talks between the two courts. ".repeat(30);
    expect(system({ targetExam: "nclex", region: "uk" }, history)).toBe(system({}, history));
  });
});

describe("how many cards medical text gets", () => {
  it("raises prose to the medical rate and leaves dense notes at theirs", () => {
    for (const file of ["renal-physiology.md", "brachial-plexus-anatomy.md", "dka-protocol.md"]) {
      expect(cardDensityScale(read("medicine", file)), file).toBe(MEDICAL_CARD_SCALE);
    }
    expect(cardDensityScale(read("medicine", "meningitis-slides.md"))).toBeGreaterThan(MEDICAL_CARD_SCALE);
    expect(cardDensityScale("The Estates-General met in 1789 for the first time in over a century. ".repeat(40))).toBe(1);
  });

  it("asks for the higher number without calling prose a list", () => {
    const text = read("medicine", "renal-physiology.md");
    const { system } = chunkCardPrompt({ text, sourceRef: "notes", index: 0 }, parseGenerationSettings({ cardTypes: ["basic"], detailLevel: "medium" }));
    expect(system).toContain("Target roughly 8 cards per 1000 words");
    expect(system).not.toContain("this material is dense");
    expect(cardTargetForText(text, "low")).toBeLessThan(cardTargetForText(text, "high"));
  });
});
