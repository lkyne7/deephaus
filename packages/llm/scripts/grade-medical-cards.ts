/**
 * Grade generated cards the way a medical educator would, or a biology
 * lecturer with --field life-sciences.
 *
 *   tsx scripts/grade-medical-cards.ts <results.json> [...] --out <dir> [--judges a,b] [--env-file f] [--pairs base,variant] [--learner "a nursing student preparing for NCLEX"]
 *
 * Per card: accuracy, yield, whether the cue pins one answer, what kind of
 * knowledge it tests, whether Extra adds understanding. Per set: how many of
 * the passage's high-yield points have a card. With --pairs, a blind A/B vote
 * between two prompt variants for the same model and passage.
 */
import { createHash, randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import type { GeneratedCard, TextChunk } from "@deephaus/shared";
import { callJson, createClients, fromCaller, loadEnvFiles, mapLimit, parseModelSpec, type Clients, type ModelSpec } from "./model-clients.js";

interface CompareResults {
  files: string[];
  variant?: string;
  chunks: TextChunk[];
  summaries: Array<{ id: string; cards: number }>;
  results: Array<Array<{ cards: GeneratedCard[] }>>;
}
interface CardSet { prompt: string; model: string; chunk: TextChunk; cards: GeneratedCard[] }

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: "string" },
    judges: { type: "string", default: "gpt-6.2-sol@medium,claude-opus-5-5@medium" },
    "env-file": { type: "string", multiple: true },
    pairs: { type: "string" },
    learner: { type: "string" },
    field: { type: "string", default: "medicine" },
  },
});
loadEnvFiles(values["env-file"]);
const outDir = fromCaller(values.out!);
await mkdir(path.join(outDir, "cache"), { recursive: true });
const judges = values.judges!.split(",").map((id) => parseModelSpec(id.trim()));
const clients: Clients = createClients(judges);

const sets: CardSet[] = [];
for (const file of positionals) {
  const data = JSON.parse(await readFile(fromCaller(file), "utf8")) as CompareResults;
  data.summaries.forEach((summary, m) =>
    data.chunks.forEach((chunk, c) =>
      sets.push({ prompt: data.variant ?? "current", model: summary.id, chunk, cards: data.results[m]![c]!.cards }),
    ),
  );
}

async function cached<T>(judge: ModelSpec, kind: string, system: string, user: string, schema: Record<string, unknown>): Promise<T | null> {
  const key = createHash("sha256").update([judge.id, kind, system, user].join("\u0000")).digest("hex").slice(0, 24);
  const file = path.join(outDir, "cache", `${kind}-${key}.json`);
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    /* not cached */
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const call = await callJson(clients, judge, { system, user, schemaName: kind, schema });
    if (call.content) {
      try {
        const parsed = JSON.parse(call.content) as T;
        await writeFile(file, JSON.stringify(parsed));
        return parsed;
      } catch {
        /* retry */
      }
    } else if (attempt === 1) console.error(`\n${judge.id} ${kind}: ${call.error}`);
  }
  return null;
}

const lifeSciences = values.field === "life-sciences";
const PERSONA = lifeSciences
  ? `You are a university biology lecturer who writes exam questions for first- and second-year students and has used Anki through a biology degree. You know what biology exams (AP, A-level, IB, university courses, the biology section of the MCAT) test.`
  : `You are a physician-educator who writes board-review material and has used Anki decks such as AnKing through medical school and residency. You know what licensing exams (USMLE, MCCQE, NCLEX, NAPLEX) test and what clinicians need at the bedside.`;

// ---- high-yield points per passage
const POINTS_SCHEMA = {
  type: "object",
  properties: {
    audience: { type: "string" },
    points: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "string" }, point: { type: "string" } },
        required: ["id", "point"],
        additionalProperties: false,
      },
    },
  },
  required: ["audience", "points"],
  additionalProperties: false,
};
function pointsUser(chunk: TextChunk): string {
  return `A learner uploaded the passage below to make flashcards. Say in a few words who the likely audience is (for example ${lifeSciences ? '"AP Biology student", "first-year biology undergraduate"' : '"preclinical medical student", "emergency medicine resident", "nursing student"'}). Then list the HIGH-YIELD points in it: the facts that learner should still know months from now because they are tested on that audience's exams or matter in practice. One fact per entry, ids H1, H2, ... Leave out background, history, citations, study statistics and anything a strong student would not bother to memorise. Most passages have 8 to 20.

Passage:
"""
${chunk.text}
"""`;
}

// ---- per-card grading
const GRADE_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          n: { type: "integer" },
          accuracy: { type: "string", enum: ["correct", "imprecise", "wrong", "unsafe"] },
          yield: { type: "string", enum: ["high", "medium", "low"] },
          one_answer: { type: "boolean" },
          kind: { type: "string", enum: ["isolated_fact", "mechanism_or_why", "clinical_application", "number_or_threshold", "comparison_or_discriminator", "list", "trivia"] },
          extra: { type: "string", enum: ["none", "restates", "adds_understanding"] },
          points: { type: "array", items: { type: "string" } },
          note: { type: "string" },
        },
        required: ["n", "accuracy", "yield", "one_answer", "kind", "extra", "points", "note"],
        additionalProperties: false,
      },
    },
  },
  required: ["cards"],
  additionalProperties: false,
};
const GRADE_SYSTEM = `${PERSONA}

You grade flashcards made from a passage. For each card:
- accuracy: "correct"; "imprecise" (true but loosely worded, missing a needed qualifier such as population, route, unit or timing, or the cue fits more than the stated answer); "wrong" (contradicts the passage or accepted ${lifeSciences ? "biology" : "medicine"}); "unsafe" (wrong in a way that could harm a patient if remembered: a wrong dose, threshold, contraindication or first action).
- yield: "high" (a fact this audience is tested on or uses in practice), "medium" (reasonable but secondary), "low" (background, trivia, study statistics, or something nobody needs to memorise).
- one_answer: true when the cue, read months later without the passage, leads to exactly one answer. False when several answers fit, the subject is unclear, or the card can be answered from its own wording.
- kind: what the card asks for. "isolated_fact" (a term or association with no reason attached), "mechanism_or_why", "clinical_application" (a presentation, finding or scenario leading to a diagnosis, test or action), "number_or_threshold", "comparison_or_discriminator" (what tells two look-alikes apart), "list" (asks for several items at once), "trivia".
- extra: for a card with an Extra or a back that goes beyond the bare answer: "adds_understanding" when it explains why or links to something clinically useful, "restates" when it repeats the card. "none" when there is nothing beyond the answer.
- points: ids of the high-yield points the card tests (empty if none).
- note: under 20 words, only when something is wrong.`;

function formatCard(card: GeneratedCard, n: number): string {
  // A one-by-one card is a list: its blanks share a number and are revealed in turn.
  const list = card.oneByOne ? "\n(A list card: the learner recalls the items one at a time, each revealed in turn. Grade it as one list, not as a card with several answers.)" : "";
  if (card.type === "cloze") return `Card ${n} [cloze${card.oneByOne ? ", one by one" : ""}]\nText: ${card.clozeText}${card.extra ? `\nExtra: ${card.extra}` : ""}${list}`;
  return `Card ${n} [basic]\nQ: ${card.front}\nA: ${card.back}${card.extra ? `\nExtra: ${card.extra}` : ""}`;
}
type Points = { audience: string; points: Array<{ id: string; point: string }> };
function gradeUser(set: CardSet, points: Points): string {
  return `Audience: ${points.audience}

Passage:
"""
${set.chunk.text}
"""

High-yield points:
${points.points.map((p) => `${p.id}: ${p.point}`).join("\n")}

Cards:
${set.cards.map((card, i) => formatCard(card, i + 1)).join("\n\n")}`;
}

// ---- pairwise
const PAIR_SCHEMA = {
  type: "object",
  properties: { winner: { type: "string", enum: ["A", "B", "tie"] }, reason: { type: "string" } },
  required: ["winner", "reason"],
  additionalProperties: false,
};
const PAIR_SYSTEM = `${PERSONA}

Two flashcard decks were made from the same passage. Decide which one the learner is better off studying for months: it should be accurate, cover what is high-yield for this audience, skip what is not, cue one clear answer per card, test knowledge the way exams and practice use it, and not waste reviews on duplicates or oversized cards. More cards is only better when the extra cards are worth reviewing. Answer "tie" only when you truly cannot separate them. Give the reason in under 40 words.`;

type Grade = { cards: Array<{ n: number; accuracy: string; yield: string; one_answer: boolean; kind: string; extra: string; points: string[]; note: string }> };

const pointsJudge = judges[0]!;
const chunksBySource = new Map<string, TextChunk>();
for (const set of sets) chunksBySource.set(set.chunk.text, set.chunk);
const pointsByText = new Map<string, Points>();
await mapLimit([...chunksBySource.values()], 5, async (chunk) => {
  const points = await cached<Points>(pointsJudge, "points", PERSONA, pointsUser(chunk), POINTS_SCHEMA);
  if (points) pointsByText.set(chunk.text, points);
});

interface Row { prompt: string; model: string; judge: string; source: string; cards: number; grade: Grade; points: number; covered: number }
const rows: Row[] = [];
const jobs = sets.flatMap((set) => judges.map((judge) => ({ set, judge }))).filter((job) => job.set.cards.length > 0);
let done = 0;
await mapLimit(jobs, 6, async ({ set, judge }) => {
  const points = pointsByText.get(set.chunk.text);
  if (!points) return;
  const grade = await cached<Grade>(judge, "grade", GRADE_SYSTEM, gradeUser(set, points), GRADE_SCHEMA);
  done += 1;
  process.stdout.write(`\r  graded ${done}/${jobs.length}`);
  if (!grade) return;
  const ids = new Set(points.points.map((p) => p.id));
  const covered = new Set(grade.cards.filter((c) => c.accuracy !== "wrong" && c.accuracy !== "unsafe").flatMap((c) => c.points).filter((id) => ids.has(id)));
  rows.push({ prompt: set.prompt, model: set.model, judge: judge.id, source: set.chunk.sourceRef, cards: set.cards.length, grade, points: points.points.length, covered: covered.size });
});
process.stdout.write("\n");

function summarize(group: Row[]) {
  const cards = group.flatMap((row) => row.grade.cards);
  const pct = (count: number) => (cards.length ? Math.round((1000 * count) / cards.length) / 10 : 0);
  const count = (test: (c: Grade["cards"][number]) => boolean) => cards.filter(test).length;
  const points = group.reduce((sum, row) => sum + row.points, 0);
  const covered = group.reduce((sum, row) => sum + row.covered, 0);
  return {
    cardsPerPassage: Math.round((10 * group.reduce((sum, row) => sum + row.cards, 0)) / group.length) / 10,
    keep: pct(count((c) => c.accuracy === "correct" && c.yield !== "low" && c.one_answer)),
    correct: pct(count((c) => c.accuracy === "correct")),
    imprecise: pct(count((c) => c.accuracy === "imprecise")),
    wrong: pct(count((c) => c.accuracy === "wrong")),
    unsafe: pct(count((c) => c.accuracy === "unsafe")),
    highYield: pct(count((c) => c.yield === "high")),
    lowYield: pct(count((c) => c.yield === "low")),
    oneAnswer: pct(count((c) => c.one_answer)),
    clinical: pct(count((c) => c.kind === "clinical_application")),
    why: pct(count((c) => c.kind === "mechanism_or_why")),
    discriminator: pct(count((c) => c.kind === "comparison_or_discriminator")),
    isolated: pct(count((c) => c.kind === "isolated_fact")),
    list: pct(count((c) => c.kind === "list")),
    extraHelps: pct(count((c) => c.extra === "adds_understanding")),
    coverage: points ? Math.round((1000 * covered) / points) / 10 : 0,
  };
}
const groupBy = <T,>(items: T[], key: (item: T) => string) => {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
};
const summary: Record<string, unknown> = {};
for (const [key, group] of groupBy(rows, (row) => `${row.prompt} | ${row.model}`)) summary[key] = summarize(group);
for (const [key, group] of groupBy(rows, (row) => `${row.prompt} | ${row.model} | judge ${row.judge}`)) summary[key] = summarize(group);
for (const [key, group] of groupBy(rows, (row) => `${row.prompt} | ALL`)) summary[key] = summarize(group);
console.table(Object.fromEntries(Object.entries(summary).filter(([key]) => !key.includes("judge"))));

// pairwise votes
const pairResults: Array<{ model: string; source: string; judge: string; winner: string; reason: string }> = [];
if (values.pairs) {
  const [base, variant] = values.pairs.split(",");
  const pairJobs = sets
    .filter((set) => set.prompt === base)
    .flatMap((a) => {
      const b = sets.find((set) => set.prompt === variant && set.model === a.model && set.chunk.text === a.chunk.text);
      return b && a.cards.length && b.cards.length ? judges.map((judge) => ({ a, b, judge })) : [];
    });
  await mapLimit(pairJobs, 6, async ({ a, b, judge }) => {
    const flip = createHash("sha256").update(a.model + a.chunk.text + judge.id).digest()[0]! % 2 === 1;
    const [first, second] = flip ? [b, a] : [a, b];
    const audience = pointsByText.get(a.chunk.text)?.audience ?? "medical learner";
    const user = `Audience: ${values.learner ?? audience}\n\nPassage:\n"""\n${a.chunk.text}\n"""\n\nDeck A (${first.cards.length} cards):\n${first.cards.map((c, i) => formatCard(c, i + 1)).join("\n\n")}\n\n=====\n\nDeck B (${second.cards.length} cards):\n${second.cards.map((c, i) => formatCard(c, i + 1)).join("\n\n")}`;
    const vote = await cached<{ winner: string; reason: string }>(judge, "pair", PAIR_SYSTEM, user, PAIR_SCHEMA);
    if (!vote) return;
    const winner = vote.winner === "tie" ? "tie" : (vote.winner === "A") !== flip ? base! : variant!;
    pairResults.push({ model: a.model, source: a.chunk.sourceRef, judge: judge.id, winner, reason: vote.reason });
  });
  const tally: Record<string, Record<string, number>> = {};
  for (const vote of pairResults) {
    for (const key of [vote.model, "ALL", `judge ${vote.judge}`]) {
      tally[key] ??= {};
      tally[key]![vote.winner] = (tally[key]![vote.winner] ?? 0) + 1;
    }
  }
  console.table(tally);
}
void randomInt;
await writeFile(path.join(outDir, "medical-grades.json"), JSON.stringify({ summary, rows, pairResults, points: [...pointsByText.entries()].map(([text, p]) => ({ start: text.slice(0, 80), ...p })) }, null, 2));
console.log(`Wrote ${path.join(outDir, "medical-grades.json")}`);
