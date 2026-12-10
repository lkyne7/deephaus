/**
 * Extra card-writing rules for subjects whose students need something the
 * general rules don't give them. A subject's rules are added only when the
 * material is about that subject, so other decks' prompts stay as they were.
 *
 * Chemistry's rules are here; medicine's are in medical-rules.ts, and material
 * that is both (acid-base physiology, pharmacology) gets both. Biology that is
 * not medicine has none: two versions were tried on 2026-12-10 and lost blind
 * votes to the general rules at the Medium and High quality levels, and at Low
 * won only where they wrote more cards. What chemistry
 * students need, from how they study and the
 * education research (Master Organic Chemistry's review of 334 exam problems,
 * Anki forum practice, RSC and J. Chem. Educ. studies on retrieval practice,
 * interleaving and mechanism learning):
 * - notation that is exactly right: upright symbols, charges, state symbols
 *   and arrows, the way Anki's mhchem draws them;
 * - each reaction asked three ways (product, reagents, starting material), one
 *   unknown per card, not a definition of the reaction type;
 * - cards that tell apart the things they mix up (SN1/SN2/E1/E2, Q/K);
 * - the reason behind every trend, not only its direction;
 * - the method of a calculation, never one worked example's numbers.
 */

import type { QualityLevel } from "@deephaus/shared";
import { medicalNotationRules, medicalRules, medicalTutorRules, type MedicalLearner } from "./medical-rules.js";

/** Element symbols, for telling `H2SO4` from `MP3` or `B12`. */
const ELEMENTS = new Set(
  (
    "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr " +
    "Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu " +
    "Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am"
  ).split(" "),
);

/** Formulas that turn up in biology and medicine too, and say nothing about the subject. */
const EVERYDAY_FORMULAS = new Set(["H2O", "CO2", "O2", "N2", "H2", "HCO3", "NH3", "NH4", "PO4", "H2CO3"]);

/** Names from medicine and biology that happen to spell element symbols: CYP2C9, H1N1, PaCO2. */
const NOT_A_FORMULA = /^(?:CYP\w+|H\dN\d|(?:Pa|Pv|Sa|Sp|Sv|Fi|Et)C?O2)$/;

/** True for `H2SO4`, `CH3COOH`, `Ca(OH)2`: two or more element symbols and a count. */
function isFormula(token: string): boolean {
  const body = token.replace(/[()[\]]/g, "");
  if (!/\d/.test(body) || EVERYDAY_FORMULAS.has(body) || NOT_A_FORMULA.test(body)) return false;
  // No formula a student meets counts a hundred of one atom.
  if (/\d{3}/.test(body)) return false;
  const symbols = body.match(/[A-Z][a-z]?/g) ?? [];
  if (symbols.length < 2) return false;
  if (body.replace(/[A-Z][a-z]?|\d+/g, "") !== "") return false;
  return symbols.every((symbol) => ELEMENTS.has(symbol));
}

/** Words only chemistry uses: two points each. */
const CHEMISTRY_TERMS =
  /\b(?:chemistry|chemical (?:equations?|formulae?|formulas|bonds?|bonding|reactions?|equilibri(?:um|a))|stoichiometr\w*|molar(?:ity)?|molality|mol\s*(?:dm|L)\b|oxidation (?:states?|numbers?)|redox|oxidi[sz]ing agents?|reducing agents?|half[- ](?:equations?|reactions?|cells?)|electrolysis|electrode potentials?|electrochem\w*|nucleophil\w*|electrophil\w*|carbocations?|leaving groups?|alk(?:ane|ene|yne|yl)s?|halogenoalkanes?|alkyl halides?|aldehydes?|ketones?|carboxylic|carbonyls?|functional groups?|isomer\w*|enantiomer\w*|racemi\w*|stereo(?:cent|chem|isom)\w*|S_?N[12]\b|E[12] (?:reactions?|eliminations?|mechanisms?)|titrat\w*|equivalence point|buffer solutions?|pK_?[ab]\b|K_?sp\b|Le Chatelier\w*|equilibrium constants?|reaction quotient|rate[- ]determining|electronegativ\w*|ioni[sz]ation energ(?:y|ies)|electron (?:affinit(?:y|ies)|configurations?)|VSEPR|hybridi[sz]\w*|periodic (?:table|trends?)|periodicity|polyatomic|empirical formula|molecular formula|limiting reage?nt|percent(?:age)? yield|Avogadro\w*|coordination (?:numbers?|complex\w*)|flame tests?|acids? and bases?|acid[- ]base|strong acids?|weak acids?|conjugate (?:acid|base)s?|Br[øo]nsted|Lewis (?:acid|base|structure)s?|exothermic|endothermic|enthalp\w*|Hess'?s law|intermolecular|hydrogen bond\w*|covalent|ionic (?:bonds?|bonding|compounds?|lattices?|equations?)|organic (?:reactions?|synthesis|compounds?)|thermochem\w*|chemical kinetics|rate (?:law|equation)s?|activation energ(?:y|ies)|Arrhenius)\b/gi;

/** Words chemistry shares with physics, biology or pharmacology: one point each. */
const SHARED_TERMS =
  /\b(?:mol(?:es)?|rate constants?|entrop\w*|Gibbs|orbitals?|valence|catalysts?|reagents?|reactants?|precipitat\w*|solubilit\w*|solvents?|esters?|amines?|amides?|benzene|aromatic(?:ity)?|chiral\w*|ideal gas|electrolytes?|anodes?|cathodes?|ligands?|distillation|chromatography|spectroscop\w*|NMR|equilibri(?:um|a)|oxidi[sz]\w*|reduction|indicators?|isotopes?|ions?|cations?|anions?|polymer\w*|hydroly\w*)\b/gi;

/** `Fe(OH)₂` and `Cu²⁺` as slides and web pages write them, back to `Fe(OH)2` and `Cu2+`. */
const UNICODE_SCRIPTS: Record<string, string> = {
  "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4", "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
  "⁺": "+", "⁻": "-", "₊": "+", "₋": "-",
};
const UNICODE_SCRIPT = /[₀-₉⁰¹²³⁴-⁹⁺⁻₊₋]/g;

/** Most characters read when deciding; a long chunk shows its subject early. */
const DETECT_WINDOW = 12_000;

/** How strongly `text` reads as chemistry: notation and vocabulary, each kind capped. */
export function chemistryScore(text: string | null | undefined): number {
  const sample = (text ?? "").slice(0, DETECT_WINDOW).replace(UNICODE_SCRIPT, (ch) => UNICODE_SCRIPTS[ch] ?? ch);
  if (!sample.trim()) return 0;

  let score = 0;
  // mhchem is only ever chemistry.
  score += Math.min(6, (sample.match(/\\(?:ce|pu)\{/g) ?? []).length * 3);
  // Upright formulas in LaTeX, the way PDF extraction writes them: \mathrm{H_2SO_4}, \text{NH}_3.
  score += Math.min(6, (sample.match(/\\(?:mathrm|text|mathsf)\{[A-Z][A-Za-z()]*(?:\}?_\{?\d|\^\{?\d*[+-])/g) ?? []).length);
  // Reaction arrows.
  score += Math.min(4, (sample.match(/\\(?:rightleftharpoons|xrightarrow|longrightarrow)|⇌|<=>/g) ?? []).length * 2);
  // Formulas typed as plain text: H2SO4, CH3COOH, Ca(OH)2.
  const formulas = new Set((sample.match(/\b[A-Z][A-Za-z0-9()]{2,}(?![A-Za-z0-9])/g) ?? []).filter(isFormula));
  score += Math.min(6, formulas.size * 2);
  // Ions typed as plain text: Fe3+, Cu2+, SO4 2-. Physiology names a few too, so one point each.
  const ions = new Set(sample.match(/\b[A-Z][a-z]?\d?\^?[234][+-](?![\w.])/g) ?? []);
  score += Math.min(3, ions.size);
  const terms = new Set((sample.match(CHEMISTRY_TERMS) ?? []).map((term) => term.toLowerCase()));
  score += Math.min(10, terms.size * 2);
  const shared = new Set((sample.match(SHARED_TERMS) ?? []).map((term) => term.toLowerCase()));
  score += Math.min(4, shared.size);
  return score;
}

/**
 * Whether study material (a source chunk, a topic, a card) is chemistry.
 *
 * The bar is one a physiology or cell biology passage that names a few ions,
 * or a physics passage about entropy, does not clear. A short text (a topic
 * line, one card) has little to score, so it needs only one clear sign.
 */
export function looksLikeChemistry(text: string | null | undefined): boolean {
  const length = (text ?? "").trim().length;
  if (!length) return false;
  const bar = length < 400 ? 2 : length < 2_000 ? 5 : 8;
  return chemistryScore(text) >= bar;
}

/** How chemistry is written on a card. Shared by every prompt that writes card text. */
export const CHEMISTRY_NOTATION_RULES = `Chemical notation:
- Write every chemical formula, ion, isotope and reaction equation with mhchem inside maths: $\\ce{H2SO4}$, $\\ce{Fe^3+}$, $\\ce{SO4^2-}$, $\\ce{^{14}C}$, $\\ce{N2(g) + 3H2(g) <=> 2NH3(g)}$, $\\ce{CH3CH2Br + NaCN ->[DMSO] CH3CH2CN + NaBr}$.
- Inside \\ce{...} type the formula plainly, with no _ and no \\mathrm. Use -> for a reaction arrow and <=> for an equilibrium, put reagents and conditions on the arrow as ->[above][below], and keep state symbols, charges and coefficients exactly as the material gives them. Type < and > as they are; never write &lt; or &gt; inside maths.
- Convert the material's own notation (H2SO4, $\\mathrm{H_2SO_4}$, Fe3+) to this form. Never leave a formula as plain text, and never set one in italic maths such as $H_2O$.
- Quantities stay ordinary LaTeX, with \\ce only around the species in them: $K_c = \\frac{[\\ce{NH3}]^2}{[\\ce{N2}][\\ce{H2}]^3}$, $\\Delta H^\\circ$, $pK_a$, $E^\\circ$.
- Give every number its unit, upright: $\\pu{8.314 J mol-1 K-1}$, $\\pu{-92 kJ mol-1}$, $\\pu{450 ^\\circ C}$.
- A cloze deletion may sit inside a formula to hide a reagent, a condition, a whole side of a reaction or one term of an expression: $\\ce{CH3CH2Br ->[{{c1::NaCN}}] CH3CH2CN}$, $\\ce{CH3CHO + HCN -> {{c1::CH3CH(OH)CN}}}$, $\\Delta G = \\Delta H - {{c1::T\\Delta S}}$.
- When a structure matters and you have no picture of it, name the compound or write its condensed formula ($\\ce{(CH3)3CBr}$). Never refer to a structure, scheme or figure as "shown".`;

/** What makes a good chemistry card, on top of the general card quality rules. */
export const CHEMISTRY_CARD_RULES = `What chemistry cards should test. The number of cards is still set by the target above: these rules decide which cards to write and how to ask them, never how many.
- Reactions: test a reaction by asking for what has to be recalled: the product from the reactants and conditions, or the reagent or conditions that turn the starting material into the product. Ask in words, or hide the whole product side or the reagent on the arrow. Answer with the species asked for, by name and formula; add the full equation only when the question gave the reactants in words alone. One unknown per card: when a reaction gives two products that both matter, name one in the question and ask for the other. Prefer such a card to one that only defines the type of reaction.
- Never leave a single hole in an otherwise complete balanced equation (one product beside another, one ion in a half-equation, one species when the rest of its side is shown): the missing species can be worked out by counting atoms and charges with nothing recalled.
- Conditions: a catalyst, temperature, pressure, solvent or concentration the material gives is worth a card, and the reason for that condition is worth a card of its own.
- Mechanisms: ask about one step at a time (what attacks what, which intermediate forms, which step is rate-determining), or about the rate law or the stereochemical or regiochemical outcome.
- Things students mix up (SN1 and SN2, E1 and E2, $K_c$ and $K_p$, $Q$ and $K$, oxidation and reduction, anode and cathode, kinds of isomer): ask for one feature that tells the two apart, naming both. Better still, give a specific substrate and conditions and ask which pathway or product results and why, using only cases the material decides.
- Trends and orders (periodic trends, reactivity, acidity, leaving-group ability, nucleophilicity): ask for the direction of the trend or for the reason behind it, not both on one card. For an ordered series, hide one member or ask where one member sits; never ask for the whole series. A question that offers two options to choose between must also ask for the reason, or it is a coin toss.
- Equations and constants: ask for an equation by name, for what a symbol means, or for when the equation applies; a constant goes with its value and unit. In a cloze of an equation hide one term, never the whole equation.
- Worked examples and calculations: never write a card from one example's numbers. Ask for the method instead: which equation or approach fits this kind of problem, a step in it, or the usual mistake.
- Names, formulas and ions: ask name to formula or formula to name, with the charge.
- Observations (colours, precipitates, flame tests, indicators, gas tests): ask a test for its observation, or an observation for what it shows.
- Cover the material's main ideas first, as for any subject. The rules above say how to ask about them, and what else earns a card when the target leaves room.
- Accuracy: copy formulas, charges, coefficients, signs and units exactly. A balanced equation stays balanced, and a charge is never dropped.`;

/** Words that mark organic chemistry: three different ones make the material organic. */
const ORGANIC_TERMS =
  /\b(?:alkanes?|alkenes?|alkynes?|alkyl|aryl|acyl|halogenoalkanes?|haloalkanes?|alkyl halides?|alcohols?|aldehydes?|ketones?|carbonyls?|carboxylic|esters?|ethers?|amines?|amides?|nitriles?|benzene|aromatic|arenes?|phenols?|nucleophil\w+|electrophil\w+|carbocations?|carbanions?|leaving groups?|S[_\\{}a-z]*N[}]*[12]|E[12]\b|Markovnikov|Zaitsev|Hofmann|Grignard|Friedel|Diels|Wittig|aldol|enolates?|stereo\w+|enantiomers?|diastereomers?|racemi\w+|chiral\w*|functional groups?|substitution|elimination|hydrolysis|esterification|organic)\b/gi;

/** True when chemistry material is mostly organic: reactions of carbon compounds, mechanisms, stereochemistry. */
export function looksLikeOrganicChemistry(text: string | null | undefined): boolean {
  if (!looksLikeChemistry(text)) return false;
  const found = new Set((text ?? "").match(ORGANIC_TERMS)?.map((term) => term.toLowerCase().replace(/s$/, "")));
  return found.size >= ((text ?? "").trim().length < 400 ? 2 : 4);
}

/** What organic chemistry adds: it is learned as transformations, mechanisms and structures. */
export const ORGANIC_CARD_RULES = `Organic chemistry (this material is organic; these add to the chemistry rules above and still never change how many cards to write):
- A reaction can be asked three ways: the product from the starting material and reagent, the reagent and conditions for a change ("How is a nitrile turned into a carboxylic acid?"), or the starting material that gives a product. Use one way per card and vary the way from one reaction to the next, so the deck works forwards and backwards.
- Use a specific compound when the material gives one (propene, ethanal, 2-bromopropane) and the class otherwise (a primary alcohol, a ketone). Give the compound that reacts its name and its condensed formula once, $\\ce{CH3CH(OH)CH3}$, showing branches and the functional group; never a molecular formula such as $\\ce{C3H8O}$, which could be several compounds. Write a reagent by its formula alone ($\\ce{HBr}$, $\\ce{NaBH4}$) and anything else in one form, not both. A product that is asked for is answered by its name: a cloze blank holds the name only, and the formula goes in the answer or the extra note after it.
- Leave out of the question any condition that does not decide the answer (a solvent, a temperature, a second reagent); it belongs in the answer or the extra note.
- A product that only forms after a second step is asked with that step named: a Grignard or hydride addition gives the alcohol "after acidic workup", a cyanide substitution gives the acid "after hydrolysis".
- What a reagent does and what it leaves alone is one fact each: $\\ce{NaBH4}$ reduces aldehydes and ketones; distilling as the aldehyde forms stops oxidation there. Ask what the reagent does to a named class, or which reagent to choose to stop at a named product.
- Where and how a group ends up is an outcome of its own (Markovnikov or not, Zaitsev or Hofmann, inversion or racemisation, syn or anti): ask for the outcome with a named substrate and reagent, and ask for the reason on a separate card.
- Mechanism cards say in words what a drawing would show: which species is the nucleophile and which the electrophile, which bond the electrons come from and which atom they go to, which intermediate forms, and why that intermediate is the more stable one.
- How a compound is classed decides how it reacts (primary, secondary or tertiary; aldehyde or ketone; activated or deactivated ring): ask for the class of a named compound, or for what its class means for a named reaction.
- Characteristic values the material gives (an IR absorption, an NMR shift, a $pK_a$) are asked both ways when there is room: the group for the value, and the value for the group.`;

/**
 * How to ask for a drawn structure. Only prompts whose cards pass through the
 * server's structure drawer get this (the caller says so with \`structures\`),
 * since a marker nothing draws would be left in the card as text.
 */
export const STRUCTURE_RULES = `Drawn structures (the app draws skeletal structures; these rules still never change how many cards to write):
- Where the shape of a molecule is what the card is about, put a drawing on a line of its own, written as a marker: [[structure: CC(Br)C | 2-bromopropane]]. Inside the marker a compound is a SMILES string, a reagent written as a formula goes in double quotes ("HBr", "NaBH4"), and ? is an empty box for the thing the card asks for. After the last | say in a few words what the drawing shows.
- A reaction is drawn with an arrow that carries its conditions as mhchem does: [[structure: CC=C + "HBr" ->[room temp.] ? | propene reacting with hydrogen bromide]]. Use <=> for a reversible reaction.
- Use a drawing for a card that asks for a product, a starting material, a stereochemical or regiochemical outcome, or the structure that goes with a name. The question's drawing has the ? box; the answer (the back, or a cloze card's extra) has the same drawing with the structure in place of the ?, after the answer in words.
- A card about a rate law, a definition, a reason, a condition or what a reagent does needs no drawing. At most one drawing on each side of a card, and many cards have none.
- Never put a marker inside a cloze blank or inside $...$. A cloze blank holds a name or a word; the drawing of the answer goes in the extra.
- Write SMILES only for a specific compound you are sure of: CC(C)O for propan-2-ol, c1ccccc1 for benzene, CC(=O)O for ethanoic acid. Show stereochemistry (@, @@, /, \\) only when the card is about it, as in C[C@H](Br)CC. For a class of compound (a ketone, RMgBr) write words or a condensed formula, not a drawing.
- A compound that is drawn is not also written as a condensed formula in the same field.`;

/** The drawn-structure rules for material that is organic chemistry, or "". */
export function structureRules(...texts: Array<string | null | undefined>): string {
  return looksLikeOrganicChemistry(texts.filter(Boolean).join("\n")) ? `\n${STRUCTURE_RULES}` : "";
}

const CHEMISTRY_RULES = `Chemistry (this material is chemistry; these rules add to the ones above and win where they differ on notation):
${CHEMISTRY_NOTATION_RULES}
${CHEMISTRY_CARD_RULES}`;

/**
 * The subject rules for some material, ready to append to a card-writing
 * system prompt, or "" when no subject's rules apply. Pass every piece of text
 * that shows the subject: the source chunk or topic, the request, the deck name.
 */
export function subjectRules(text: string | null | undefined, level?: QualityLevel, learner?: MedicalLearner): string {
  const material = text ?? "";
  const chemistry = looksLikeChemistry(material)
    ? `\n\n${CHEMISTRY_RULES}${looksLikeOrganicChemistry(material) ? `\n${ORGANIC_CARD_RULES}` : ""}`
    : "";
  return `${chemistry}${medicalRules(material, level, learner)}`;
}

/**
 * The notation rules alone, for prompts that explain or lightly edit a card
 * rather than deciding what to make cards from.
 */
export function subjectNotationRules(...texts: Array<string | null | undefined>): string {
  const material = texts.filter(Boolean).join("\n");
  return `${looksLikeChemistry(material) ? `\n\n${CHEMISTRY_NOTATION_RULES}` : ""}${medicalNotationRules(material)}`;
}

/** How a tutor explains chemistry during review, on top of its usual voice. */
const CHEMISTRY_TUTOR_RULES = `This card is chemistry.
- Write chemical formulas, ions and equations with mhchem inside dollar signs: $\\ce{H2SO4}$, $\\ce{Fe^3+}$, $\\ce{N2 + 3H2 <=> 2NH3}$. Never write one as plain text or in italic maths.
- Explain what the particles do: which electrons move, what attracts or repels what, which bond breaks or forms. Tie what is seen (a colour, a precipitate, a temperature change) to that and to the equation.
- For a trend, give its cause (nuclear charge, shielding, distance, bond strength, how stable an intermediate is), not the trend again.
- For a reaction, show the balanced equation when the card doesn't, and say what the reagent or condition is there to do.
- For a calculation, name the method and its steps instead of only working out the number.
- When students commonly mix this up with something else (SN1 with SN2, oxidation with reduction, $K_c$ with $Q$), say what tells the two apart.`;

const ORGANIC_TUTOR_RULES = `- This is organic chemistry: walk through the mechanism in words, one step at a time, saying where each pair of electrons starts and ends, what intermediate forms and why it is the stable one. Name the functional group that changes and the one it becomes, and write compounds as condensed formulas such as $\\ce{CH3CH(OH)CH3}$.`;

/** Subject guidance for the review tutor (hints, explanations, follow-ups), or "". */
export function subjectTutorRules(...texts: Array<string | null | undefined>): string {
  const material = texts.filter(Boolean).join("\n");
  const chemistry = !looksLikeChemistry(material)
    ? ""
    : looksLikeOrganicChemistry(material)
      ? `${CHEMISTRY_TUTOR_RULES}\n${ORGANIC_TUTOR_RULES}`
      : CHEMISTRY_TUTOR_RULES;
  return [chemistry, medicalTutorRules(material)].filter(Boolean).join("\n");
}
