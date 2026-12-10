/**
 * Card-writing rules for medicine and the health sciences: doctors, residents,
 * medical, nursing, pharmacy and other clinical students.
 *
 * What these learners need, from AnKing's submission guidelines, the published
 * exam outlines (USMLE, MCCQE, NCLEX, NAPLEX, PANCE) and blind grading of our
 * own cards (2026-12-09):
 * - the facts a question or a patient turns on, not background;
 * - knowledge asked in the direction it is used: finding to diagnosis,
 *   diagnosis to treatment, situation to next action;
 * - every condition an answer depends on, since "the treatment" of most things
 *   changes with age, severity and setting;
 * - doses, cut-offs and the strength of a recommendation exactly as given;
 * - the reason behind a fact, kept off the question side.
 */

import {
  cardRegionOption,
  looksLikeMedicine,
  targetExamOption,
  type CardRegion,
  type QualityLevel,
  type TargetExam,
} from "@deephaus/shared";

/** What the learner has said about their training, from the deck's settings. */
export interface MedicalLearner {
  targetExam?: TargetExam | null;
  region?: CardRegion | null;
}

/**
 * The exam line. It chooses among what the material says and how a question
 * is put; it never brings in facts and never changes how many cards are made.
 *
 * The Low quality level gets one short sentence. Given the full line its model
 * wrote about half as many cards (71 to 36 over three passages) and lost blind
 * votes to its own cards without it.
 */
function examRule(learner: MedicalLearner | undefined, level: QualityLevel): string {
  const exam = targetExamOption(learner?.targetExam);
  if (!exam) return "";
  if (level === "low") return `\n- The learner is preparing for ${exam.label}. Put each question the way that exam would ask it.`;
  return `\n- The learner is preparing for ${exam.prompt} Use this to choose how each question is put and, where the material holds more than the target allows, which facts come first. Every other rule here still applies, the number of cards stays as the target sets it, and no fact is added that the material lacks.`;
}

/** How values, drugs and recommendations are written. Shared by every prompt that writes or edits card text. */
const UNITS_AS_GIVEN = "Where the material gives two unit systems, keep both: 250 mg/dL (13.9 mmol/L).";
const NAMES_AS_GIVEN = "Use the generic drug name in the material's own spelling, with the brand name in brackets only where the material gives it.";

export const MEDICAL_NOTATION_RULES = `Clinical values and names:
- Copy every number, dose, range and cut-off exactly, with its unit, route, frequency and direction (above, below, at least). ${UNITS_AS_GIVEN} Never convert, round or supply a value the material does not give.
- Write values, units and simple comparisons as plain text (3.3 mmol/L, pH below 7.30, 10^9/L as 10⁹/L), not as LaTeX. Keep LaTeX for real equations.
- ${NAMES_AS_GIVEN} Spell out an abbreviation the first time a card uses it: right ventricular (RV) infarction. Everyday ones (ECG, CT, MRI, IV, DNA) need no expansion.
- Keep the strength of a statement. "Can", "consider", "usually" and "may" never become "is", "always", "the first" or "must".`;

/** What makes a good medical card, on top of the general card quality rules. */
export const MEDICAL_CARD_RULES = `What medical cards should test. The number of cards is still set by the target above: these rules decide which cards to write and how to ask them, never how many.
- Spread the cards over the whole material, and spend them on what an exam question or a patient's care turns on: the finding that points to a diagnosis, the most common cause, the best first test and the confirming test, first-line treatment and the next step, criteria and cut-offs, mechanisms, signature adverse effects, contraindications and interactions, monitoring and red flags. In nursing, pharmacy and other professions' material, add priority and safety actions, patient teaching and counselling points. In anatomy, ask for what a structure supplies, what runs with it and what is lost when it is injured.
- A number earns a card when someone acts on it or is tested on it: a criterion, a dose, a time limit, a normal value, a treatment cut-off. Skip percentages of patients, study results, loose ranges ("20 years or more") and trial names.
- One question per card. A question with "and when", "and why", "and how" or "and which" in it is two questions: keep the one that matters more and drop the other. Likewise a cloze never hides the answers for two groups, drugs or tests.
- Ask in the direction the knowledge is used: finding to diagnosis, diagnosis to treatment, drug to mechanism, injury to deficit, situation to action. Prefer that to asking for a feature of a named disease.
- Ask for one named kind of thing: "Which antibiotic is added…", "Which nerve…", "What is the mechanism of…". Avoid "What should be done…", "Which finding helps…" and "What happens…", which have several right answers. Read a cloze with its blank covered: if another true answer fits (a second cause, another movement, another pressure), add the words that leave only one. If the rest of the sentence gives the blank away, hide something else.
- State what the answer depends on: age group, pregnancy, severity, setting (community-acquired, after surgery), risk factors, stable or unstable, route, timing, the assumption a formula needs. Take these from the heading, row or neighbouring line the fact sits with. When another line gives a different answer for some patients, the question says these are not those patients.
- Clinical stems: for up to a third of the cards, where the material describes a presentation or a decision, open with one sentence of patient (who, and the two or three findings that decide it) and ask for the single diagnosis, drug, test or action. Include the finding that rules out the nearest alternative. If the material does not give enough to leave one answer, ask directly instead. Every finding in a stem comes from the material, and the stem never names the answer.
- Look-alikes (two conditions, drugs, nerves or lab patterns the material sets side by side): give the one feature that tells them apart and ask which it is, naming both.
- Mechanisms and reasons the material explains (why a drug causes an effect, why a step comes first) are worth cards of their own: ask "why" when the reason is one idea.
- Treatment with several drugs: "A + B (or C)" means A with B, or A with C. Write out each full regimen, or ask only for the part that is added and why. Never let a card be read as giving an alternative alone.
- Several items with the same answer (four reasons for the same test, three risk factors for the same disease) are one or two cards on the items most easily missed, not one card each.
- Never join facts from two conditions, rows or age groups on one card, and never move a recommendation from the condition it was given for to another.
- When the material explains a fact, add the reason as one short line after the answer: in the extra of a cloze card, or on a new line of a basic card's back starting "Why: ". Leave it out when the material gives no reason or the card already asks for it.
- When tags are wanted, give the specialty or body system first (Cardiology), then the discipline or task (Pharmacology, Diagnosis), then the topic, in full words with spaces.`;

/**
 * The value and naming rules for a region: which unit system leads and which
 * drug names and spelling to use. A value still never changes, only the order
 * the material's own two values are written in.
 */
function notationRules(region?: CardRegion | null): string {
  const option = cardRegionOption(region);
  if (!option) return MEDICAL_NOTATION_RULES;
  return MEDICAL_NOTATION_RULES.replace(UNITS_AS_GIVEN, option.units).replace(NAMES_AS_GIVEN, option.names);
}

const MEDICAL_HEADING = "Medicine and health sciences (this material is medical; these rules add to the ones above and win where they differ):";

/**
 * The Low quality level's version. Its model follows the full rules by writing
 * about a third fewer cards, and graders then preferred its cards without any
 * rules (20 blind votes to 8). With this short version they preferred the new
 * cards about 40 to 16.
 */
const MEDICAL_BRIEF_HEADING = "Medicine and health sciences (this material is medical):";
const MEDICAL_BRIEF_CARD_RULES = `Medical cards:
- Choose what an exam question or a patient's care turns on: findings that point to a diagnosis, first tests and treatments, criteria and cut-offs, mechanisms, adverse effects, contraindications, safety steps. Skip study statistics.
- Ask for one thing, and put the patient group, severity or setting the answer depends on in the question.
- Where the material describes a presentation, some questions give the findings and ask for the diagnosis or the next step.
- Never move a recommendation from the condition it was given for to another.`;

/** The medical rules for a card-writing prompt at a quality level, or "" when the material is not medical. */
export function medicalRules(material: string, level: QualityLevel = "medium", learner?: MedicalLearner): string {
  if (!looksLikeMedicine(material)) return "";
  const notation = notationRules(learner?.region);
  const rules =
    level === "low"
      ? `${MEDICAL_BRIEF_HEADING}\n${notation}\n${MEDICAL_BRIEF_CARD_RULES}`
      : `${MEDICAL_HEADING}\n${notation}\n${MEDICAL_CARD_RULES}`;
  return `\n\n${rules}${examRule(learner, level)}`;
}

/** The value and naming rules alone, for prompts that edit a card. */
export function medicalNotationRules(material: string): string {
  return looksLikeMedicine(material) ? `\n\n${MEDICAL_NOTATION_RULES}` : "";
}

/** How a tutor explains medicine during review, on top of its usual voice. */
const MEDICAL_TUTOR_RULES = `This card is medical, and the student is learning to look after patients.
- Explain the mechanism that produces the fact: the physiology behind a sign, what a drug blocks and what follows from that, what an injured structure can no longer do.
- Tie it to a patient: how this shows up, or what it changes about the next step.
- When students commonly mix this up with something else, say which finding, test or drug tells the two apart.
- Keep doses, cut-offs and units exactly as the card or source gives them, and add none of your own. Write them as plain text.`;

/** Subject guidance for the review tutor, or "". */
export function medicalTutorRules(material: string): string {
  return looksLikeMedicine(material) ? MEDICAL_TUTOR_RULES : "";
}
