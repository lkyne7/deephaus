import { z } from "zod";
import {
  CLASSIFY_MAX_CARDS,
  COVERAGE_MAX_OBJECTIVES,
  RESTRUCTURE_MAX_GROUPS,
  TAG_TREE_MAX_TAGS,
  cleanTagPath,
  sanitizeEditedCard,
  type CardWriterResult,
  type CheckCoverageInput,
  type ClassifiedCard,
  type ClassifyTagsInput,
  type CoverageVerdict,
  type DeckAgentToolResult,
  type DeckAgentTurnState,
  type RestructureCardsInput,
  type RestructuredGroup,
  type ScanItem,
  type ScanSourceInput,
  type ScanSourceResult,
  type TagTreeInput,
  type TagTreeResult,
} from "@deephaus/llm";
import {
  cardAudioSnippet,
  cardTextForSpeech,
  parseGenerationSettings,
  speechCredits,
  MAX_TTS_CHARS,
  type AgentPickItem,
  type AgentPickListKind,
  type AgentProposal,
  type ExplainThreadMessage,
} from "@deephaus/shared";
import { CardBatchError, moveCards, suspendCards } from "@/lib/cards/batch";
import { examAtIso } from "@/components/exams/exam-helpers";
import {
  classifyCredits,
  coverageCredits,
  rewriteCredits,
  scanCredits,
  tagTreeCredits,
} from "@/lib/create-agent/credits";
import {
  cardAnswer,
  cardFullText,
  cardQuestion,
  clip,
  filterCards,
  findPassages,
  inPool,
  invalid,
  numbersText,
  orderCards,
  plainText,
  renumber,
  resolveCards,
  shortId,
  type DeckWorkspace,
  type WorkspaceCard,
} from "@/lib/create-agent/deck-workspace";
import { duplicateGroups, findDuplicatePairs, type DuplicateCandidate } from "@/lib/create-agent/duplicates";
import { REPLACE_FIELDS, replaceInCard } from "@/lib/create-agent/find-replace";
import { REVIEW_MAX_PROPOSALS, removalProposal, replaceProposal } from "@/lib/create-agent/proposals";
import { addImages, findImages, type CardImageMaker } from "@/lib/create-agent/card-images";
import { isKnownLink, linkHost, linkKey } from "@/lib/create-agent/web-links";
import { createExamSchema } from "@/lib/exams/schemas";
import { createExam, ExamServiceError } from "@/lib/exams/service";
import { deckNameSchema } from "@/lib/projects/deck-name";
import { parseSegmentPageRange } from "@/lib/sources/chunks";

/**
 * The card assistant's tools beyond reading and writing single cards: asking
 * the person a question, showing a plan, restructuring cards, finding
 * duplicates, bulk edits, scanning a source, checking a syllabus, tag trees,
 * moving and suspending cards, study numbers, exams, study order and audio.
 * Each runs against the same DeckWorkspace as the core tools.
 */

type AnalystBase = "level" | "keys" | "env" | "signal";

export type SpokenClip = { bytes: Uint8Array; mimeType: string; /** Made without the speech service (development), so not charged. */ free?: boolean };

export type OcclusionCardsResult = {
  /** Picture cards made. */
  created: number;
  /** Labelled diagrams the source has. */
  found: number;
  /** Why none were made, in words for the person. */
  message?: string;
  /** The new cards, for the workspace's own list. */
  cards?: Array<{ id: string; created_at: string; sort_order: number }>;
};

/** What became of a web page or video the assistant tried to save as a source. */
export type AddedSourceResult =
  | {
      ok: true;
      id: string;
      title: string;
      type: "website" | "youtube";
      url: string;
      /** Words of text saved (0 when the deck already had it). */
      words: number;
      /** The deck already had this page, so nothing was added. */
      existing?: boolean;
    }
  /** Why it couldn't be added, in words for the person. */
  | { ok: false; message: string };

/**
 * The reading jobs as the workspace uses them, each on the model the
 * person's quality level maps to. The route supplies the real ones.
 */
export interface AgentAnalyst {
  scan(input: Omit<ScanSourceInput, AnalystBase>): Promise<ScanSourceResult>;
  coverage(input: Omit<CheckCoverageInput, AnalystBase>): Promise<CardWriterResult<CoverageVerdict>>;
  restructure(input: Omit<RestructureCardsInput, AnalystBase>): Promise<CardWriterResult<RestructuredGroup>>;
  tagTree(input: Omit<TagTreeInput, AnalystBase>): Promise<TagTreeResult>;
  classify(input: Omit<ClassifyTagsInput, AnalystBase>): Promise<CardWriterResult<ClassifiedCard>>;
  speak(input: { text: string; language?: string | null }): Promise<SpokenClip>;
  /** Make image-occlusion cards from a source's labelled diagrams. */
  occlusionCards?(sourceId: string, max: number): Promise<OcclusionCardsResult>;
  /** Save a web page or YouTube video into the deck as a source. */
  addSource?(url: string, title?: string): Promise<AddedSourceResult>;
  /** Draw a picture for a card. */
  drawImage?: CardImageMaker;
}

// --- Limits -----------------------------------------------------------------------

/** Source text read per scan call, and how many calls one scan makes. */
const SCAN_WINDOW_CHARS = 24000;
const SCAN_MAX_WINDOWS = 6;
/** Items one pick list shows. */
const PICK_LIST_MAX_ITEMS = 80;
/** Objectives one coverage check judges. */
const COVERAGE_MAX_TOTAL = 100;
/** Cards one organize_tags or reorder call files. */
const CLASSIFY_MAX_TOTAL = 1500;
/** Cards one add_audio call speaks. */
const AUDIO_MAX_CARDS = 20;
/** Other decks' cards read for a duplicate search across decks. */
const OTHER_DECK_CARDS_MAX = 20000;
/** Model calls in flight at once within one tool call. */
const CONCURRENCY = 4;
const ID_CHUNK = 300;

// --- Inputs -----------------------------------------------------------------------

const idList = z.array(z.string().min(1)).max(500);
const numberList = z.array(z.number().int().positive()).max(500);
const selector = {
  ids: idList.optional(),
  numbers: numberList.optional(),
  tag: z.string().trim().min(1).max(500).optional(),
  source_id: z.string().optional(),
  all: z.boolean().optional(),
};
type Selector = { ids?: string[]; numbers?: number[]; tag?: string; source_id?: string; all?: boolean };

function hasSelector(value: Selector): boolean {
  return Boolean(value.all || value.tag || value.source_id || (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0);
}

/** A tag and everything filed under it ("Cardiology" matches "Cardiology::Arrhythmias"). */
function underTag(tags: string[], tag: string): boolean {
  const wanted = tag.toLowerCase();
  return tags.some((own) => {
    const lower = own.toLowerCase();
    return lower === wanted || lower.startsWith(`${wanted}::`);
  });
}

function selectCards(ws: DeckWorkspace, value: Selector): { cards: WorkspaceCard[]; missing: string[] } {
  if ((value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0) {
    const { found, missing } = resolveCards(ws.deck.cards, value);
    return { cards: found, missing };
  }
  let cards = ws.deck.cards;
  if (value.source_id) cards = cards.filter((card) => card.source_id === value.source_id);
  if (value.tag) cards = cards.filter((card) => underTag(card.tags, value.tag!));
  return { cards: [...cards], missing: [] };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function textCards(cards: WorkspaceCard[]): WorkspaceCard[] {
  return cards.filter((card) => card.type !== "image-occlusion");
}

/** The words a cloze card hides, or a basic card's back. */
function hiddenAnswer(card: WorkspaceCard): string {
  if (card.type !== "cloze") return plainText(card.back);
  const hidden = [...(card.cloze_text ?? "").matchAll(/\{\{c\d+::([\s\S]+?)(?:::[\s\S]+?)?\}\}/g)].map((match) => match[1]!);
  return plainText(hidden.join(", "));
}

function writerLevel(ws: DeckWorkspace) {
  return ws.writer?.level ?? "medium";
}

/** The level reading jobs are priced at: never above Medium, like the model they run on. */
function readingLevel(ws: DeckWorkspace) {
  const level = writerLevel(ws);
  return level === "high" ? "medium" : level;
}

const unavailable: DeckAgentToolResult = { content: "That isn't available right now.", isError: true };

// --- ask_question / update_tasks ---------------------------------------------------

const askInput = z.object({
  question: z.string().trim().min(1).max(300),
  options: z
    .array(z.object({ label: z.string().trim().min(1).max(80), detail: z.string().trim().max(160).optional() }))
    .min(2)
    .max(6),
  multi: z.boolean().optional(),
});

function ask(ws: DeckWorkspace, input: unknown): DeckAgentToolResult {
  const parsed = askInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  ws.emit({
    type: "question",
    question: {
      question: parsed.data.question,
      options: parsed.data.options.map((option) => ({ label: option.label, ...(option.detail ? { detail: option.detail } : {}) })),
      ...(parsed.data.multi ? { multi: true } : {}),
    },
  });
  return { content: "Shown under your reply. Their answer arrives as their next message." };
}

const tasksInput = z.object({
  tasks: z
    .array(z.object({ label: z.string().trim().min(1).max(90), status: z.enum(["pending", "active", "done"]) }))
    .min(1)
    .max(10),
});

function tasks(ws: DeckWorkspace, input: unknown): DeckAgentToolResult {
  const parsed = tasksInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  ws.emit({ type: "tasks", tasks: parsed.data.tasks });
  return { content: "Shown." };
}

// --- restructure_cards -------------------------------------------------------------

const restructureInput = z
  .object({
    mode: z.enum(["split", "merge", "convert"]),
    ids: idList.optional(),
    numbers: numberList.optional(),
    groups: z.array(z.array(z.number().int().positive()).min(2).max(6)).max(RESTRUCTURE_MAX_GROUPS).optional(),
    target_type: z.enum(["basic", "cloze"]).optional(),
    instructions: z.string().trim().max(1000).optional(),
  })
  .refine((value) => value.mode !== "convert" || Boolean(value.target_type), { message: "convert needs target_type.", path: ["target_type"] })
  .refine((value) => (value.groups?.length ?? 0) + (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name the cards.");

async function restructure(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = restructureInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.analyst) return unavailable;
  const { mode, target_type: targetType } = parsed.data;

  const missing: string[] = [];
  let groups: WorkspaceCard[][];
  if (mode === "merge") {
    const named = parsed.data.groups?.length
      ? parsed.data.groups
      : [resolveCards(ws.deck.cards, parsed.data).found.map((card) => card.number)];
    groups = named.map((numbers) => {
      const { found, missing: gone } = resolveCards(ws.deck.cards, { numbers });
      missing.push(...gone);
      return textCards(found);
    });
    groups = groups.filter((group) => group.length >= 2);
    if (groups.length === 0) return { content: "Merging needs at least two text cards that exist.", isError: true };
  } else {
    const { found, missing: gone } = resolveCards(ws.deck.cards, parsed.data);
    missing.push(...gone);
    let cards = textCards(found);
    if (mode === "convert") cards = cards.filter((card) => card.type !== targetType);
    if (cards.length === 0) {
      return { content: mode === "convert" ? `Those cards are already ${targetType} cards.` : "No text cards to split.", isError: true };
    }
    groups = cards.map((card) => [card]);
  }
  if (groups.length > RESTRUCTURE_MAX_GROUPS) {
    return { content: `That's ${groups.length}; do at most ${RESTRUCTURE_MAX_GROUPS} per call.`, isError: true };
  }

  const level = writerLevel(ws);
  const expected = groups.reduce((sum, group) => sum + (mode === "merge" ? 1 : mode === "split" ? 3 : 2) * (mode === "merge" ? 1 : group.length), 0);
  const held = rewriteCredits(expected, level);
  const charge = await ws.hold(held, "rewrite");
  if (!("settle" in charge)) return charge;
  try {
    const byRef = new Map(groups.map((group, index) => [`g${index + 1}`, group]));
    const result = await ws.analyst.restructure({
      mode,
      targetType,
      instructions: parsed.data.instructions,
      styleGuide: ws.deck.styleGuide,
      groups: [...byRef.entries()].map(([ref, cards]) => ({
        ref,
        cards: cards.map((card) => ({
          ref: shortId(card.id),
          type: card.type,
          front: card.front,
          back: card.back,
          cloze_text: card.cloze_text,
          extra: card.extra,
          source_passage: card.source_quote,
        })),
      })),
    });
    if (result.error || result.cards.length === 0) {
      await charge.release();
      return { content: `Couldn't do that: ${result.error ?? "the writer returned nothing"}.`, isError: true };
    }
    const proposals: AgentProposal[] = [];
    const untouched: number[] = [];
    const unmerged: string[] = [];
    let written = 0;
    for (const group of result.cards) {
      const cards = byRef.get(group.ref)!;
      // A card that already tests one thing comes back alone; there's nothing to offer.
      if (mode === "split" && group.cards.length < 2) {
        untouched.push(cards[0]!.number);
        continue;
      }
      // Cards that test different things come back as many as went in; that isn't a merge.
      if (mode === "merge" && group.cards.length >= cards.length) {
        unmerged.push(cards.map((card) => card.number).join(" and "));
        continue;
      }
      const title =
        mode === "split"
          ? `Split into ${group.cards.length} cards`
          : mode === "merge"
            ? group.cards.length === 1
              ? "Merge into one card"
              : `Merge into ${group.cards.length} cards`
            : group.cards.length > 1
              ? `Change to ${group.cards.length} ${targetType} cards`
              : `Change to a ${targetType} card`;
      const proposal = replaceProposal(cards, group.cards, { title });
      if (!proposal) continue;
      proposals.push(proposal);
      written += group.cards.length;
    }
    const credits = Math.min(held, rewriteCredits(written, level));
    await (credits > 0 ? charge.settle(credits) : charge.release());
    ws.writerCredits += credits;
    if (proposals.length === 0) {
      return {
        content: untouched.length
          ? `Nothing to split: ${untouched.length === 1 ? `card ${untouched[0]} already tests` : `cards ${untouched.join(", ")} already test`} one thing each.`
          : unmerged.length
            ? `Nothing to merge: cards ${unmerged.join("; ")} test different facts, so one card couldn't ask about both without testing two things. Tell the person that, and that nothing changed.`
            : "The writer couldn't restructure these cards.",
      };
    }
    ws.emit({
      type: "review",
      review: { title: mode === "split" ? "Suggested splits" : mode === "merge" ? "Suggested merges" : "Suggested changes", proposals },
    });
    return {
      content: [
        `The person now sees ${plural(proposals.length, "suggestion")} under your reply, each with Accept and Skip: ${proposals.map((p) => `${p.target} → ${p.title.toLowerCase()}`).join("; ")}.`,
        "Accepting replaces the old cards with the new ones, so those cards start their study schedule again. Nothing has changed yet: say so in a sentence, and don't list the new cards.",
        untouched.length ? `Left out (already one fact each): ${untouched.join(", ")}.` : null,
        unmerged.length ? `Not merged (they test different facts): ${unmerged.join("; ")}.` : null,
        missing.length ? `Not found: ${missing.join(", ")}.` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  } catch (error) {
    await charge.release();
    throw error;
  }
}

// --- find_duplicates ---------------------------------------------------------------

const duplicatesInput = z.object({ scope: z.enum(["deck", "all_decks"]).optional(), loose: z.boolean().optional() });

function candidate(card: WorkspaceCard): DuplicateCandidate {
  return { ref: card.id, question: cardQuestion(card), answer: hiddenAnswer(card) };
}

type OtherCard = DuplicateCandidate & { deck: string };

async function otherDeckCards(ws: DeckWorkspace): Promise<OtherCard[] | { error: string }> {
  if (!ws.userId) return { error: "not available" };
  const cards: OtherCard[] = [];
  for (let offset = 0; offset < OTHER_DECK_CARDS_MAX; offset += 1000) {
    const { data, error } = await ws.supabase
      .from("cards")
      .select("id, type, front, back, cloze_text, generation_jobs!inner(sources!inner(project_id, projects!inner(user_id, name, deck_name)))")
      .eq("generation_jobs.sources.projects.user_id", ws.userId)
      .neq("generation_jobs.sources.project_id", ws.deck.deckId)
      .in("type", ["basic", "cloze"])
      .order("id", { ascending: true })
      .range(offset, offset + 999);
    if (error) return { error: error.message };
    type Row = {
      id: string;
      type: "basic" | "cloze";
      front: string | null;
      back: string | null;
      cloze_text: string | null;
      generation_jobs: unknown;
    };
    const page = (data ?? []) as unknown as Row[];
    for (const row of page) {
      const job = (Array.isArray(row.generation_jobs) ? row.generation_jobs[0] : row.generation_jobs) as
        | { sources?: unknown }
        | undefined;
      const source = (Array.isArray(job?.sources) ? job?.sources[0] : job?.sources) as { projects?: unknown } | undefined;
      const project = (Array.isArray(source?.projects) ? source?.projects[0] : source?.projects) as
        | { name?: string | null; deck_name?: string | null }
        | undefined;
      const shaped = { ...row, extra: null, tags: [], number: 0 } as unknown as WorkspaceCard;
      cards.push({
        ref: row.id,
        question: cardQuestion(shaped),
        answer: hiddenAnswer(shaped),
        deck: project?.deck_name || project?.name || "another deck",
      });
    }
    if (page.length < 1000) break;
  }
  return cards;
}

async function duplicates(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = duplicatesInput.safeParse(input ?? {});
  if (!parsed.success) return invalid(parsed.error);
  const own = textCards(ws.deck.cards);
  if (own.length < 2 && parsed.data.scope !== "all_decks") return { content: "The deck has too few cards to compare." };
  const byId = new Map(own.map((card) => [card.id, card]));
  const threshold = parsed.data.loose ? 0.65 : undefined;
  const from = (card: WorkspaceCard) => (card.source_id ? ` (from ${ws.titles.get(card.source_id) ?? "a source"})` : "");
  const proposals: AgentProposal[] = [];
  const disagreements: string[] = [];
  const lines: string[] = [];

  if (parsed.data.scope === "all_decks") {
    const others = await otherDeckCards(ws);
    if ("error" in others) return { content: `Couldn't read the other decks: ${others.error}`, isError: true };
    if (others.length === 0) return { content: "There are no cards in other decks to compare with." };
    const otherById = new Map(others.map((card) => [card.ref, card]));
    const pairs = findDuplicatePairs(own.map(candidate), { others, threshold, limit: 400 });
    const seen = new Set<string>();
    for (const pair of pairs) {
      const card = byId.get(pair.a);
      const match = otherById.get(pair.b);
      if (!card || !match || seen.has(card.id)) continue;
      seen.add(card.id);
      if (pair.answersDiffer) {
        disagreements.push(
          `Card ${card.number} and a card in “${match.deck}” ask the same thing but answer differently: “${clip(hiddenAnswer(card), 120)}” here, “${clip(match.answer, 120)}” there.`,
        );
      } else if (proposals.length < REVIEW_MAX_PROPOSALS) {
        proposals.push(
          removalProposal("delete", [card], {
            title: "Delete this copy",
            reason: `The same card is in “${match.deck}”: “${clip(match.question, 120)}”`,
          }),
        );
      }
    }
    lines.push(
      `Compared this deck's ${own.length} text cards with ${others.length} cards in the person's other decks: ${plural(seen.size, "card")} here ${seen.size === 1 ? "is" : "are"} also somewhere else.`,
    );
  } else {
    const pairs = findDuplicatePairs(own.map(candidate), { threshold, limit: 400 });
    const same = pairs.filter((pair) => !pair.answersDiffer);
    for (const pair of pairs.filter((p) => p.answersDiffer).slice(0, 15)) {
      const a = byId.get(pair.a)!;
      const b = byId.get(pair.b)!;
      disagreements.push(
        `Cards ${a.number} and ${b.number} ask the same thing but answer differently: card ${a.number}${from(a)} says “${clip(hiddenAnswer(a), 120)}”, card ${b.number}${from(b)} says “${clip(hiddenAnswer(b), 120)}”.`,
      );
    }
    const groups = duplicateGroups(same);
    for (const group of groups) {
      if (proposals.length >= REVIEW_MAX_PROPOSALS) break;
      const cards = group.map((id) => byId.get(id)!).filter(Boolean);
      // Keep the copy with the fullest answer; between equals, the older card (it has the study history).
      const keep = [...cards].sort((x, y) => hiddenAnswer(y).length - hiddenAnswer(x).length || y.number - x.number)[0]!;
      const others = cards.filter((card) => card !== keep);
      if (others.length === 0) continue;
      proposals.push(
        removalProposal("delete", others, {
          title: others.length === 1 ? "Delete the duplicate" : `Delete ${others.length} duplicates`,
          reason: `Same question as card ${keep.number}, which stays: “${clip(cardQuestion(keep), 120)}”`,
        }),
      );
    }
    lines.push(
      `Compared ${own.length} text cards: ${plural(groups.length, "set")} of duplicates${disagreements.length ? `, and ${plural(disagreements.length, "pair")} that ask the same thing but disagree` : ""}.`,
    );
  }

  if (proposals.length) {
    ws.emit({ type: "review", review: { title: "Duplicates", proposals } });
    lines.push(
      `The person now sees ${plural(proposals.length, "suggestion")} under your reply (${proposals.map((p) => p.target.toLowerCase()).slice(0, 12).join("; ")}${proposals.length > 12 ? "; …" : ""}), each with Accept and Skip. Nothing is deleted yet; don't delete them yourself and don't list them again.`,
    );
  }
  if (disagreements.length) {
    lines.push("Cards that disagree (tell the person, and offer to check them against the source or the web):", ...disagreements);
  }
  if (!proposals.length && !disagreements.length) lines.push("No duplicates found.");
  return { content: lines.join("\n") };
}

// --- find_replace --------------------------------------------------------------------

const replaceInput = z.object({
  find: z.string().min(1).max(200),
  replace: z.string().max(500),
  match_case: z.boolean().optional(),
  whole_word: z.boolean().optional(),
  fields: z.array(z.enum(["front", "back", "cloze_text", "extra"])).min(1).optional(),
  dry_run: z.boolean().optional(),
  ...selector,
});

async function findReplace(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = replaceInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { cards, missing } = hasSelector(parsed.data) ? selectCards(ws, parsed.data) : { cards: ws.deck.cards, missing: [] as string[] };
  const options = {
    find: parsed.data.find,
    replace: parsed.data.replace,
    matchCase: parsed.data.match_case,
    wholeWord: parsed.data.whole_word,
  };
  const pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }> = [];
  const problems: string[] = [];
  const samples: string[] = [];
  let total = 0;
  for (const card of textCards(cards)) {
    const { update, count } = replaceInCard(card, options, parsed.data.fields ?? REPLACE_FIELDS);
    if (count === 0) continue;
    const safe = sanitizeEditedCard(
      { id: card.id, type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra, tags: card.tags },
      { id: card.id, front: update.front ?? null, back: update.back ?? null, cloze_text: update.cloze_text ?? null, extra: update.extra ?? null, tags: null },
    );
    if (safe === null) {
      problems.push(`card ${card.number}: the replacement would break the card`);
      continue;
    }
    total += count;
    pending.push({ card, update: { ...safe } });
    if (samples.length < 5) {
      const [field, after] = Object.entries(update)[0]!;
      samples.push(`#${card.number}: “${clip(plainText(card[field as keyof typeof update] as string), 90)}” → “${clip(plainText(after), 90)}”`);
    }
  }
  if (pending.length === 0) {
    return { content: `“${parsed.data.find}” doesn't appear in ${cards.length === ws.deck.cards.length ? "the deck" : "those cards"}${problems.length ? ` (skipped: ${problems.join("; ")})` : ""}.` };
  }
  if (parsed.data.dry_run) {
    return {
      content: [
        `${plural(total, "match", "matches")} in ${plural(pending.length, "card")} (${numbersText(pending.map((entry) => entry.card))}). Nothing changed yet. For example:`,
        ...samples,
      ].join("\n"),
    };
  }
  const saved = await ws.save(pending, problems);
  return {
    content: [
      saved.length ? `Replaced ${plural(total, "match", "matches")} in ${plural(saved.length, "card")}: ${numbersText(saved)}. The person can undo.` : null,
      saved.length ? `For example:\n${samples.join("\n")}` : null,
      problems.length ? `Not changed: ${problems.slice(0, 10).join("; ")}.` : null,
      missing.length ? `Not found: ${missing.join(", ")}.` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    isError: saved.length === 0,
  };
}

// --- scan_source / check_coverage ---------------------------------------------------

const scanInput = z.object({
  source_id: z.string().min(1),
  kind: z.enum(["glossary", "exam_questions", "tables", "worked_examples"]),
  focus: z.string().trim().max(300).optional(),
});

/** The stretches of a source a scan reads: all of a short one, or evenly spaced parts of a long one. */
export function scanWindows(text: string, focus?: string): { windows: string[]; share: number } {
  const cap = SCAN_WINDOW_CHARS * SCAN_MAX_WINDOWS;
  if (text.length <= cap) {
    const windows: string[] = [];
    for (let at = 0; at < text.length; at += SCAN_WINDOW_CHARS) windows.push(text.slice(at, at + SCAN_WINDOW_CHARS));
    return { windows, share: 1 };
  }
  if (focus?.trim()) {
    // A long source with a topic named: read the passages about it.
    const passages = findPassages(text, focus, 3000, 60);
    const windows: string[] = [];
    let current = "";
    for (const passage of passages) {
      if (current.length + passage.length > SCAN_WINDOW_CHARS && current) {
        windows.push(current);
        current = "";
        if (windows.length === SCAN_MAX_WINDOWS) break;
      }
      current += `${passage}\n\n`;
    }
    if (current && windows.length < SCAN_MAX_WINDOWS) windows.push(current);
    if (windows.length) return { windows, share: Math.min(1, windows.join("").length / text.length) };
  }
  const windows: string[] = [];
  const stride = (text.length - SCAN_WINDOW_CHARS) / (SCAN_MAX_WINDOWS - 1);
  for (let index = 0; index < SCAN_MAX_WINDOWS; index++) {
    const at = Math.round(index * stride);
    windows.push(text.slice(at, at + SCAN_WINDOW_CHARS));
  }
  return { windows, share: cap / text.length };
}

/** Items from several scans folded together: the same label once, its counts added up. */
export function mergeScanItems(lists: ScanItem[][]): ScanItem[] {
  const merged = new Map<string, ScanItem>();
  for (const list of lists) {
    for (const item of list) {
      const key = item.label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!key) continue;
      const existing = merged.get(key);
      if (existing) {
        existing.count += item.count;
        if (!existing.detail && item.detail) existing.detail = item.detail;
      } else {
        merged.set(key, { ...item });
      }
    }
  }
  return [...merged.values()];
}

const SCAN_LISTS: Record<
  z.infer<typeof scanInput>["kind"],
  { kind: AgentPickListKind; title: (source: string) => string; action: string; noun: string }
> = {
  glossary: { kind: "glossary", title: (source) => `Key terms in ${source}`, action: "Make cards", noun: "term" },
  exam_questions: { kind: "exam_topics", title: (source) => `What ${source} tests`, action: "Make exam-style cards", noun: "topic" },
  tables: { kind: "tables", title: (source) => `Tables in ${source}`, action: "Make cards", noun: "table" },
  worked_examples: { kind: "worked_examples", title: (source) => `Worked examples in ${source}`, action: "Make step cards", noun: "worked example" },
};

/** Scan a source with the reading model, holding and settling its own credits. */
async function runScan(
  ws: DeckWorkspace,
  sourceId: string,
  kind: ScanSourceInput["kind"],
  focus: string | undefined,
): Promise<{ items: ScanItem[]; style: string; share: number } | DeckAgentToolResult> {
  const title = ws.titles.get(sourceId);
  if (!title) return { content: `No source ${sourceId} in this deck.`, isError: true };
  if (!ws.analyst) return unavailable;
  const source = await ws.loadSource(sourceId);
  if (!source?.text) return { content: `${title} has no text to read yet (it may still be processing).`, isError: true };
  const { windows, share } = scanWindows(source.text, focus);
  const level = readingLevel(ws);
  const held = scanCredits(windows.length, level);
  const charge = await ws.hold(held, "scan");
  if (!("settle" in charge)) return charge;
  try {
    const results = await inPool(windows, CONCURRENCY, (text) => ws.analyst!.scan({ kind, sourceTitle: title, text, focus }));
    const ok = results.filter((result) => !result.error);
    if (ok.length === 0) {
      await charge.release();
      return { content: `Couldn't read ${title}: ${results[0]?.error ?? "the reader returned nothing"}.`, isError: true };
    }
    const credits = scanCredits(ok.length, level);
    await charge.settle(credits);
    ws.writerCredits += credits;
    return {
      items: mergeScanItems(ok.map((result) => result.items)),
      style: ok.map((result) => result.style).find(Boolean) ?? "",
      share,
    };
  } catch (error) {
    await charge.release();
    throw error;
  }
}

async function scan(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = scanInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const { source_id: sourceId, kind, focus } = parsed.data;
  const found = await runScan(ws, sourceId, kind, focus);
  if ("content" in found) return found;
  const title = ws.titles.get(sourceId)!;
  const shape = SCAN_LISTS[kind];
  let items = found.items;
  if (kind === "exam_questions") items = [...items].sort((a, b) => b.count - a.count);
  if (items.length === 0) return { content: `Found no ${shape.noun}s in ${title}${focus ? ` about “${focus}”` : ""}.` };
  const shown = items.slice(0, PICK_LIST_MAX_ITEMS);
  ws.emit({
    type: "picklist",
    list: {
      kind: shape.kind,
      title: shape.title(title),
      sourceId,
      ...(found.style ? { note: clip(found.style, 300) } : {}),
      items: shown.map<AgentPickItem>((item) => ({
        label: item.label,
        ...(item.detail ? { detail: clip(item.detail, 200) } : {}),
        ...(item.count > 0 ? { count: item.count } : {}),
      })),
      action: shape.action,
    },
  });
  return {
    content: [
      `Showed the person ${plural(shown.length, shape.noun)} from ${title} as a tick list under your reply, with a “${shape.action}” button. They tick what they want and press it; their choice comes back with their next message, and you then call write_cards with from_picked.`,
      found.share < 1 ? `${title} is long: this read about ${Math.max(1, Math.round(found.share * 100))}% of it. Offer to look at one chapter or topic (focus) for the rest.` : null,
      found.style ? `How its questions are written: ${found.style}` : null,
      `Don't repeat the list; say in a sentence what you found. The first few: ${shown.slice(0, 12).map((item) => item.label + (kind === "exam_questions" && item.count > 1 ? ` (${item.count} questions)` : "")).join("; ")}.`,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

const coverageInput = z
  .object({
    source_id: z.string().optional(),
    objectives: z.array(z.string().trim().min(3).max(400)).max(COVERAGE_MAX_TOTAL).optional(),
    focus: z.string().trim().max(300).optional(),
  })
  .refine((value) => Boolean(value.source_id) || Boolean(value.objectives?.length), "Give the syllabus as source_id, or the objectives themselves.");

async function coverage(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = coverageInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.analyst) return unavailable;
  let objectives = parsed.data.objectives ?? [];
  let share = 1;
  if (objectives.length === 0) {
    const found = await runScan(ws, parsed.data.source_id!, "objectives", parsed.data.focus);
    if ("content" in found) return found;
    objectives = found.items.map((item) => (item.detail && item.detail.length > item.label.length ? `${item.label}: ${item.detail}` : item.label));
    share = found.share;
    if (objectives.length === 0) {
      return { content: `Found no learning objectives in ${ws.titles.get(parsed.data.source_id!)}. Ask the person to paste the syllabus points.` };
    }
  }
  objectives = objectives.slice(0, COVERAGE_MAX_TOTAL);
  const cards = textCards(ws.deck.cards);
  const byRef = new Map(cards.map((card) => [shortId(card.id), card]));
  const entries = objectives.map((objective, index) => ({
    ref: `o${index + 1}`,
    objective,
    candidates: filterCards(cards, { query: objective })
      .slice(0, 6)
      .map((card) => ({ ref: shortId(card.id), question: clip(cardQuestion(card), 200), answer: clip(hiddenAnswer(card) || cardAnswer(card), 200) })),
  }));
  const level = readingLevel(ws);
  const held = coverageCredits(entries.length, level);
  const charge = await ws.hold(held, "scan");
  if (!("settle" in charge)) return charge;
  try {
    const batches: (typeof entries)[] = [];
    for (let i = 0; i < entries.length; i += COVERAGE_MAX_OBJECTIVES) batches.push(entries.slice(i, i + COVERAGE_MAX_OBJECTIVES));
    const results = await inPool(batches, CONCURRENCY, (batch) => ws.analyst!.coverage({ objectives: batch }));
    const verdicts = new Map(results.flatMap((result) => result.cards).map((verdict) => [verdict.ref, verdict]));
    if (verdicts.size === 0) {
      await charge.release();
      return { content: `Couldn't check coverage: ${results[0]?.error ?? "the checker returned nothing"}.`, isError: true };
    }
    const credits = Math.min(held, coverageCredits(verdicts.size, level));
    await charge.settle(credits);
    ws.writerCredits += credits;

    const rank = { missing: 0, partial: 1, covered: 2 } as const;
    const items = entries
      .flatMap((entry) => {
        const verdict = verdicts.get(entry.ref);
        if (!verdict) return [];
        const covering = verdict.cards.map((ref) => byRef.get(ref)?.number).filter((n): n is number => typeof n === "number");
        return [
          {
            label: clip(entry.objective, 240),
            ...(verdict.status !== "covered" && verdict.gap ? { detail: clip(verdict.gap, 200) } : {}),
            status: verdict.status,
            ...(covering.length ? { cards: covering } : {}),
          } satisfies AgentPickItem,
        ];
      })
      .sort((a, b) => rank[a.status!] - rank[b.status!]);
    const count = (status: string) => items.filter((item) => item.status === status).length;
    const summary = `${count("covered")} covered, ${count("partial")} partly covered, ${count("missing")} missing`;
    const gaps = items.filter((item) => item.status !== "covered");
    ws.emit({
      type: "picklist",
      list: {
        kind: "objectives",
        title: parsed.data.source_id ? `${ws.titles.get(parsed.data.source_id)} against your cards` : "Syllabus against your cards",
        sourceId: parsed.data.source_id ?? null,
        note: `${items.length} objectives: ${summary}.`,
        items,
        action: "Write cards for the gaps",
      },
    });
    return {
      content: [
        `Checked ${plural(items.length, "objective")} against the deck's ${cards.length} cards: ${summary}.`,
        `The person now sees the list under your reply with each objective's status and the cards that cover it; the gaps are ticked, with a “Write cards for the gaps” button. Their choice comes back with their next message, and you then call write_cards with from_picked.`,
        share < 1 ? `The syllabus is long: this read about ${Math.max(1, Math.round(share * 100))}% of it.` : null,
        gaps.length ? `Gaps: ${gaps.slice(0, 15).map((item) => `${clip(item.label, 80)} (${item.status})`).join("; ")}${gaps.length > 15 ? "; …" : ""}.` : "Every objective is covered.",
        "Say what you found in two or three sentences; don't repeat the list.",
      ]
        .filter(Boolean)
        .join("\n"),
    };
  } catch (error) {
    await charge.release();
    throw error;
  }
}

// --- organize_tags / rename_tag -------------------------------------------------------

const organizeInput = z
  .object({
    mode: z.enum(["propose", "apply"]),
    instructions: z.string().trim().max(600).optional(),
    tags: z.array(z.string().trim().min(1).max(200)).max(TAG_TREE_MAX_TAGS).optional(),
    replace_existing: z.boolean().optional(),
    ...selector,
  })
  .refine((value) => value.mode !== "apply" || Boolean(value.tags?.length), { message: "apply needs the tree's tags.", path: ["tags"] });

/** A tag tree as indented lines, for the assistant to show. */
export function tagTreeText(paths: string[]): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const path of [...paths].sort((a, b) => a.localeCompare(b))) {
    const parts = path.split("::");
    parts.forEach((part, depth) => {
      const key = parts.slice(0, depth + 1).join("::");
      if (seen.has(key)) return;
      seen.add(key);
      lines.push(`${"  ".repeat(depth)}- ${part}`);
    });
  }
  return lines.join("\n");
}

function classifyText(card: WorkspaceCard): string {
  return clip([cardQuestion(card), hiddenAnswer(card)].filter(Boolean).join(" → "), 220);
}

/** File cards under one of `labels` with the reading model, in batches. */
async function classify(ws: DeckWorkspace, cards: WorkspaceCard[], labels: string[]): Promise<Map<string, string>> {
  const batches: WorkspaceCard[][] = [];
  for (let i = 0; i < cards.length; i += CLASSIFY_MAX_CARDS) batches.push(cards.slice(i, i + CLASSIFY_MAX_CARDS));
  const results = await inPool(batches, CONCURRENCY, (batch) =>
    ws.analyst!.classify({ tags: labels, cards: batch.map((card) => ({ ref: shortId(card.id), text: classifyText(card) })) }),
  );
  const filed = new Map<string, string>();
  for (const result of results) for (const card of result.cards) if (card.tag) filed.set(card.ref, card.tag);
  return filed;
}

async function organizeTags(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = organizeInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.analyst) return unavailable;
  const level = readingLevel(ws);
  const scope = textCards(hasSelector(parsed.data) ? selectCards(ws, parsed.data).cards : ws.deck.cards);
  if (scope.length === 0) return { content: "There are no text cards to tag.", isError: true };

  if (parsed.data.mode === "propose") {
    const held = tagTreeCredits(level);
    const charge = await ws.hold(held, "organize");
    if (!("settle" in charge)) return charge;
    try {
      // An even sample of the deck, so every part of it is seen.
      const step = Math.max(1, Math.floor(scope.length / 150));
      const sample = scope.filter((_, index) => index % step === 0).slice(0, 150).map((card) => clip(cardQuestion(card), 120));
      const result = await ws.analyst.tagTree({
        deckName: ws.deck.deckName,
        sample,
        existingTags: ws.deckTags(),
        sections: ws.deck.sources.map((source) => source.title),
        instructions: parsed.data.instructions,
      });
      if (result.error || result.tags.length === 0) {
        await charge.release();
        return { content: `Couldn't plan a tag tree: ${result.error ?? "nothing came back"}.`, isError: true };
      }
      await charge.settle(held);
      ws.writerCredits += held;
      return {
        content: [
          `A tag tree for ${plural(scope.length, "card")} (nothing is tagged yet):`,
          tagTreeText(result.tags),
          `Leaf tags, to pass to organize_tags with mode "apply" once the person agrees: ${JSON.stringify(result.tags)}`,
          "Show the person the tree as a short nested list and ask whether to apply it (offer the choice with suggest_replies).",
        ].join("\n"),
      };
    } catch (error) {
      await charge.release();
      throw error;
    }
  }

  const tags = [...new Set((parsed.data.tags ?? []).map(cleanTagPath).filter(Boolean))];
  if (tags.length === 0) return { content: "None of those tags is usable.", isError: true };
  const lowerTags = new Set(tags.map((tag) => tag.toLowerCase()));
  // Cards already filed under the tree are done, so a second call carries on where the first stopped.
  const waiting = scope.filter((card) => !card.tags.some((tag) => lowerTags.has(tag.toLowerCase())));
  if (waiting.length === 0) return { content: "Every card is already filed under that tree." };
  const batch = waiting.slice(0, CLASSIFY_MAX_TOTAL);
  const held = classifyCredits(batch.length, level);
  const charge = await ws.hold(held, "organize");
  if (!("settle" in charge)) return charge;
  try {
    const filed = await classify(ws, batch, tags);
    if (filed.size === 0) {
      await charge.release();
      return { content: "Couldn't file the cards under those tags.", isError: true };
    }
    await charge.settle(Math.min(held, classifyCredits(batch.length, level)));
    ws.writerCredits += held;
    const problems: string[] = [];
    const pending = batch.flatMap((card) => {
      const tag = filed.get(shortId(card.id));
      if (!tag) return [];
      const kept = parsed.data.replace_existing ? [] : card.tags.filter((own) => own.toLowerCase() !== tag.toLowerCase());
      return [{ card, update: { tags: [...kept, tag] } as Record<string, unknown> }];
    });
    const saved = await ws.save(pending, problems);
    const counts = new Map<string, number>();
    for (const card of saved) {
      const tag = filed.get(shortId(card.id))!;
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
    const left = waiting.length - batch.length;
    return {
      content: [
        `Tagged ${plural(saved.length, "card")} (the person can undo): ${[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([tag, n]) => `${tag} ${n}`).join(", ")}.`,
        batch.length - pending.length > 0 ? `${plural(batch.length - pending.length, "card")} fitted none of the tags and ${batch.length - pending.length === 1 ? "was" : "were"} left as ${batch.length - pending.length === 1 ? "it was" : "they were"}.` : null,
        left > 0 ? `${plural(left, "card")} still to file: call organize_tags again with the same tags to carry on.` : null,
        problems.length ? `Not saved: ${problems.slice(0, 5).join("; ")}.` : null,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  } catch (error) {
    await charge.release();
    throw error;
  }
}

const renameTagInput = z.object({ from: z.string().trim().min(1).max(500), to: z.string().trim().max(500) });

async function renameTag(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = renameTagInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const from = parsed.data.from.toLowerCase();
  const to = cleanTagPath(parsed.data.to);
  const pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }> = [];
  for (const card of ws.deck.cards) {
    if (!underTag(card.tags, parsed.data.from)) continue;
    const next: string[] = [];
    for (const tag of card.tags) {
      const lower = tag.toLowerCase();
      // The tag itself and everything under it move together.
      const renamed = lower === from ? to : lower.startsWith(`${from}::`) ? (to ? `${to}${tag.slice(from.length)}` : "") : tag;
      if (renamed && !next.some((existing) => existing.toLowerCase() === renamed.toLowerCase())) next.push(renamed);
    }
    pending.push({ card, update: { tags: next } });
  }
  if (pending.length === 0) return { content: `No card is tagged “${parsed.data.from}”.` };
  const problems: string[] = [];
  const saved = await ws.save(pending, problems);
  return {
    content: `${to ? `Renamed “${parsed.data.from}” to “${to}”` : `Removed the tag “${parsed.data.from}”`} on ${plural(saved.length, "card")} (subtags included; the person can undo).${problems.length ? ` Not saved: ${problems.slice(0, 5).join("; ")}.` : ""}`,
    isError: saved.length === 0,
  };
}

// --- move_cards / suspend_cards --------------------------------------------------------

const moveInput = z
  .object({ deck: z.string().trim().min(1).max(200), create: z.boolean().optional(), ...selector })
  .refine(hasSelector, "Say which cards: ids, numbers, a tag, a source, or all.");

async function move(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = moveInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.userId) return unavailable;
  const { cards, missing } = selectCards(ws, parsed.data);
  if (cards.length === 0) return { content: missing.length ? `No such cards: ${missing.join(", ")}.` : "No cards match.", isError: true };

  const { data: deckRows, error: decksError } = await ws.supabase
    .from("projects")
    .select("id, name, deck_name")
    .eq("user_id", ws.userId);
  if (decksError) return { content: `Couldn't read the decks: ${decksError.message}`, isError: true };
  const decks = ((deckRows ?? []) as Array<{ id: string; name: string | null; deck_name: string | null }>).map((row) => ({
    id: row.id,
    name: row.deck_name || row.name || "Untitled deck",
  }));
  const wanted = parsed.data.deck.replace(/\s+/g, " ").toLowerCase();
  const matches = decks.filter((deck) => deck.name.toLowerCase() === wanted && deck.id !== ws.deck.deckId);
  if (matches.length > 1) return { content: `There are ${matches.length} decks called “${parsed.data.deck}”. Ask the person which, or to rename one.`, isError: true };
  let target = matches[0];
  let made = false;
  if (!target) {
    if (ws.deck.deckName.toLowerCase() === wanted) return { content: "Those cards are already in this deck.", isError: true };
    if (!parsed.data.create) {
      const close = decks.filter((deck) => deck.id !== ws.deck.deckId).slice(0, 30).map((deck) => deck.name);
      return {
        content: `There's no deck called “${parsed.data.deck}”. Their decks: ${close.join("; ") || "none besides this one"}. Pass create: true to make it, if a new deck is what they asked for.`,
        isError: true,
      };
    }
    const name = deckNameSchema.safeParse(parsed.data.deck.replace(/\s+/g, " "));
    if (!name.success) return invalid(name.error);
    // The new deck studies like this one.
    const { data: current } = await ws.supabase.from("projects").select("settings").eq("id", ws.deck.deckId).single();
    let settings: unknown;
    try {
      const own = { ...((current as { settings?: Record<string, unknown> | null } | null)?.settings ?? {}) };
      delete own.styleGuide;
      settings = parseGenerationSettings(own);
    } catch {
      settings = parseGenerationSettings({});
    }
    const { data: created, error: createError } = await ws.supabase
      .from("projects")
      .insert({ user_id: ws.userId, name: name.data, deck_name: name.data, settings })
      .select("id")
      .single();
    if (createError || !created) return { content: `Couldn't make the deck: ${createError?.message ?? "unknown error"}`, isError: true };
    target = { id: (created as { id: string }).id, name: name.data };
    made = true;
  }

  const ids = cards.map((card) => card.id);
  let result;
  try {
    result = await moveCards(ws.supabase, ws.userId, ids, target.id);
  } catch (error) {
    if (error instanceof CardBatchError) return { content: `Couldn't move the cards: ${error.message}`, isError: true };
    throw error;
  }
  // Which cards are still here (a card stays when its pictures belong to its source).
  const here = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await ws.supabase
      .from("cards")
      .select("id, generation_jobs!inner(sources!inner(project_id))")
      .eq("generation_jobs.sources.project_id", ws.deck.deckId)
      .in("id", ids.slice(i, i + 100));
    for (const row of (data ?? []) as Array<{ id: string }>) here.add(row.id);
  }
  const moved = ids.filter((id) => !here.has(id));
  ws.dropFromDeck(moved);
  for (const id of moved) ws.otherChangedIds.add(id);
  if (moved.length) ws.emit({ type: "moved", ids: moved, deckId: target.id, deckName: target.name });
  return {
    content: [
      moved.length
        ? `Moved ${plural(moved.length, "card")} to ${made ? "a new deck, " : ""}“${target.name}” with their study history (the person can undo). Cards below them moved up.`
        : `No cards moved to “${target.name}”.`,
      result.kept_for_images ? `${plural(result.kept_for_images, "card")} stayed: their pictures belong to this deck's source.` : null,
      missing.length ? `Not found: ${missing.join(", ")}.` : null,
    ]
      .filter(Boolean)
      .join("\n"),
    isError: moved.length === 0,
  };
}

const suspendInput = z.object({ suspended: z.boolean().optional(), ...selector }).refine(hasSelector, "Say which cards: ids, numbers, a tag, a source, or all.");

async function suspend(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = suspendInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.userId) return unavailable;
  const { cards, missing } = selectCards(ws, parsed.data);
  if (cards.length === 0) return { content: missing.length ? `No such cards: ${missing.join(", ")}.` : "No cards match.", isError: true };
  const suspended = parsed.data.suspended !== false;
  const ids = cards.map((card) => card.id);
  try {
    await suspendCards(ws.supabase, ws.userId, ids, suspended);
  } catch (error) {
    if (error instanceof CardBatchError) return { content: `Couldn't ${suspended ? "suspend" : "unsuspend"} the cards: ${error.message}`, isError: true };
    throw error;
  }
  for (const id of ids) ws.otherChangedIds.add(id);
  ws.emit({ type: "suspended", ids, suspended });
  return {
    content: `${suspended ? "Suspended" : "Unsuspended"} ${plural(ids.length, "card")}${cards.length <= 30 ? `: ${numbersText(cards)}` : ""}. ${
      suspended ? "They stay in the deck but won't come up in study until unsuspended" : "They're back in study"
    } (the person can undo).${missing.length ? ` Not found: ${missing.join(", ")}.` : ""}`,
  };
}

// --- study_overview / find_missed_cards -------------------------------------------------

type ReviewState = { cardId: string; state: number; due: string | null; suspended: boolean; lapses: number; reps: number };

async function loadReviewStates(ws: DeckWorkspace, ids: string[]): Promise<Map<string, ReviewState> | { error: string }> {
  const states = new Map<string, ReviewState>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const { data, error } = await ws.supabase
      .from("card_reviews")
      .select("card_id, state, due, suspended, lapses, reps")
      .in("card_id", ids.slice(i, i + ID_CHUNK));
    if (error) return { error: error.message };
    for (const row of (data ?? []) as Array<{ card_id: string; state: number; due: string | null; suspended: boolean | null; lapses: number; reps: number }>) {
      const existing = states.get(row.card_id);
      // A cloze or picture card has a row per part: it is as far along as its least studied part.
      if (!existing) {
        states.set(row.card_id, { cardId: row.card_id, state: row.state, due: row.due, suspended: row.suspended === true, lapses: row.lapses, reps: row.reps });
      } else {
        existing.suspended = existing.suspended && row.suspended === true;
        existing.lapses = Math.max(existing.lapses, row.lapses);
        existing.reps = Math.min(existing.reps, row.reps);
        if (row.due && (!existing.due || row.due < existing.due)) existing.due = row.due;
        if (row.reps === 0) existing.state = 0;
      }
    }
  }
  return states;
}

const overviewInput = z.object({ exam_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

async function overview(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = overviewInput.safeParse(input ?? {});
  if (!parsed.success) return invalid(parsed.error);
  const cards = ws.deck.cards;
  if (cards.length === 0) return { content: "The deck has no cards yet." };
  const states = await loadReviewStates(ws, cards.map((card) => card.id));
  if ("error" in states) return { content: `Couldn't read the study history: ${states.error}`, isError: true };

  const now = Date.now();
  const examAt = parsed.data.exam_date ? Date.parse(examAtIso(parsed.data.exam_date, null, ws.timezone) ?? "") : NaN;
  const daysLeft = Number.isFinite(examAt) ? Math.max(0, Math.ceil((examAt - now) / 86_400_000)) : null;
  type Group = { total: number; unseen: number; due: number; weak: number; suspended: number };
  const blank = (): Group => ({ total: 0, unseen: 0, due: 0, weak: 0, suspended: 0 });
  const whole = blank();
  const byTag = new Map<string, Group>();
  const bySource = new Map<string, Group>();
  let dueByExam = 0;
  for (const card of cards) {
    const state = states.get(card.id);
    const unseen = !state || state.reps === 0;
    const suspended = state?.suspended === true;
    const due = !unseen && !suspended && state?.due != null && Date.parse(state.due) <= now;
    const weak = !unseen && (state!.lapses >= 2 || state!.state === 3);
    if (!unseen && !suspended && Number.isFinite(examAt) && state?.due != null && Date.parse(state.due) <= examAt) dueByExam++;
    const tagKeys = card.tags.length ? [...new Set(card.tags.map((tag) => tag.split("::")[0]!))] : ["(no tag)"];
    const sourceKey = card.source_id ? (ws.titles.get(card.source_id) ?? "(no source)") : "(no source)";
    const groups = [whole, ...tagKeys.map((key) => byTag.get(key) ?? byTag.set(key, blank()).get(key)!), bySource.get(sourceKey) ?? bySource.set(sourceKey, blank()).get(sourceKey)!];
    for (const group of groups) {
      group.total++;
      if (suspended) group.suspended++;
      else if (unseen) group.unseen++;
      if (due) group.due++;
      if (weak) group.weak++;
    }
  }

  // How much they get through on a day they study, from the last two weeks.
  let pace: string | null = null;
  if (ws.userId) {
    const since = new Date(now - 14 * 86_400_000).toISOString();
    const { data } = await ws.supabase
      .from("review_logs")
      .select("review, response_ms")
      .eq("user_id", ws.userId)
      .eq("undone", false)
      .gte("review", since)
      .order("review", { ascending: false })
      .limit(5000);
    const logs = (data ?? []) as Array<{ review: string; response_ms: number | null }>;
    if (logs.length) {
      const days = new Set(logs.map((log) => log.review.slice(0, 10))).size;
      const times = logs.map((log) => log.response_ms).filter((ms): ms is number => typeof ms === "number" && ms > 0 && ms < 120_000).sort((a, b) => a - b);
      const median = times.length ? times[Math.floor(times.length / 2)]! / 1000 : null;
      const perDay = Math.round(logs.length / days);
      pace = `Last 14 days (all decks): studied on ${plural(days, "day")}, about ${perDay} reviews on a study day${median ? `, ${median.toFixed(0)} seconds a card (about ${Math.max(1, Math.round((perDay * median) / 60))} minutes a day)` : ""}.`;
    } else {
      pace = "No reviews in the last 14 days, so there's no pace to go on.";
    }
  }
  const { data: deckRow } = await ws.supabase.from("projects").select("settings").eq("id", ws.deck.deckId).maybeSingle();
  const newPerDay = (() => {
    try {
      return parseGenerationSettings((deckRow as { settings?: unknown } | null)?.settings ?? {}).newCardsPerDay;
    } catch {
      return null;
    }
  })();

  const line = (name: string, group: Group) =>
    `- ${name}: ${group.total} cards, ${group.unseen} not started, ${group.due} due now, ${group.weak} weak${group.suspended ? `, ${group.suspended} suspended` : ""}`;
  const top = (map: Map<string, Group>) => [...map.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 25);
  return {
    content: [
      `Deck: ${whole.total} cards. ${whole.unseen} not started, ${whole.total - whole.unseen - whole.suspended} in study (${whole.due} due now, ${whole.weak} weak: forgotten twice or more, or being relearned), ${whole.suspended} suspended.`,
      newPerDay ? `New cards a day in this deck's settings: ${newPerDay}.` : null,
      pace,
      daysLeft !== null
        ? `Exam on ${parsed.data.exam_date}: ${plural(daysLeft, "day")} left. ${dueByExam} reviews of started cards fall due before it. Starting every unstarted card by then takes ${daysLeft > 0 ? Math.ceil(whole.unseen / daysLeft) : whole.unseen} new cards a day${newPerDay ? ` (the setting is ${newPerDay})` : ""}.`
        : null,
      byTag.size > 1 || !byTag.has("(no tag)") ? `By top-level tag:\n${top(byTag).map(([name, group]) => line(name, group)).join("\n")}` : "The cards aren't tagged, so there's no breakdown by topic (organize_tags can add one).",
      bySource.size > 1 ? `By source:\n${top(bySource).map(([name, group]) => line(name, group)).join("\n")}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

const missedInput = z.object({
  days: z.number().int().min(1).max(60).optional(),
  exam_only: z.boolean().optional(),
  limit: z.number().int().min(1).max(40).optional(),
});

async function missed(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = missedInput.safeParse(input ?? {});
  if (!parsed.success) return invalid(parsed.error);
  const days = parsed.data.days ?? 7;
  const limit = parsed.data.limit ?? 15;
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const byId = new Map(ws.deck.cards.map((card) => [card.id, card]));
  const ids = [...byId.keys()];
  const misses = new Map<string, number>();
  const asked = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    let query = ws.supabase
      .from("review_logs")
      .select("card_id")
      .in("card_id", chunk)
      .eq("rating", 1)
      .eq("undone", false)
      .gte("review", since)
      .limit(5000);
    if (parsed.data.exam_only) query = query.eq("context", "exam");
    const { data, error } = await query;
    if (error) return { content: `Couldn't read the review history: ${error.message}`, isError: true };
    for (const row of (data ?? []) as Array<{ card_id: string }>) misses.set(row.card_id, (misses.get(row.card_id) ?? 0) + 1);
    // What they asked the Explain chat about these cards says what they didn't understand.
    const { data: threads } = await ws.supabase
      .from("card_explanations")
      .select("card_id, thread")
      .in("card_id", chunk)
      .gte("updated_at", since);
    for (const row of (threads ?? []) as Array<{ card_id: string; thread: unknown }>) {
      const thread = (Array.isArray(row.thread) ? row.thread : []) as ExplainThreadMessage[];
      const questions = thread
        .filter((message) => message?.role === "user" && typeof message.text === "string" && (!message.created_at || message.created_at >= since))
        .map((message) => clip(message.text.replace(/\s+/g, " ").trim(), 200));
      if (questions.length) asked.set(row.card_id, questions.slice(-4));
    }
  }
  if (misses.size === 0 && asked.size === 0) {
    return { content: `No cards missed${parsed.data.exam_only ? " in exam sessions" : ""} and no Explain questions in the last ${plural(days, "day")}.` };
  }
  const ranked = [...new Set([...misses.keys(), ...asked.keys()])]
    .map((id) => ({ card: byId.get(id)!, misses: misses.get(id) ?? 0, questions: asked.get(id) ?? [] }))
    .filter((entry) => entry.card)
    .sort((a, b) => b.misses - a.misses || b.questions.length - a.questions.length)
    .slice(0, limit);
  return {
    content: [
      `Last ${plural(days, "day")}${parsed.data.exam_only ? ", exam sessions only" : ""}: ${plural(misses.size, "card")} answered Again, ${plural(asked.size, "card")} asked about in Explain. The ${ranked.length} that matter most:`,
      ...ranked.map(
        (entry) =>
          `${entry.card.type === "image-occlusion" ? `#${entry.card.number} (picture card)` : cardFullText(entry.card)}\n  ${entry.misses ? `Missed ${plural(entry.misses, "time")}` : "Not missed"}${
            entry.questions.length ? `\n  Asked in Explain: ${entry.questions.map((question) => `“${question}”`).join(" · ")}` : ""
          }`,
      ),
      "To fill the gaps, write new cards (write_cards) that come at each missed idea from another side: the step before it, the reason behind it, a contrast with what it gets confused with, or what the Explain question was really asking. Don't repeat the missed cards themselves.",
    ].join("\n"),
  };
}

// --- create_exam ---------------------------------------------------------------------

const examInput = z.object({
  name: z.string().trim().min(1).max(120),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD."),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM (24 hour).").optional(),
  tags: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
  source_ids: z.array(z.string()).max(50).optional(),
});

async function exam(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = examInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.userId) return unavailable;
  const examAt = examAtIso(parsed.data.date, parsed.data.time ?? null, ws.timezone);
  if (!examAt) return { content: "That date doesn't parse. Use YYYY-MM-DD.", isError: true };
  const sourceIds = (parsed.data.source_ids ?? []).filter((id) => ws.titles.has(id));
  const tags = parsed.data.tags ?? [];
  // Covers what was named, otherwise the whole deck.
  const selection = tags.length || sourceIds.length ? { tags, source_ids: sourceIds } : { deck_ids: [ws.deck.deckId] };
  const body = createExamSchema.safeParse({
    name: parsed.data.name,
    exam_at: examAt,
    timezone: ws.timezone,
    has_time: Boolean(parsed.data.time),
    ...selection,
  });
  if (!body.success) return invalid(body.error);
  try {
    const created = await createExam(ws.supabase, ws.userId, body.data);
    const made = created as unknown as { id?: string; exam?: { id?: string } };
    const id = made.id ?? made.exam?.id ?? "";
    ws.emit({ type: "exam", exam: { id, name: parsed.data.name, examAt } });
    return {
      content: `Set up the exam “${parsed.data.name}” for ${parsed.data.date}${parsed.data.time ? ` at ${parsed.data.time}` : ""} (${ws.timezone}), covering ${
        tags.length || sourceIds.length
          ? [tags.length ? `the tags ${tags.join(", ")}` : null, sourceIds.length ? sourceIds.map((sid) => ws.titles.get(sid)).join(", ") : null].filter(Boolean).join(" and ")
          : "this whole deck"
      }. It's on the Exams page, which plans the study sessions up to the day; the person sees a link to it under your reply.`,
    };
  } catch (error) {
    if (error instanceof ExamServiceError) return { content: `Couldn't set up the exam: ${error.message}.`, isError: true };
    throw error;
  }
}

// --- reorder_cards -------------------------------------------------------------------

const reorderInput = z
  .object({ order: z.enum(["source", "basics_first", "custom"]), numbers: numberList.optional() })
  .refine((value) => value.order !== "custom" || Boolean(value.numbers?.length), { message: "custom needs the card numbers, first to study first.", path: ["numbers"] });

const STUDY_LEVELS = [
  "Foundations: definitions and basic ideas the other cards build on",
  "Core: the main facts, mechanisms and rules",
  "Advanced: details, exceptions, numbers and applications",
];

/** Where a card sits in its source: the page, slide or section number of its ref. */
function refPosition(ref: string | null): number {
  if (!ref) return Number.MAX_SAFE_INTEGER;
  const page = parseSegmentPageRange(ref);
  if (page) return page.start;
  const number = /(\d+)\D*$/.exec(ref);
  return number ? Number(number[1]) : Number.MAX_SAFE_INTEGER;
}

async function reorder(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = reorderInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const cards = ws.deck.cards;
  if (cards.length < 2) return { content: "There's nothing to reorder." };
  // Oldest source first, then the order within it.
  const sourceRank = new Map([...ws.deck.sources].reverse().map((source, index) => [source.id, index]));
  const bySource = (a: WorkspaceCard, b: WorkspaceCard) =>
    (sourceRank.get(a.source_id ?? "") ?? 999) - (sourceRank.get(b.source_id ?? "") ?? 999) ||
    refPosition(a.source_ref) - refPosition(b.source_ref) ||
    a.sort_order - b.sort_order ||
    (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0);

  let ordered: WorkspaceCard[];
  let how: string;
  let credits = 0;
  if (parsed.data.order === "source") {
    ordered = [...cards].sort(bySource);
    how = "the order of their sources";
  } else if (parsed.data.order === "custom") {
    const { found, missing } = resolveCards(cards, { numbers: parsed.data.numbers });
    if (found.length === 0) return { content: `No such cards: ${missing.join(", ")}.`, isError: true };
    const byNumber = new Map(found.map((card) => [card.number, card]));
    const first = parsed.data.numbers!.map((number) => byNumber.get(number)).filter((card): card is WorkspaceCard => Boolean(card));
    const firstIds = new Set(first.map((card) => card.id));
    ordered = [...new Map(first.map((card) => [card.id, card])).values(), ...[...cards].sort((a, b) => a.sort_order - b.sort_order).filter((card) => !firstIds.has(card.id))];
    how = "your order, those cards first";
  } else {
    if (!ws.analyst) return unavailable;
    const scope = textCards(cards).slice(0, CLASSIFY_MAX_TOTAL);
    const level = readingLevel(ws);
    const held = classifyCredits(scope.length, level);
    const charge = await ws.hold(held, "organize");
    if (!("settle" in charge)) return charge;
    try {
      const filed = await classify(ws, scope, STUDY_LEVELS);
      if (filed.size === 0) {
        await charge.release();
        return { content: "Couldn't sort the cards by difficulty.", isError: true };
      }
      await charge.settle(held);
      ws.writerCredits += held;
      credits = held;
      const rank = (card: WorkspaceCard) => {
        const level = STUDY_LEVELS.indexOf(filed.get(shortId(card.id)) ?? "");
        return level === -1 ? 1 : level;
      };
      ordered = [...cards].sort((a, b) => rank(a) - rank(b) || bySource(a, b));
      how = "basics first, then the main facts, then the details";
    } catch (error) {
      await charge.release();
      throw error;
    }
  }

  // Study takes new cards lowest sort_order first.
  const base = Math.min(...cards.map((card) => card.sort_order));
  const changes = ordered.map((card, index) => ({ card, sortOrder: base + index })).filter((entry) => entry.card.sort_order !== entry.sortOrder);
  if (changes.length === 0) return { content: `The cards are already in that order (${how}).` };
  let failed = 0;
  await inPool(changes, 12, async ({ card, sortOrder }) => {
    const { error } = await ws.supabase.from("cards").update({ sort_order: sortOrder }).eq("id", card.id);
    if (error) failed++;
    else card.sort_order = sortOrder;
  });
  void credits;
  ws.deck.cards.splice(0, ws.deck.cards.length, ...orderCards(ws.deck.cards));
  renumber(ws.deck.cards);
  ws.emit({ type: "refresh" });
  return {
    content: `New cards now come up in ${how}${failed ? ` (${plural(failed, "card")} couldn't be moved)` : ""}. Cards already in study keep their schedule. The list on screen reloaded and some card numbers changed, so look cards up again before naming a number.`,
    isError: failed === changes.length,
  };
}

// --- add_audio / make_occlusion_cards --------------------------------------------------

const audioInput = z
  .object({
    ids: idList.optional(),
    numbers: numberList.optional(),
    speak: z.enum(["front", "answer"]).optional(),
    language: z.string().trim().max(40).optional(),
  })
  .refine((value) => (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name at least one card.");

async function audio(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = audioInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  if (!ws.analyst || !ws.userId) return unavailable;
  const { found, missing } = resolveCards(ws.deck.cards, parsed.data);
  const cards = textCards(found);
  if (cards.length === 0) return { content: missing.length ? `No such cards: ${missing.join(", ")}.` : "No text cards to add audio to.", isError: true };
  if (cards.length > AUDIO_MAX_CARDS) return { content: `That's ${cards.length} cards; add audio to at most ${AUDIO_MAX_CARDS} per call.`, isError: true };
  const speak = parsed.data.speak ?? "front";

  const skipped: string[] = [];
  const jobs = cards.flatMap((card) => {
    // The clip sits with the answer, so it plays once the card is turned.
    const field = card.type === "cloze" ? "extra" : "back";
    const spoken = cardTextForSpeech(
      card.type === "cloze" ? (speak === "answer" ? hiddenAnswer(card) : plainText(card.cloze_text)) : speak === "answer" ? card.back : card.front,
    );
    if ((card[field] ?? "").includes("<audio")) {
      skipped.push(`card ${card.number} already has audio`);
      return [];
    }
    if (!spoken || spoken.length > MAX_TTS_CHARS) {
      skipped.push(`card ${card.number} has ${spoken ? "too much text" : "no text"} to read`);
      return [];
    }
    return [{ card, field, spoken } as const];
  });
  if (jobs.length === 0) return { content: `No audio added: ${skipped.join("; ")}.`, isError: true };

  const held = jobs.reduce((sum, job) => sum + speechCredits(job.spoken), 0);
  const charge = await ws.hold(held, "speech");
  if (!("settle" in charge)) return charge;
  try {
    let charged = 0;
    const problems: string[] = [];
    const results = await inPool(jobs, 3, async (job) => {
      try {
        const clipAudio = await ws.analyst!.speak({ text: job.spoken, language: parsed.data.language });
        const path = `${ws.userId}/${job.card.id}/${Date.now()}-speech.mp3`;
        const { error } = await ws.supabase.storage
          .from("card-media")
          .upload(path, Buffer.from(clipAudio.bytes), { contentType: clipAudio.mimeType, upsert: false, cacheControl: "31536000" });
        if (error) throw new Error(error.message);
        if (!clipAudio.free) charged += speechCredits(job.spoken);
        const url = ws.supabase.storage.from("card-media").getPublicUrl(path).data.publicUrl;
        const current = (job.card[job.field] ?? "").trim();
        return { card: job.card, update: { [job.field]: `${current}${current ? "\n\n" : ""}${cardAudioSnippet(url, "Pronunciation")}` } as Record<string, unknown> };
      } catch (error) {
        problems.push(`card ${job.card.number}: ${error instanceof Error ? clip(error.message, 120) : "couldn't make the clip"}`);
        return null;
      }
    });
    const pending = results.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
    const saved = await ws.save(pending, problems);
    await (charged > 0 ? charge.settle(Math.min(held, charged)) : charge.release());
    ws.writerCredits += Math.min(held, charged);
    for (const card of saved) ws.writerIds.add(card.id);
    return {
      content: [
        saved.length ? `Added a spoken clip of the ${speak === "answer" ? "answer" : "front"} to ${plural(saved.length, "card")}: ${numbersText(saved)}. It plays with the answer.` : null,
        skipped.length ? `Skipped: ${skipped.join("; ")}.` : null,
        problems.length ? `Failed: ${problems.slice(0, 5).join("; ")}.` : null,
        missing.length ? `Not found: ${missing.join(", ")}.` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      isError: saved.length === 0,
    };
  } catch (error) {
    await charge.release();
    throw error;
  }
}

const occlusionInput = z.object({ source_id: z.string().min(1), max: z.number().int().min(1).max(6).optional() });

async function occlusion(ws: DeckWorkspace, input: unknown): Promise<DeckAgentToolResult> {
  const parsed = occlusionInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const title = ws.titles.get(parsed.data.source_id);
  if (!title) return { content: `No source ${parsed.data.source_id} in this deck.`, isError: true };
  if (!ws.analyst?.occlusionCards) return unavailable;
  const result = await ws.analyst.occlusionCards(parsed.data.source_id, parsed.data.max ?? 3);
  if (result.created === 0) {
    return { content: result.message ?? `Found no labelled diagrams in ${title} to make picture cards from.`, isError: Boolean(result.message) };
  }
  // The new cards take the top numbers, like any added card.
  const fresh = [...(result.cards ?? [])]
    .sort((a, b) => a.sort_order - b.sort_order)
    .map<WorkspaceCard>((card) => ({
      ...card,
      number: 0,
      type: "image-occlusion",
      front: null,
      back: null,
      cloze_text: null,
      extra: null,
      tags: [],
      source_id: parsed.data.source_id,
      source_ref: null,
      source_quote: null,
    }));
  ws.deck.cards.unshift(...fresh);
  renumber(ws.deck.cards);
  for (const card of fresh) ws.otherChangedIds.add(card.id);
  ws.emit({ type: "refresh" });
  return {
    content: `Made ${plural(result.created, "image-occlusion card")} from the labelled diagrams in ${title}: each hides its labels one at a time. They're at the top of the list (the list reloaded, so card numbers moved down by ${result.created}).${
      result.found > result.created ? ` ${title} has ${result.found} labelled diagrams in all; call again for more.` : ""
    } The person can adjust the hidden areas by opening a card.`,
  };
}

// --- add_source ------------------------------------------------------------------------

/** Sources one message may add. */
export const ADD_SOURCE_MAX = 3;

const addSourceInput = z.object({ url: z.string().trim().min(4).max(2048) });

async function addSource(ws: DeckWorkspace, input: unknown, state: DeckAgentTurnState): Promise<DeckAgentToolResult> {
  const parsed = addSourceInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const url = /^[a-z][a-z0-9+.-]*:/i.test(parsed.data.url) ? parsed.data.url : `https://${parsed.data.url}`;
  // Only a page its own search returned, or a link in the person's words: a
  // web page can't have it fetch an address of that page's choosing.
  if (!isKnownLink(url, state.webResults.map((result) => result.url), ws.linkText)) {
    return {
      content: "That link isn't from your web searches this message or from the person. Search first and pass a result's address exactly, or ask the person for the link.",
      isError: true,
    };
  }
  if (!ws.analyst?.addSource) return unavailable;
  if (ws.addedSources.length >= ADD_SOURCE_MAX) {
    return { content: `You've added ${ADD_SOURCE_MAX} sources this message, which is the most one message can add. Offer to add more next.`, isError: true };
  }
  const key = linkKey(url);
  const found = state.webResults.find((result) => linkKey(result.url) === key);
  const result = await ws.analyst.addSource(url, found?.title);
  if (!result.ok) {
    return { content: `Couldn't add that page: ${result.message} Try another result, or tell the person it can't be read.`, isError: true };
  }
  if (result.existing || ws.titles.has(result.id)) {
    // Make sure the tools can use it even if the deck's list left it out.
    if (!ws.titles.has(result.id)) {
      ws.titles.set(result.id, result.title);
      ws.deck.sources.unshift({ id: result.id, title: result.title, type: result.type, cardCount: 0 });
    }
    return { content: `The deck already has that page as the source “${result.title}” [${result.id}]. Nothing was added; use it as it is.` };
  }
  ws.titles.set(result.id, result.title);
  ws.deck.sources.unshift({ id: result.id, title: result.title, type: result.type, cardCount: 0 });
  const added = { id: result.id, title: result.title, type: result.type, url: result.url };
  ws.addedSources.push(added);
  ws.emit({ type: "source_added", source: added });
  return {
    content: `Added “${result.title}” [${result.id}] to the deck's sources: ${result.type === "youtube" ? "the video's captions" : "the page's text"}, about ${result.words.toLocaleString("en-US")} words. The person sees it under your reply and in the deck's sources. Its id works now with write_cards (source_id), outline_source, scan_source, read_source and generate_cards.`,
  };
}

// --- Dispatch --------------------------------------------------------------------------

export async function runExtraTool(
  ws: DeckWorkspace,
  name: string,
  input: unknown,
  state: DeckAgentTurnState,
): Promise<DeckAgentToolResult> {
  switch (name) {
    case "add_source":
      return addSource(ws, input, state);
    case "ask_question":
      return ask(ws, input);
    case "update_tasks":
      return tasks(ws, input);
    case "restructure_cards":
      return restructure(ws, input);
    case "find_duplicates":
      return duplicates(ws, input);
    case "find_replace":
      return findReplace(ws, input);
    case "scan_source":
      return scan(ws, input);
    case "check_coverage":
      return coverage(ws, input);
    case "organize_tags":
      return organizeTags(ws, input);
    case "rename_tag":
      return renameTag(ws, input);
    case "move_cards":
      return move(ws, input);
    case "suspend_cards":
      return suspend(ws, input);
    case "study_overview":
      return overview(ws, input);
    case "find_missed_cards":
      return missed(ws, input);
    case "create_exam":
      return exam(ws, input);
    case "reorder_cards":
      return reorder(ws, input);
    case "add_audio":
      return audio(ws, input);
    case "make_occlusion_cards":
      return occlusion(ws, input);
    case "find_images":
      return findImages(ws, input);
    case "add_images":
      return addImages(ws, input, ws.analyst?.drawImage);
    default:
      return { content: `Unknown tool: ${name}`, isError: true };
  }
}

/** The step label for one of these tools, or null when the tool isn't one of them. */
export function extraStepLabel(ws: DeckWorkspace, name: string, value: Record<string, unknown>): string | null {
  const count = (key: string) => (Array.isArray(value[key]) ? (value[key] as unknown[]).length : 0);
  const named = count("ids") + count("numbers");
  const cards = (n: number) => (n ? `${n} ${n === 1 ? "card" : "cards"}` : "cards");
  const source = typeof value.source_id === "string" ? ws.titles.get(value.source_id) : undefined;
  switch (name) {
    case "ask_question":
    case "update_tasks":
      return "";
    case "add_source":
      return typeof value.url === "string" ? `Adding a source from ${clip(linkHost(/^[a-z][a-z0-9+.-]*:/i.test(value.url) ? value.url : `https://${value.url}`), 40)}` : "Adding a source";
    case "restructure_cards":
      // Nothing changes until the person accepts, so these don't claim the change.
      return value.mode === "merge" ? "Planning a merge" : value.mode === "convert" ? `Planning a change of type for ${cards(named)}` : `Planning how to split ${cards(named)}`;
    case "find_duplicates":
      return value.scope === "all_decks" ? "Comparing with your other decks" : "Looking for duplicates";
    case "find_replace":
      return typeof value.find === "string" ? `${value.dry_run ? "Finding" : "Replacing"} “${clip(value.find, 32)}”` : "Replacing text";
    case "scan_source": {
      const what = { glossary: "key terms", exam_questions: "what it tests", tables: "tables", worked_examples: "worked examples" }[String(value.kind)] ?? "it";
      return source ? `Scanning ${clip(source, 40)} for ${what}` : "Scanning a source";
    }
    case "check_coverage":
      return "Checking the syllabus against your cards";
    case "organize_tags":
      return value.mode === "apply" ? "Sorting cards into tags" : "Planning a tag tree";
    case "rename_tag":
      return "Tagging cards";
    case "move_cards":
      return typeof value.deck === "string" ? `Moving cards to ${clip(value.deck, 40)}` : "Moving cards";
    case "suspend_cards":
      return value.suspended === false ? "Setting cards back to study" : `Suspending ${cards(named)}`;
    case "study_overview":
      return "Looking at your study numbers";
    case "find_missed_cards":
      return "Looking at what you missed";
    case "create_exam":
      return "Setting up the exam";
    case "reorder_cards":
      return "Ordering new cards";
    case "add_audio":
      return `Adding audio to ${cards(named)}`;
    case "make_occlusion_cards":
      return source ? `Building picture cards from ${clip(source, 40)}` : "Building picture cards";
    case "find_images": {
      const queries = Array.isArray(value.queries) ? value.queries.filter((q): q is string => typeof q === "string") : [];
      const query = queries.length > 1 ? ` for ${queries.length} cards` : (queries[0] ?? value.query) ? ` of ${clip(String(queries[0] ?? value.query), 40)}` : "";
      const only = Array.isArray(value.from) && value.from.length === 1 ? value.from[0] : null;
      const from = only === "wikimedia" ? " on Wikimedia Commons" : only === "wikipedia" ? " on Wikipedia" : only === "sources" ? (source ? ` in ${clip(source, 40)}` : " in your sources") : "";
      return `Looking for pictures${query}${from}`;
    }
    case "add_images": {
      const items = Array.isArray(value.items) ? (value.items as Array<Record<string, unknown>>) : [];
      const drawing = items.some((item) => typeof item?.generate === "string");
      return `${drawing ? "Drawing pictures for" : "Adding pictures to"} ${cards(items.length)}`;
    }
    default:
      return null;
  }
}
