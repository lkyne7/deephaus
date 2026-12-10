import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tidyTutorText } from "../../packages/llm/src/card-tutor";
import { writeCardsSystem } from "../../packages/llm/src/card-writer";
import { chunkCardPrompt, parseCardsResponse, repairLatexEscapes, topicCardPrompt } from "../../packages/llm/src/generate";
import {
  CHEMISTRY_CARD_RULES,
  ORGANIC_CARD_RULES,
  STRUCTURE_RULES,
  looksLikeChemistry,
  looksLikeOrganicChemistry,
  subjectNotationRules,
  subjectRules,
  subjectTutorRules,
} from "../../packages/llm/src/subject-rules";
import { chunkText, parseGenerationSettings } from "../../packages/shared/src/index";

const SUBJECTS = path.join(__dirname, "../fixtures/subjects");
const CHEMISTRY = path.join(__dirname, "../fixtures/chemistry");
const read = (dir: string, file: string) => readFileSync(path.join(dir, file), "utf8");
const passages = (dir: string) => readdirSync(dir).filter((file) => file.endsWith(".md"));

describe("telling chemistry from other subjects", () => {
  it("sees chemistry in every chemistry passage, however its formulas are typed", () => {
    for (const file of ["general-chemistry.md", "organic-chemistry.md"]) {
      expect(looksLikeChemistry(read(SUBJECTS, file)), file).toBe(true);
    }
    for (const file of passages(CHEMISTRY)) expect(looksLikeChemistry(read(CHEMISTRY, file)), file).toBe(true);
  });

  it("leaves every other subject's prompt alone", () => {
    const others = passages(SUBJECTS).filter((file) => !file.includes("chemistry"));
    expect(others.length).toBeGreaterThan(15);
    for (const file of others) expect(looksLikeChemistry(read(SUBJECTS, file)), file).toBe(false);
  });

  it("reads a topic line or a single card", () => {
    for (const topic of [
      "SN1 vs SN2 reactions",
      "Organic chemistry: reactions of alkenes",
      "Periodic trends in electronegativity and ionization energy",
      "Acid-base titrations and buffer solutions",
      "What is the formula of sulfuric acid? H2SO4",
      "Balance: Fe2O3 + CO -> Fe + CO2",
    ]) {
      expect(looksLikeChemistry(topic), topic).toBe(true);
    }
    for (const topic of [
      "The French Revolution",
      "Krebs cycle",
      "The heart's electrical system",
      "Spanish irregular verbs",
      "Vitamin B12 deficiency and MP3 players",
      "Renal handling of Na+, K+ and HCO3- in the nephron, with CO2 and H2O",
      "CYP2C9 and CYP3A4 inhibitors",
      "H1N1 influenza and a PaCO2 of 60 mmHg",
      "Entropy in information theory",
      "Emotional valence and arousal",
      "",
    ]) {
      expect(looksLikeChemistry(topic), topic).toBe(false);
    }
  });
});

describe("chemistry rules in card-writing prompts", () => {
  const settings = parseGenerationSettings({ cardTypes: ["basic", "cloze"] });
  const chunk = (text: string) => ({ text, sourceRef: "Notes::Chunk1", index: 0 });

  it("joins a run's prompt only when the chunk is chemistry", () => {
    const chemistry = chunkCardPrompt(chunk(read(SUBJECTS, "general-chemistry.md")), settings).system;
    expect(chemistry).toContain("\\ce{H2SO4}");
    expect(chemistry).toContain("What chemistry cards should test");
    const history = chunkCardPrompt(chunk(read(SUBJECTS, "history.md")), settings).system;
    expect(history).not.toContain("\\ce{");
    expect(history).not.toContain("Chemistry");
    // The rest of the prompt is the same for both.
    expect(chemistry.startsWith(history.slice(0, history.indexOf("Card quality rules")))).toBe(true);
  });

  it("joins topic and chat-written cards the same way", () => {
    expect(topicCardPrompt("Electrophilic addition to alkenes", settings).system).toContain("\\ce{");
    expect(topicCardPrompt("The Vietnam War", settings).system).not.toContain("\\ce{");
    expect(writeCardsSystem(null, "Deck: Orgo 1\nMake 10 cards on leaving groups and nucleophiles")).toContain("\\ce{");
    expect(writeCardsSystem(null, "Deck: Psych 101\nMake 10 cards on memory")).not.toContain("\\ce{");
  });

  it("puts the learned style after the subject rules, so the learner's habits still win", () => {
    const style = { learner: ["Keeps answers under ten words."] };
    const prompt = chunkCardPrompt(chunk(read(SUBJECTS, "organic-chemistry.md")), settings, { style }).system;
    expect(prompt.indexOf("What chemistry cards should test")).toBeGreaterThan(prompt.indexOf("Card quality rules"));
    expect(prompt.indexOf("Learned style")).toBeGreaterThan(prompt.indexOf("What chemistry cards should test"));
  });

  it("gives rewrites the notation rules without the what-to-test rules", () => {
    const rules = subjectNotationRules("The rate law of SN2 is k[RX][Nu-] for CH3CH2Br + NaCN");
    expect(rules).toContain("\\ce{");
    expect(rules).not.toContain("What chemistry cards should test");
    expect(subjectRules("The Battle of Hastings was in 1066")).toBe("");
  });
});

describe("organic chemistry", () => {
  const organic = [read(SUBJECTS, "organic-chemistry.md"), read(CHEMISTRY, "organic-reactions.md")];

  it("is told from the rest of chemistry", () => {
    for (const text of organic) expect(looksLikeOrganicChemistry(text)).toBe(true);
    const others = [read(SUBJECTS, "general-chemistry.md"), ...passages(CHEMISTRY).filter((file) => !file.startsWith("organic")).map((file) => read(CHEMISTRY, file))];
    expect(others.length).toBe(6);
    for (const text of others) expect(looksLikeOrganicChemistry(text)).toBe(false);
    expect(looksLikeOrganicChemistry("SN2 reactions of alkyl halides with nucleophiles")).toBe(true);
    expect(looksLikeOrganicChemistry("Le Chatelier's principle and Kc")).toBe(false);
    // Biology and medicine mention alcohols and esters too.
    for (const file of passages(SUBJECTS).filter((name) => !name.includes("chemistry"))) {
      expect(looksLikeOrganicChemistry(read(SUBJECTS, file)), file).toBe(false);
    }
  });

  it("adds its rules after the chemistry rules, and only for organic material", () => {
    const rules = subjectRules(organic[0]);
    expect(rules).toContain("after acidic workup");
    expect(rules.indexOf("What chemistry cards should test")).toBeLessThan(rules.indexOf("Organic chemistry (this material is organic"));
    expect(subjectRules(read(SUBJECTS, "general-chemistry.md"))).not.toContain("this material is organic");
    expect(subjectTutorRules(organic[1])).toContain("walk through the mechanism");
    expect(subjectTutorRules(read(CHEMISTRY, "redox-electrochemistry.md"))).not.toContain("walk through the mechanism");
  });

  it("offers drawn structures only where the caller draws them, and only for organic material", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic"] });
    const chunk = { text: organic[1]!, sourceRef: "notes", index: 0 };
    expect(chunkCardPrompt(chunk, settings).system).not.toContain("[[structure:");
    const drawn = chunkCardPrompt(chunk, settings, { structures: true }).system;
    expect(drawn).toContain("[[structure: CC(Br)C | 2-bromopropane]]");
    expect(drawn.indexOf("this material is organic")).toBeLessThan(drawn.indexOf("Drawn structures"));
    expect(topicCardPrompt("SN2 reactions of alkyl halides with nucleophiles", settings, { structures: true }).system).toContain("[[structure:");
    expect(writeCardsSystem(null, organic[0], true)).toContain("[[structure:");
    expect(writeCardsSystem(null, organic[0])).not.toContain("[[structure:");
    const general = { text: read(CHEMISTRY, "redox-electrochemistry.md"), sourceRef: "notes", index: 0 };
    expect(chunkCardPrompt(general, settings, { structures: true }).system).not.toContain("[[structure:");
    expect(STRUCTURE_RULES).toContain("never change how many cards");
  });

  it("never asks for more cards", () => {
    expect(ORGANIC_CARD_RULES).toContain("never change how many cards");
    expect(ORGANIC_CARD_RULES).not.toMatch(/\bevery (?:row|listed|reaction)\b|\bfor each\b|\bthree cards\b/i);
  });
});

describe("formulas in tutor text", () => {
  it("repairs what it can and leaves out a formula garbled past repair", () => {
    expect(tidyTutorText("The double bond's $\x1b[?]$ electrons take a proton from $\x00\\ce{H3PO4}$.")).toBe(
      "The double bond's electrons take a proton from $\\ce{H3PO4}$.",
    );
    expect(tidyTutorText("Here $K = \frac{1}{2}$, so products are not favoured.")).toBe(
      "Here $K = \\frac{1}{2}$, so products are not favoured.",
    );
    const fine = "Lowering the temperature raises $K_c$ because $\\Delta H < 0$.\n\nIt costs $5.";
    expect(tidyTutorText(fine)).toBe(fine);
  });

  it("tells every card-writing prompt to double its backslashes in JSON", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic"] });
    expect(chunkCardPrompt({ text: read(SUBJECTS, "history.md"), sourceRef: "notes", index: 0 }, settings).system).toContain('"$\\\\frac{1}{2}$"');
  });
});

describe("how many cards chemistry makes", () => {
  it("leaves the count to the detail level", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic"], detailLevel: "medium" });
    const chemistry = read(CHEMISTRY, "organic-reactions.md");
    const { system } = chunkCardPrompt({ text: chemistry, sourceRef: "notes", index: 0 }, settings);
    // The count comes from the Detail level and how dense the notes are (here a reaction sheet), never from the chemistry rules.
    expect(system).toContain("Target roughly 15 cards per 1000 words");
    expect(subjectRules(chemistry)).not.toMatch(/\d+ cards/);
    expect(system).toContain("never how many");
    // The rules pick which cards to write; none of them asks for a card per row or per reaction.
    expect(CHEMISTRY_CARD_RULES).not.toMatch(/\bevery (?:row|listed|reaction)\b|\bfor each\b/i);
  });
});

describe("LaTeX commands that lost their backslash in JSON", () => {
  it("puts the backslash back inside formulas", () => {
    expect(repairLatexEscapes("$\text{rate}=k[\text{R–X}]$")).toBe("$\\text{rate}=k[\\text{R–X}]$");
    expect(repairLatexEscapes("$K_c = \frac{[C]^c}{[A]^a}$")).toBe("$K_c = \\frac{[C]^c}{[A]^a}$");
    expect(repairLatexEscapes("$\\mathrm{N_2 + 3H_2 \rightleftharpoons 2NH_3}$")).toBe(
      "$\\mathrm{N_2 + 3H_2 \\rightleftharpoons 2NH_3}$",
    );
    expect(repairLatexEscapes("$\x08eta$-hydrogen and $E = h\nu$")).toBe("$\\beta$-hydrogen and $E = h\\nu$");
    expect(repairLatexEscapes("$1.8 \times 10^{-5}$")).toBe("$1.8 \\times 10^{-5}$");
  });

  it("drops a stray control character a model put in front of a formula", () => {
    expect(repairLatexEscapes("the lilac flame of $\x00\\ce{K+}$")).toBe("the lilac flame of $\\ce{K+}$");
    expect(repairLatexEscapes("a cream precipitate of $\x1b[0m\\ce{AgBr}$")).toBe("a cream precipitate of $\\ce{AgBr}$");
    expect(repairLatexEscapes("oxidises $\fce{Cl-}$ to $\fce{Cl2}$ at $\fpu{25 ^\\circ C}$")).toBe(
      "oxidises $\\ce{Cl-}$ to $\\ce{Cl2}$ at $\\pu{25 ^\\circ C}$",
    );
    // Any other escape sequence is still garbled output, and the card is dropped.
    expect(repairLatexEscapes("$\x1b[?]$")).toBe("$\x1b[?]$");
  });

  it("puts back a backslash a model left out altogether", () => {
    expect(repairLatexEscapes("Reduction with $ce{NaBH4}$ gives $ce{CH3CH(OH)CH3}$ at $pu{25 ^\\circ C}$.")).toBe(
      "Reduction with $\\ce{NaBH4}$ gives $\\ce{CH3CH(OH)CH3}$ at $\\pu{25 ^\\circ C}$.",
    );
    expect(repairLatexEscapes("The $pi$ electrons; $Delta H < 0$; $text{rate} = k[ce{R-X}]$")).toBe(
      "The $\\pi$ electrons; $\\Delta H < 0$; $\\text{rate} = k[\\ce{R-X}]$",
    );
    // Sound formulas, prices and ordinary words stay as they are.
    for (const fine of ["$\\ce{H2O}$ and $\\frac{1}{2}$", "It costs $5 and the price{d} item $10.", "$p_i$ and $\\Delta G$", "the force{x} of $F = ma$"]) {
      expect(repairLatexEscapes(fine)).toBe(fine);
    }
  });

  it("leaves real tabs and line breaks alone", () => {
    const code = "```python\nfor x in xs:\n\tprint(x)\n```";
    expect(repairLatexEscapes(code)).toBe(code);
    const lines = "First line\nnot a formula, costs $5\nnu is a letter and so is $x$";
    expect(repairLatexEscapes(lines)).toBe(lines);
    // A display formula can hold real line breaks, and a variable can start a line.
    const display = "$$\nu = 3x\ne = 2\nK_c = 54\n$$";
    expect(repairLatexEscapes(display)).toBe(display);
    expect(repairLatexEscapes("$$a \neq b$$")).toBe("$$a \\neq b$$");
  });

  it("keeps a card a smaller model wrote with a lost \\frac instead of dropping it", () => {
    const settings = parseGenerationSettings({ cardTypes: ["basic"] });
    const parsed = parseCardsResponse(
      JSON.stringify({
        cards: [
          {
            type: "basic",
            front: "What is the rate law for an SN2 reaction?",
            back: "$\text{rate}=k[\\ce{R-X}][\\ce{Nu-}]$, and $K = \frac{1}{2}$",
            clozeText: null,
            extra: null,
            sourceQuote: null,
            tags: [],
            oneByOne: false,
          },
        ],
      }),
      settings,
    );
    expect(parsed.rejected).toBe(0);
    expect(parsed.cards[0]?.back).toBe("$\\text{rate}=k[\\ce{R-X}][\\ce{Nu-}]$, and $K = \\frac{1}{2}$");
  });
});

describe("chunking pasted notes", () => {
  it("keeps the blank line between paragraphs, headings and display formulas", () => {
    const text = "## The Haber process\n\n$$\\ce{N2 + 3H2 <=> 2NH3}$$\n\n$$K_c = 54$$\n\nThe forward reaction is exothermic.";
    const [chunk] = chunkText(text);
    expect(chunk?.text).toBe(text);
  });

  it("still splits long notes at paragraph boundaries", () => {
    const paragraph = "Equilibrium is dynamic. ".repeat(60).trim();
    const chunks = chunkText(Array.from({ length: 12 }, () => paragraph).join("\n\n"));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.startsWith("Equilibrium")).toBe(true);
      expect(chunk.text).not.toContain("dynamic.Equilibrium");
    }
  });
});
