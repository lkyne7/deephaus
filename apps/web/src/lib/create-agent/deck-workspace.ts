import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  CARD_AUDIT_MAX_CARDS,
  CARD_RECIPES,
  CARD_WRITER_MAX_CARDS,
  safeWebUrl,
  sanitizeEditedCard,
  type AuditCardsInput,
  type CardAudit,
  type CardWriterResult,
  type DeckAgentToolResult,
  type DeckAgentTurnState,
  type EditableCard,
  type RewriteCardsInput,
  type RewrittenCard,
  type WriteCardsInput,
  type WrittenCard,
} from "@deephaus/llm";
import {
  MAX_STYLE_GUIDE_CHARS,
  qualityLevelLabel,
  type CardMix,
  type DetailChoice,
  type QualityLevel,
  type SourceType,
  type WebSource,
} from "@deephaus/shared";
import { auditCredits, rewriteCredits, writeCredits } from "@/lib/create-agent/credits";
import { extraStepLabel, runExtraTool, type AgentAnalyst } from "@/lib/create-agent/workspace-tools";
import { auditProposals } from "@/lib/create-agent/proposals";
import { findOrCreateDeckJob } from "@/lib/cards/deck-job";
import { outlineSections } from "@/lib/create-agent/outline";
import { buildGenerationChunks, buildSourceChunks, WEB_SOURCE_REF_PREFIX } from "@/lib/sources/chunks";
import { deckNameSchema } from "@/lib/projects/deck-name";
import type {
  AgentAddedCard,
  AgentAddedSource,
  AgentCardFields,
  AgentEditedCard,
  AgentEvent,
  AgentView,
} from "@/lib/create-agent/events";

/**
 * Everything the card assistant's tools touch during one message: the deck's
 * cards (loaded once, numbered as the Create list shows them), its sources,
 * and the changes made so far. Tools read and write through the person's own
 * Supabase client, so row-level security still applies.
 */

export type WorkspaceCard = AgentCardFields & {
  id: string;
  /** Position in the Create list: 1 is the newest card. */
  number: number;
  type: "basic" | "cloze" | "image-occlusion";
  source_id: string | null;
  source_ref: string | null;
  source_quote: string | null;
  created_at: string;
  sort_order: number;
};

export type WorkspaceSource = { id: string; title: string; type: string; cardCount: number };

/** A source's text as loaded for a tool. */
export type LoadedSource = { type: string; text: string };

/** The kind of card each kind of picked list is written as, unless the request says otherwise. */
const PICKED_RECIPE = {
  glossary: "definitions",
  tables: "table",
  worked_examples: "steps",
  exam_topics: "exam",
  objectives: undefined,
} as const;

/** Picked items written per card-writer call. */
const PICKED_ITEMS_PER_BATCH = 10;

/** Text reduced to lowercase words, for finding a quote in a source whatever its spacing. */
function flatWords(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export type DeckSnapshot = {
  deckId: string;
  deckName: string;
  cards: WorkspaceCard[];
  sources: WorkspaceSource[];
  /** The deck's lasting card-writing instructions ("" when it has none). */
  styleGuide: string;
  /** How densely generation covers a source, for outline estimates. */
  detailLevel: DetailChoice;
  /** The card types chosen in the deck's settings (the writer follows them too). */
  cardTypes?: CardMix[];
};

/** A credit hold for one card-writer call. */
export interface WriterCharge {
  settle(credits: number): Promise<void>;
  release(): Promise<void>;
}

/**
 * The card writer as the workspace uses it: the quality level's model, and a
 * way to hold credits for each call. The route supplies the real one.
 */
export interface AgentWriter {
  level: QualityLevel;
  write(input: Omit<WriteCardsInput, "level" | "keys" | "env">): Promise<CardWriterResult<WrittenCard>>;
  rewrite(input: Omit<RewriteCardsInput, "level" | "keys" | "env">): Promise<CardWriterResult<RewrittenCard>>;
  audit(input: Omit<AuditCardsInput, "level" | "keys" | "env">): Promise<CardWriterResult<CardAudit>>;
  /** Throws when the person doesn't have enough credits. */
  reserve(credits: number, kind: WriterKind): Promise<WriterCharge>;
}

export type WriterKind = "write" | "rewrite" | "audit" | "scan" | "organize" | "speech" | "image";

const LOAD_PAGE = 1000;
/** Decks larger than this load their newest cards only. */
export const WORKSPACE_MAX_CARDS = 6000;
const PREVIEW_CHARS = 110;
/** Card saves in flight at once. */
const SAVE_CONCURRENCY = 8;
const SOURCE_READ_CHARS = 8000;
/** Source text sent to the card writer for one write_cards call. */
const WRITER_SOURCE_CHARS = 12000;
/** Most cards one write_cards call writes, in batches of at most CARD_WRITER_MAX_CARDS. */
export const WRITE_MAX_CARDS = 200;
/** Most cards one audit_cards call checks. */
export const AUDIT_MAX_CARDS = 200;
/** Card-writer calls in flight at once within one tool call. */
const WRITER_CONCURRENCY = 4;
/** Tappable replies shown under a message, and their longest text. */
const MAX_SUGGESTIONS = 3;
const SUGGESTION_CHARS = 48;

// --- Pure helpers (unit-tested) ---------------------------------------------

/** Newest first, then deck order: the Create list's order. */
export function orderCards<T extends { created_at: string; sort_order: number; id: string }>(cards: T[]): T[] {
  return [...cards].sort((a, b) => {
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

export function renumber(cards: WorkspaceCard[]): void {
  cards.forEach((card, index) => {
    card.number = index + 1;
  });
}

/** Card text as plain words: tags, cloze braces and Markdown marks stripped. */
export function plainText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/<[a-z/!][^>]*>/gi, " ")
    .replace(/\{\{c\d+::([\s\S]+?)(?:::([\s\S]+?))?\}\}/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Text reduced to lowercase words, for checking that card text came from the person. */
function wordsOnly(value: string | null | undefined): string {
  return plainText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Whether `value` appears word for word (ignoring case, punctuation and formatting) in `message`. */
export function isDictated(value: string | null | undefined, message: string): boolean {
  const words = wordsOnly(value);
  return words === "" || ` ${wordsOnly(message)} `.includes(` ${words} `);
}

/**
 * The id the assistant sees: the first 8 characters, which is unique in any
 * real deck and costs a fraction of the tokens of a full id, in every result
 * it reads and every edit it writes. Tools accept it or the full id.
 */
export function shortId(id: string): string {
  return id.slice(0, 8);
}

/** A card by full id, or by an id prefix of 6+ characters that matches only one card. */
export function cardById(cards: WorkspaceCard[], id: string): WorkspaceCard | undefined {
  const exact = cards.find((card) => card.id === id);
  if (exact || id.length < 6) return exact;
  const matches = cards.filter((card) => card.id.startsWith(id));
  return matches.length === 1 ? matches[0] : undefined;
}

/** Run `work` over `items` with at most `limit` running at once, keeping order. */
export async function inPool<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function searchWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 2);
}

function cardHaystack(card: WorkspaceCard): string {
  return [card.front, card.back, card.cloze_text, card.extra, card.tags.join(" "), card.source_ref]
    .map((field) => plainText(field).toLowerCase())
    .join(" \n ");
}

export type CardFilter = {
  query?: string;
  ids?: string[];
  numbers?: number[];
  source_id?: string;
  tag?: string;
  untagged?: boolean;
  type?: WorkspaceCard["type"];
};

/**
 * Cards matching every filter given. With search words, cards that contain all
 * of them come first, then cards that contain some, most matches first.
 */
export function filterCards(cards: WorkspaceCard[], filter: CardFilter): WorkspaceCard[] {
  let result = cards;
  if (filter.ids?.length) {
    // Full ids or the short ones the assistant is shown.
    const ids = new Set(filter.ids.map((id) => cardById(cards, id)?.id).filter(Boolean));
    result = result.filter((card) => ids.has(card.id));
  }
  if (filter.numbers?.length) {
    const numbers = new Set(filter.numbers);
    result = result.filter((card) => numbers.has(card.number));
  }
  if (filter.source_id) result = result.filter((card) => card.source_id === filter.source_id);
  if (filter.tag) {
    const tag = filter.tag.toLowerCase();
    result = result.filter((card) => card.tags.some((t) => t.toLowerCase() === tag));
  }
  if (filter.untagged) result = result.filter((card) => card.tags.length === 0);
  if (filter.type) result = result.filter((card) => card.type === filter.type);

  const words = searchWords(filter.query ?? "");
  if (words.length === 0) return result;
  const scored = result
    .map((card) => {
      const haystack = cardHaystack(card);
      const hits = words.filter((word) => haystack.includes(word)).length;
      return { card, hits };
    })
    .filter((entry) => entry.hits > 0);
  scored.sort((a, b) => b.hits - a.hits || a.card.number - b.card.number);
  return scored.map((entry) => entry.card);
}

/** Resolve cards named by id or number; reports the ones that don't exist. */
export function resolveCards(
  cards: WorkspaceCard[],
  ref: { ids?: string[]; numbers?: number[] },
): { found: WorkspaceCard[]; missing: string[] } {
  const byNumber = new Map(cards.map((card) => [card.number, card]));
  const found = new Map<string, WorkspaceCard>();
  const missing: string[] = [];
  for (const id of ref.ids ?? []) {
    const card = cardById(cards, id);
    if (card) found.set(card.id, card);
    else missing.push(id);
  }
  for (const number of ref.numbers ?? []) {
    const card = byNumber.get(number);
    if (card) found.set(card.id, card);
    else missing.push(`#${number}`);
  }
  return { found: [...found.values()], missing };
}

export function cardQuestion(card: WorkspaceCard): string {
  return card.type === "cloze" ? plainText(card.cloze_text) : plainText(card.front);
}

export function cardAnswer(card: WorkspaceCard): string {
  return card.type === "cloze" ? plainText(card.extra) : plainText(card.back);
}

/**
 * Whether a patch gives the card nothing new: every field it sets (among the
 * ones the card's type has) already reads that way. The sanitizer answers
 * null for this and for a patch that would break the card alike, and only the
 * second is a problem to report.
 */
export function leavesCardUnchanged(
  card: Pick<WorkspaceCard, "type" | "front" | "back" | "cloze_text" | "extra" | "tags">,
  patch: { front?: string | null; back?: string | null; cloze_text?: string | null; extra?: string | null; tags?: string[] | null },
): boolean {
  const same = (next: string | null | undefined, current: string | null) =>
    next == null || next.trim() === (current ?? "").trim();
  const sameTags =
    patch.tags == null ||
    (patch.tags.length === card.tags.length && patch.tags.every((tag, index) => tag.trim() === card.tags[index]));
  if (!sameTags) return false;
  if (card.type === "cloze") return same(patch.cloze_text, card.cloze_text) && same(patch.extra, card.extra);
  if (card.type === "basic") return same(patch.front, card.front) && same(patch.back, card.back);
  return same(patch.front, card.front);
}

/** One card as a compact line pair for find_cards. */
export function cardPreview(card: WorkspaceCard, sourceTitles: ReadonlyMap<string, string>): string {
  const meta = [
    card.type,
    card.tags.length ? `tags: ${card.tags.join(", ")}` : null,
    card.source_id ? `source: ${sourceTitles.get(card.source_id) ?? card.source_id}` : null,
    card.source_ref,
  ]
    .filter(Boolean)
    .join(" · ");
  const question = clip(cardQuestion(card), PREVIEW_CHARS) || "(empty)";
  const answer = clip(cardAnswer(card), PREVIEW_CHARS);
  return `#${card.number} [${shortId(card.id)}] ${meta}\n  ${card.type === "cloze" ? "Text" : "Q"}: ${question}${
    answer ? `\n  ${card.type === "cloze" ? "Extra" : "A"}: ${answer}` : ""
  }`;
}

/** A card's new text in full, for reporting what the writer wrote. */
export function cardFullText(card: WorkspaceCard): string {
  const parts =
    card.type === "cloze"
      ? [`Text: ${card.cloze_text ?? ""}`, card.extra ? `Extra: ${card.extra}` : null]
      : [`Q: ${card.front ?? ""}`, card.back ? `A: ${card.back}` : null];
  return `#${card.number} [${shortId(card.id)}] ${card.type}${card.tags.length ? ` · tags: ${card.tags.join(", ")}` : ""}\n  ${parts
    .filter(Boolean)
    .map((part) => clip(part!, 600))
    .join("\n  ")}`;
}

/** A card in full for get_cards. */
export function cardDetail(card: WorkspaceCard, sourceTitles: ReadonlyMap<string, string>) {
  return {
    number: card.number,
    id: shortId(card.id),
    type: card.type,
    ...(card.type === "cloze"
      ? { cloze_text: card.cloze_text, extra: card.extra }
      : { front: card.front, back: card.back }),
    tags: card.tags,
    source: card.source_id ? (sourceTitles.get(card.source_id) ?? card.source_id) : null,
    source_ref: card.source_ref,
    source_passage: card.source_quote,
  };
}

/** The <context> block that opens each message: the deck and what's on screen. */
export function describeContext(deck: DeckSnapshot, view: AgentView, options: { timezone?: string; now?: Date } = {}): string {
  const titles = new Map(deck.sources.map((source) => [source.id, source.title]));
  const byId = new Map(deck.cards.map((card) => [card.id, card]));
  const timezone = options.timezone ?? "UTC";
  let today: string;
  try {
    today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).format(options.now ?? new Date());
  } catch {
    today = (options.now ?? new Date()).toISOString().slice(0, 10);
  }
  const lines = [
    `<context>`,
    `Today: ${today} (${timezone})`,
    view.newDeck
      ? `Deck: just made for this message, with no name yet and no cards (name it with rename_deck once you know the topic)`
      : `Deck: ${deck.deckName} (${deck.cards.length} cards)`,
  ];
  if (deck.sources.length) {
    lines.push("Sources:");
    for (const source of deck.sources) {
      lines.push(`- ${source.title} [${source.id}] ${source.type}, ${source.cardCount} cards`);
    }
  } else {
    lines.push("Sources: none");
  }
  lines.push(
    deck.styleGuide
      ? `Style guide (the deck's lasting card-writing instructions):\n"""\n${deck.styleGuide}\n"""`
      : "Style guide: none yet",
  );
  const types = deck.cardTypes ?? [];
  if (types.length) {
    const named = types.includes("basic") && types.includes("cloze")
      ? "both basic and cloze (a mix)"
      : types.includes("cloze")
        ? "cloze (fill in the blank) only"
        : "basic (front/back) only";
    lines.push(`Card types chosen in the deck's settings: ${named}. Write these unless the person asks for another type.`);
  }
  const selection = view.selection?.text?.trim();
  if (selection) {
    const from = view.selection?.sourceTitle?.trim() || (view.selection?.sourceId ? titles.get(view.selection.sourceId) : null);
    lines.push(
      `The person selected this passage${from ? ` in ${from}` : ""} and attached it to their message (write from it with from_selection):\n"""\n${clip(selection, 1500)}\n"""`,
    );
  }
  const picked = view.picked;
  if (picked?.items.length) {
    const what = {
      glossary: "terms",
      objectives: "syllabus objectives",
      exam_topics: "exam topics",
      tables: "tables",
      worked_examples: "worked examples",
    }[picked.kind];
    const from = picked.sourceId ? titles.get(picked.sourceId) : null;
    lines.push(
      `The person picked ${picked.items.length} ${what}${from ? ` from ${from}` : ""} in the list you showed and pressed its button (write cards for them with write_cards and from_picked; the writer gets every item, so don't copy them into the instructions):`,
      ...picked.items.slice(0, 30).map((item) => `- ${clip(item.label, 120)}${item.detail ? `: ${clip(item.detail, 120)}` : ""}`),
    );
    if (picked.items.length > 30) lines.push(`- …and ${picked.items.length - 30} more`);
    if (picked.note?.trim()) lines.push(`About them: ${clip(picked.note.trim(), 300)}`);
  }
  const open = view.openCardId ? byId.get(view.openCardId) : undefined;
  if (open) lines.push(`Open in the side panel ("this card"): card ${open.number} [${shortId(open.id)}]: ${clip(cardQuestion(open), 120)}`);
  const selected = (view.selectedIds ?? []).map((id) => byId.get(id)).filter((card): card is WorkspaceCard => Boolean(card));
  if (selected.length) {
    const count = Math.max(view.selectedCount ?? 0, selected.length);
    const shown = selected.slice(0, 40).map((card) => `${card.number} [${shortId(card.id)}]`);
    lines.push(
      view.selectedAll
        ? `Selected in the list: every card it shows (${count} cards), e.g. ${shown.join(", ")}${count > shown.length ? ", …" : ""}`
        : `Selected in the list: ${count} cards: ${shown.join(", ")}${count > shown.length ? ", …" : ""}`,
    );
  }
  if (view.readingSourceId && titles.has(view.readingSourceId)) {
    lines.push(`Reading in the left pane: ${titles.get(view.readingSourceId)} [${view.readingSourceId}]`);
  }
  if (view.filterSourceId && titles.has(view.filterSourceId)) {
    lines.push(`The list shows only cards from ${titles.get(view.filterSourceId)}`);
  }
  if (view.showingNew) lines.push("The list shows only new cards the person hasn't opened yet");
  const search = view.search?.trim();
  if (search) lines.push(`The list shows only cards matching their search for “${clip(search, 80)}”`);
  const tag = view.tag?.trim();
  if (tag) lines.push(`The list shows only cards tagged “${clip(tag, 80)}” (or a subtag of it)`);
  if (view.state) lines.push(`The list shows only ${view.state} cards`);
  // A narrowed list shows no card numbers, so a number from the person there is their own count.
  if (search || tag || view.state || view.showingNew || (view.filterSourceId && titles.has(view.filterSourceId))) {
    lines.push("While the list is narrowed the person sees no card numbers: a number they give is their own count down that list, not a deck number, so work out which card they mean");
  }
  lines.push(`</context>`);
  return lines.join("\n");
}

/** Passages of a source around the query words, merged where they overlap. */
export function findPassages(text: string, query: string, radius = 500, maxPassages = 8): string[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const lower = text.toLowerCase();
  const hits: number[] = [];
  for (const word of words) {
    let from = 0;
    while (hits.length < 200) {
      const at = lower.indexOf(word, from);
      if (at < 0) break;
      hits.push(at);
      from = at + word.length;
    }
  }
  hits.sort((a, b) => a - b);
  const ranges: Array<[number, number]> = [];
  for (const at of hits) {
    const start = Math.max(0, at - radius);
    const end = Math.min(text.length, at + radius);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }
  // Passages with the most hits read best.
  const density = (range: [number, number]) => hits.filter((at) => at >= range[0] && at < range[1]).length;
  return ranges
    .map((range) => ({ range, score: density(range) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, maxPassages)
    .sort((a, b) => a.range[0] - b.range[0])
    .map(({ range }) => `[chars ${range[0]}–${range[1]}] ${text.slice(range[0], range[1]).trim()}`);
}

// --- Loading -------------------------------------------------------------------

type CardRow = {
  id: string;
  type: WorkspaceCard["type"];
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[] | null;
  source_ref: string | null;
  source_quote: string | null;
  created_at: string;
  sort_order: number | null;
  generation_jobs: { source_id: string | null } | Array<{ source_id: string | null }> | null;
};

function sourceTitle(row: { title: string | null; type: string }): string {
  return row.title?.trim() || (row.type === "text" ? "Pasted text" : row.type);
}

/**
 * The deck as the assistant sees it. `hiddenIds` are cards the page has
 * already taken out of the list (a delete still in its undo window), so the
 * numbers match what the person sees and a just-deleted card isn't found again.
 */
export async function loadDeckSnapshot(
  supabase: SupabaseClient,
  deck: { id: string; name: string; styleGuide?: string | null; detailLevel?: DetailChoice; cardTypes?: CardMix[] },
  hiddenIds: readonly string[] = [],
): Promise<DeckSnapshot> {
  const rows: CardRow[] = [];
  for (let offset = 0; offset < WORKSPACE_MAX_CARDS; offset += LOAD_PAGE) {
    const { data, error } = await supabase
      .from("cards")
      .select(
        "id, type, front, back, cloze_text, extra, tags, source_ref, source_quote, created_at, sort_order, generation_jobs!inner(source_id, sources!inner(project_id))",
      )
      .eq("generation_jobs.sources.project_id", deck.id)
      .order("created_at", { ascending: false })
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + LOAD_PAGE - 1);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as unknown as CardRow[];
    rows.push(...page);
    if (page.length < LOAD_PAGE) break;
  }

  const hidden = new Set(hiddenIds);
  const cards = orderCards(
    rows.filter((row) => !hidden.has(row.id)).map<WorkspaceCard>((row) => {
      const job = Array.isArray(row.generation_jobs) ? row.generation_jobs[0] : row.generation_jobs;
      return {
        id: row.id,
        number: 0,
        type: row.type,
        front: row.front,
        back: row.back,
        cloze_text: row.cloze_text,
        extra: row.extra,
        tags: Array.isArray(row.tags) ? row.tags : [],
        source_id: job?.source_id ?? null,
        source_ref: row.source_ref,
        source_quote: row.source_quote,
        created_at: row.created_at,
        sort_order: row.sort_order ?? 0,
      };
    }),
  );
  renumber(cards);

  const { data: sourceRows, error: sourceError } = await supabase
    .from("sources")
    .select("id, type, title")
    .eq("project_id", deck.id)
    .not("type", "in", "(topic,apkg)")
    // Hand-written cards hang off an empty text source with nothing to read.
    .or("type.neq.text,raw_text.neq.")
    .order("created_at", { ascending: false });
  if (sourceError) throw new Error(sourceError.message);
  // Cards under a source that isn't listed (hand-written, topic or Anki import)
  // have no source the assistant can name or read, so they show as having none
  // rather than as an unexplained id.
  const listed = new Set(((sourceRows ?? []) as Array<{ id: string }>).map((row) => row.id));
  for (const card of cards) {
    if (card.source_id && !listed.has(card.source_id)) card.source_id = null;
  }
  const counts = new Map<string, number>();
  for (const card of cards) {
    if (card.source_id) counts.set(card.source_id, (counts.get(card.source_id) ?? 0) + 1);
  }
  const sources = ((sourceRows ?? []) as Array<{ id: string; type: string; title: string | null }>).map<WorkspaceSource>(
    (row) => ({
      id: row.id,
      type: row.type,
      title: sourceTitle(row),
      cardCount: counts.get(row.id) ?? 0,
    }),
  );

  return {
    deckId: deck.id,
    deckName: deck.name,
    cards,
    sources,
    styleGuide: deck.styleGuide?.trim() ?? "",
    detailLevel: deck.detailLevel ?? "medium",
    cardTypes: deck.cardTypes,
  };
}

// --- Tool inputs -----------------------------------------------------------------

const idList = z.array(z.string().min(1)).max(500);
const numberList = z.array(z.number().int().positive()).max(500);

const findInput = z.object({
  query: z.string().max(500).optional(),
  ids: idList.optional(),
  numbers: numberList.optional(),
  source_id: z.string().optional(),
  tag: z.string().max(100).optional(),
  untagged: z.boolean().optional(),
  type: z.enum(["basic", "cloze", "image-occlusion"]).optional(),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

const refInput = z
  .object({ ids: idList.optional(), numbers: numberList.optional() })
  .refine((value) => (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name at least one card.");

const fieldText = z.string().max(20000);
const editInput = z.object({
  edits: z
    .array(
      z.object({
        id: z.string().min(1),
        front: fieldText.optional(),
        back: fieldText.optional(),
        cloze_text: fieldText.optional(),
        extra: fieldText.optional(),
        tags: z.array(z.string().max(100)).max(50).optional(),
      }),
    )
    .min(1)
    .max(100),
});

const addInput = z.object({
  cards: z
    .array(
      z.object({
        type: z.enum(["basic", "cloze"]),
        front: fieldText.optional(),
        back: fieldText.optional(),
        cloze_text: fieldText.optional(),
        extra: fieldText.optional(),
        tags: z.array(z.string().max(100)).max(50).optional(),
        source_id: z.string().optional(),
      }),
    )
    .min(1)
    .max(30),
});

const deleteInput = refInput;

const writeInput = z
  .object({
    instructions: z.string().trim().min(1).max(6000),
    count: z.number().int().min(1).max(WRITE_MAX_CARDS),
    subtopics: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    source_id: z.string().optional(),
    query: z.string().max(300).optional(),
    from_selection: z.boolean().optional(),
    from_picked: z.boolean().optional(),
    card_style: z.enum(CARD_RECIPES).optional(),
    like_cards: z.array(z.number().int().positive()).max(8).optional(),
    web_sources: z.array(z.object({ url: z.string().max(2000), title: z.string().max(300) })).max(20).optional(),
  })
  // Without a query the writer would get the start of the source, not the part asked about.
  .refine((value) => !value.source_id || value.from_picked || Boolean(value.query?.trim()) || Boolean(value.subtopics?.length), {
    message: "With source_id, give a query naming the topic, so the writer gets the right part of the source.",
    path: ["query"],
  })
  .refine((value) => value.from_picked || value.count <= CARD_WRITER_MAX_CARDS || (value.subtopics?.length ?? 0) >= Math.ceil(value.count / CARD_WRITER_MAX_CARDS), {
    message: `Over ${CARD_WRITER_MAX_CARDS} cards, give subtopics: at least one per ${CARD_WRITER_MAX_CARDS} cards, ideally one per 25.`,
    path: ["subtopics"],
  });

const auditInput = z
  .object({
    ids: idList.optional(),
    numbers: numberList.optional(),
    all: z.boolean().optional(),
    focus: z.string().max(500).optional(),
    check: z.enum(["quality", "facts", "consistency"]).optional(),
    propose_fixes: z.boolean().optional(),
  })
  .refine((value) => value.all || (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name cards, or pass all.");

const strugglingInput = z.object({ limit: z.number().int().min(1).max(30).optional() });
const outlineInput = z.object({ source_id: z.string().min(1) });
const renameInput = z.object({ name: z.string().trim().min(1).max(120) });
const styleGuideInput = z.object({ style_guide: z.string().max(MAX_STYLE_GUIDE_CHARS) });
const suggestInput = z.object({ replies: z.array(z.string().trim().min(1).max(120)).min(1).max(6) });

/**
 * How many cards each batch of a large write takes: the count spread evenly
 * over the subtopics (or one batch), none over the writer's limit.
 */
export function writeBatches(count: number, subtopics: string[] = []): Array<{ count: number; subtopic: string | null }> {
  if (count <= CARD_WRITER_MAX_CARDS && subtopics.length <= 1) return [{ count, subtopic: subtopics[0] ?? null }];
  const topics = subtopics.slice(0, Math.min(subtopics.length, count));
  const base = Math.floor(count / topics.length);
  const extra = count % topics.length;
  return topics.map((subtopic, index) => ({ count: base + (index < extra ? 1 : 0), subtopic }));
}

/** A question reduced to its words, for spotting the same card written twice. */
export function questionKey(card: { type: string; front?: string | null; cloze_text?: string | null }): string {
  return wordsOnly(card.type === "cloze" ? card.cloze_text : card.front);
}

/** Tappable replies, trimmed and de-duplicated. */
export function cleanSuggestions(replies: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const reply of replies) {
    const text = clip(reply.replace(/\s+/g, " ").trim(), SUGGESTION_CHARS);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === MAX_SUGGESTIONS) break;
  }
  return out;
}

const rewriteInput = z
  .object({ ids: idList.optional(), numbers: numberList.optional(), instructions: z.string().trim().min(1).max(2000) })
  .refine((value) => (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name at least one card.");

const tagList = z.array(z.string().trim().min(1).max(100)).max(20);
const tagInput = z
  .object({ ids: idList.optional(), numbers: numberList.optional(), add: tagList.optional(), remove: tagList.optional() })
  .refine((value) => (value.ids?.length ?? 0) + (value.numbers?.length ?? 0) > 0, "Name at least one card.")
  .refine((value) => (value.add?.length ?? 0) + (value.remove?.length ?? 0) > 0, "Give tags to add or remove.");

/** A card's tags after adding and removing some; names compare without case. */
export function retag(tags: string[], add: string[] = [], remove: string[] = []): string[] {
  const gone = new Set(remove.map((tag) => tag.toLowerCase()));
  const next = tags.filter((tag) => !gone.has(tag.toLowerCase()));
  for (const tag of add) {
    if (!next.some((existing) => existing.toLowerCase() === tag.toLowerCase())) next.push(tag);
  }
  return next;
}

const generateInput = z.object({
  instructions: z.string().trim().min(1).max(2000),
  source_ids: z.array(z.string()).max(20).optional(),
  one_by_one: z.boolean().optional(),
});

const readSourceInput = z.object({
  source_id: z.string().min(1),
  query: z.string().max(300).optional(),
  offset: z.number().int().min(0).optional(),
});

export function invalid(error: z.ZodError): DeckAgentToolResult {
  return {
    content: `Invalid input: ${error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ")}`,
    isError: true,
  };
}

export function numbersText(cards: Array<{ number: number }>): string {
  const sorted = cards.map((card) => card.number).sort((a, b) => a - b);
  return sorted.length > 12 ? `${sorted.slice(0, 12).join(", ")} and ${sorted.length - 12} more` : sorted.join(", ");
}

export function hasDeletion(text: string): boolean {
  return /\{\{c\d+::[\s\S]+?\}\}/.test(text);
}

// --- The workspace --------------------------------------------------------------

export type WorkspaceSummary = {
  edited: number;
  added: number;
  deleted: number;
  generated: boolean;
};

export class DeckWorkspace {
  readonly titles: Map<string, string>;
  readonly editedIds = new Set<string>();
  readonly addedIds = new Set<string>();
  readonly deletedIds = new Set<string>();
  /** Cards suspended, put back into study or moved to another deck this message. */
  readonly otherChangedIds = new Set<string>();
  /** Cards the card writer wrote or rewrote: charged per card, not in the message fee. */
  readonly writerIds = new Set<string>();
  private generateRequested = false;
  /** Sources read this message, so several tools don't fetch the same text. */
  private readonly sourceCache = new Map<string, Promise<LoadedSource | null>>();
  /** Whether the deck was renamed this message. */
  renamed = false;
  /** Credits charged by card-writer calls this message. */
  writerCredits = 0;
  readonly message: string;
  readonly writer?: AgentWriter;
  /** The reading jobs (scans, coverage, restructuring, tag trees, speech). */
  readonly analyst?: AgentAnalyst;
  /** The deck's owner, for helpers that check ownership themselves. */
  readonly userId?: string;
  /** The person's time zone, for dates they give. */
  readonly timezone: string;
  /** The person's own words this conversation, where a link they gave can be found. */
  readonly linkText: string;
  /** Web pages and videos saved as sources this message. */
  readonly addedSources: AgentAddedSource[] = [];

  constructor(
    readonly supabase: SupabaseClient,
    readonly deck: DeckSnapshot,
    readonly emit: (event: AgentEvent) => void,
    readonly view: AgentView = {},
    options: { message?: string; writer?: AgentWriter; analyst?: AgentAnalyst; userId?: string; timezone?: string; linkText?: string } = {},
  ) {
    this.titles = new Map(deck.sources.map((source) => [source.id, source.title]));
    this.message = options.message ?? "";
    this.writer = options.writer;
    this.analyst = options.analyst;
    this.userId = options.userId;
    this.timezone = options.timezone ?? "UTC";
    this.linkText = options.linkText ?? this.message;
  }

  summary(): WorkspaceSummary {
    return {
      edited: this.editedIds.size,
      added: this.addedIds.size,
      deleted: this.deletedIds.size,
      generated: this.generateRequested,
    };
  }

  /** Cards changed this message (for credits). */
  changedCount(): number {
    return this.editedIds.size + this.addedIds.size + this.deletedIds.size + this.otherChangedIds.size;
  }

  /** Cards changed this message outside the card writer (for the message fee). */
  feeChangedCount(): number {
    let count = this.deletedIds.size + this.otherChangedIds.size;
    for (const id of this.editedIds) if (!this.writerIds.has(id)) count++;
    for (const id of this.addedIds) if (!this.writerIds.has(id)) count++;
    return count;
  }

  async execute(name: string, input: unknown, state: DeckAgentTurnState = { webResults: [] }): Promise<DeckAgentToolResult> {
    switch (name) {
      case "find_cards":
        return this.find(input);
      case "get_cards":
        return this.get(input);
      case "edit_cards":
        return this.edit(input);
      case "rewrite_cards":
        return this.rewrite(input);
      case "write_cards":
        return this.writeNew(input, state);
      case "audit_cards":
        return this.audit(input);
      case "find_struggling_cards":
        return this.struggling(input);
      case "outline_source":
        return this.outline(input);
      case "rename_deck":
        return this.rename(input);
      case "set_style_guide":
        return this.setStyleGuide(input);
      case "suggest_replies":
        return this.suggest(input);
      case "add_cards":
        return this.add(input);
      case "tag_cards":
        return this.tag(input);
      case "delete_cards":
        return this.remove(input);
      case "generate_cards":
        return this.generate(input);
      case "read_source":
        return this.readSource(input);
      default:
        return runExtraTool(this, name, input, state);
    }
  }

  /** A short label for the step a tool call is taking, shown in the chat. */
  stepLabel(name: string, input: unknown): string {
    const value = (input ?? {}) as Record<string, unknown>;
    const count = (key: string) => (Array.isArray(value[key]) ? (value[key] as unknown[]).length : 0);
    const cards = (n: number) => `${n} ${n === 1 ? "card" : "cards"}`;
    switch (name) {
      case "find_cards": {
        const query = typeof value.query === "string" && value.query.trim() ? value.query.trim() : null;
        if (query) return `Looking for cards about “${clip(query, 48)}”`;
        const numbers = count("numbers");
        return numbers ? `Finding ${cards(numbers)}` : "Looking through the cards";
      }
      case "get_cards":
        return `Reading ${cards(count("ids") + count("numbers"))}`;
      case "edit_cards":
        return `Editing ${cards(count("edits"))}`;
      case "rewrite_cards":
        return `Rewriting ${cards(count("ids") + count("numbers"))}`;
      case "write_cards": {
        const n = typeof value.count === "number" ? value.count : 0;
        const from = value.from_selection
          ? " from your selection"
          : Array.isArray(value.web_sources) && value.web_sources.length
            ? " from what I found"
            : typeof value.source_id === "string" && this.titles.has(value.source_id)
              ? ` from ${clip(this.titles.get(value.source_id)!, 40)}`
              : "";
        return n ? `Writing ${cards(n)}${from}` : "Writing cards";
      }
      case "audit_cards": {
        const n = value.all ? Math.min(AUDIT_MAX_CARDS, this.deck.cards.length) : count("ids") + count("numbers");
        return `Checking ${cards(n)}`;
      }
      case "find_struggling_cards":
        return "Looking at your review history";
      case "outline_source": {
        const title = typeof value.source_id === "string" ? this.titles.get(value.source_id) : undefined;
        return title ? `Outlining ${clip(title, 48)}` : "Outlining a source";
      }
      case "rename_deck":
        return "Naming the deck";
      case "set_style_guide":
        return "Saving your style guide";
      case "suggest_replies":
        return "";
      case "add_cards":
        return `Adding ${cards(count("cards"))}`;
      case "tag_cards":
        return `Tagging ${cards(count("ids") + count("numbers"))}`;
      case "delete_cards":
        return `Deleting ${cards(count("ids") + count("numbers"))}`;
      case "generate_cards":
        return "Starting a generation run";
      case "read_source": {
        const title = typeof value.source_id === "string" ? this.titles.get(value.source_id) : undefined;
        return title ? `Reading ${clip(title, 48)}` : "Reading a source";
      }
      default:
        return extraStepLabel(this, name, value) ?? "Working";
    }
  }

  private find(input: unknown): DeckAgentToolResult {
    const parsed = findInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const { offset = 0, limit = 25, ...filter } = parsed.data;
    const matches = filterCards(this.deck.cards, filter);
    if (matches.length === 0) return { content: "No cards match." };
    const page = matches.slice(offset, offset + limit);
    const header = `${matches.length} ${matches.length === 1 ? "card matches" : "cards match"}${
      matches.length > page.length ? ` (showing ${offset + 1}–${offset + page.length})` : ""
    }:`;
    return { content: [header, ...page.map((card) => cardPreview(card, this.titles))].join("\n") };
  }

  private get(input: unknown): DeckAgentToolResult {
    const parsed = refInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const { found, missing } = resolveCards(this.deck.cards, parsed.data);
    const shown = found.slice(0, 60);
    return {
      content: JSON.stringify({
        cards: shown.map((card) => cardDetail(card, this.titles)),
        ...(found.length > shown.length ? { note: `Showing 60 of ${found.length}; ask for the rest separately.` } : {}),
        ...(missing.length ? { not_found: missing } : {}),
      }),
    };
  }

  private async edit(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = editInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const unchanged: number[] = [];
    const problems: string[] = [];
    const pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }> = [];

    for (const edit of parsed.data.edits) {
      const card = cardById(this.deck.cards, edit.id);
      if (!card) {
        problems.push(`${edit.id}: no such card`);
        continue;
      }
      const written = [edit.front, edit.back, edit.cloze_text, edit.extra].filter(
        (value, index) => value !== undefined && value !== [card.front, card.back, card.cloze_text, card.extra][index],
      );
      if (written.some((value) => !isDictated(value, this.message))) {
        problems.push(`card ${card.number}: edit_cards only saves text the person wrote out word for word; use rewrite_cards`);
        continue;
      }
      const original: EditableCard = {
        id: card.id,
        type: card.type,
        front: card.front,
        back: card.back,
        cloze_text: card.cloze_text,
        extra: card.extra,
        tags: card.tags,
      };
      const update = sanitizeEditedCard(original, {
        id: card.id,
        front: edit.front ?? null,
        back: edit.back ?? null,
        cloze_text: edit.cloze_text ?? null,
        extra: edit.extra ?? null,
        tags: edit.tags ?? null,
      });
      if (update === null) {
        // Null also means "nothing to change", which is not a rejection.
        if (leavesCardUnchanged(card, edit)) {
          unchanged.push(card.number);
          continue;
        }
        problems.push(
          `card ${card.number}: edit rejected (a ${card.type} card ${
            card.type === "cloze" ? "needs at least one {{c1::…}} deletion" : "can't lose its front or back"
          }, and keeps its type)`,
        );
        continue;
      }
      pending.push({ card, update: { ...update } });
    }

    const saved = await this.save(pending, problems);
    const lines = [];
    if (saved.length) lines.push(`Saved ${saved.length} ${saved.length === 1 ? "card" : "cards"}: ${numbersText(saved)}.`);
    if (unchanged.length) lines.push(`No change needed on: ${unchanged.join(", ")}.`);
    if (problems.length) lines.push(`Not saved: ${problems.join("; ")}.`);
    return { content: lines.join("\n") || "Nothing to save.", isError: saved.length === 0 && problems.length > 0 };
  }

  private async tag(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = tagInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const { found, missing } = resolveCards(this.deck.cards, parsed.data);
    const unchanged: number[] = [];
    const problems = missing.length ? [`not found: ${missing.join(", ")}`] : [];
    const pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }> = [];
    for (const card of found) {
      const tags = retag(card.tags, parsed.data.add, parsed.data.remove);
      if (tags.length === card.tags.length && tags.every((tag, index) => tag === card.tags[index])) {
        unchanged.push(card.number);
      } else {
        pending.push({ card, update: { tags } });
      }
    }
    const saved = await this.save(pending, problems);
    const lines = [];
    if (saved.length) lines.push(`Retagged ${saved.length} ${saved.length === 1 ? "card" : "cards"}: ${numbersText(saved)}.`);
    if (unchanged.length) lines.push(`Already tagged that way: ${numbersText(unchanged.map((number) => ({ number })))}.`);
    if (problems.length) lines.push(`Not saved: ${problems.join("; ")}.`);
    return { content: lines.join("\n") || "Nothing to change.", isError: saved.length === 0 && problems.length > 0 };
  }

  /**
   * Save card updates a few at a time, apply them to the snapshot, and tell
   * the page (with the before state, for Undo). Failures go into `problems`.
   */
  async save(
    pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }>,
    problems: string[],
  ): Promise<WorkspaceCard[]> {
    if (pending.length === 0) return [];
    const now = new Date().toISOString();
    const results = await inPool(pending, SAVE_CONCURRENCY, async ({ card, update }) => {
      const { data, error } = await this.supabase
        .from("cards")
        .update({ ...update, user_edited: true, updated_at: now })
        .eq("id", card.id)
        .select("id, front, back, cloze_text, extra, tags, updated_at")
        .single();
      return { card, data, error };
    });

    const edited: AgentEditedCard[] = [];
    const before: Array<AgentCardFields & { id: string }> = [];
    const savedCards: WorkspaceCard[] = [];
    for (const { card, data, error } of results) {
      if (error || !data) {
        problems.push(`card ${card.number}: could not save (${error?.message ?? "unknown error"})`);
        continue;
      }
      before.push({ id: card.id, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra, tags: [...card.tags] });
      const row = data as { front: string | null; back: string | null; cloze_text: string | null; extra: string | null; tags: string[] | null; updated_at: string | null };
      card.front = row.front;
      card.back = row.back;
      card.cloze_text = row.cloze_text;
      card.extra = row.extra;
      card.tags = Array.isArray(row.tags) ? row.tags : [];
      edited.push({
        id: card.id,
        front: card.front,
        back: card.back,
        cloze_text: card.cloze_text,
        extra: card.extra,
        tags: card.tags,
        updated_at: row.updated_at ?? now,
      });
      savedCards.push(card);
      this.editedIds.add(card.id);
    }
    if (edited.length) this.emit({ type: "edited", cards: edited, before });
    return savedCards;
  }

  private async add(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = addInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const problems: string[] = [];
    const valid = parsed.data.cards.filter((card, index) => {
      if (card.type === "basic" && !(card.front?.trim() && card.back?.trim())) {
        problems.push(`card ${index + 1}: a basic card needs a front and a back`);
        return false;
      }
      if (card.type === "cloze" && !hasDeletion(card.cloze_text ?? "")) {
        problems.push(`card ${index + 1}: a cloze card needs at least one {{c1::…}} deletion`);
        return false;
      }
      if (card.source_id && !this.titles.has(card.source_id)) {
        problems.push(`card ${index + 1}: unknown source ${card.source_id}`);
        return false;
      }
      if (![card.front, card.back, card.cloze_text, card.extra].every((value) => isDictated(value, this.message))) {
        problems.push(`card ${index + 1}: add_cards only saves cards the person wrote out word for word; use write_cards`);
        return false;
      }
      return true;
    });
    if (valid.length === 0) return { content: `Nothing added: ${problems.join("; ")}.`, isError: true };
    const inserted = await this.insert(valid);
    if ("error" in inserted) return { content: `Could not add cards: ${inserted.error}`, isError: true };
    const lines = [`Added ${inserted.length} ${inserted.length === 1 ? "card" : "cards"}, now cards ${numbersText(inserted)}. Older cards moved down by ${inserted.length}.`];
    if (problems.length) lines.push(`Skipped: ${problems.join("; ")}.`);
    return { content: lines.join("\n") };
  }

  /** Insert new cards at the top of the list, in the order given, and tell the page. */
  async insert(
    valid: Array<{
      type: "basic" | "cloze";
      front?: string | null;
      back?: string | null;
      cloze_text?: string | null;
      extra?: string | null;
      tags?: string[];
      source_id?: string | null;
      source_ref?: string | null;
      source_quote?: string | null;
      source_chunk_id?: string | null;
      one_by_one?: boolean;
    }>,
    options: { aiWritten?: boolean } = {},
  ): Promise<WorkspaceCard[] | { error: string }> {

    // Lower sort_order shows first; the new cards go on top, in the order given.
    const { data: edgeRow } = await this.supabase
      .from("cards")
      .select("sort_order, generation_jobs!inner(sources!inner(project_id))")
      .eq("generation_jobs.sources.project_id", this.deck.deckId)
      .order("sort_order", { ascending: true })
      .limit(1)
      .maybeSingle();
    const top = (edgeRow as { sort_order?: number } | null)?.sort_order ?? 0;

    const jobs = new Map<string, string>();
    const rows = [];
    for (const [index, card] of valid.entries()) {
      const sourceKey = card.source_id ?? "";
      let jobId = jobs.get(sourceKey);
      if (!jobId) {
        const job = await findOrCreateDeckJob(this.supabase, this.deck.deckId, card.source_id ?? null, {
          handWritten: true,
        });
        if ("error" in job) return { error: job.error };
        jobId = job.jobId;
        jobs.set(sourceKey, jobId);
      }
      rows.push({
        job_id: jobId,
        type: card.type,
        front: card.type === "basic" ? card.front!.trim() : null,
        back: card.type === "basic" ? card.back!.trim() : null,
        cloze_text: card.type === "cloze" ? card.cloze_text!.trim() : null,
        extra: card.type === "cloze" ? card.extra?.trim() || null : null,
        ...(card.type === "cloze" && card.one_by_one === true ? { one_by_one: true } : {}),
        tags: card.tags ?? [],
        source_ref: card.source_ref ?? null,
        source_quote: card.source_quote ?? null,
        ...(card.source_chunk_id ? { source_chunk_id: card.source_chunk_id } : {}),
        sort_order: top - valid.length + index,
        // Cards the writer model wrote start untouched, like a generation run's,
        // so what the person later changes or removes teaches adaptive generation.
        user_edited: !options.aiWritten,
      });
    }
    const { data, error } = await this.supabase.from("cards").insert(rows).select("*");
    if (error || !data) return { error: error?.message ?? "unknown error" };

    const jobSource = new Map<string, string | null>();
    for (const [sourceKey, jobId] of jobs) jobSource.set(jobId, sourceKey || null);
    const added = (data as Array<Record<string, unknown>>).map<AgentAddedCard>((row) => ({
      id: String(row.id),
      type: row.type as "basic" | "cloze",
      front: (row.front as string | null) ?? null,
      back: (row.back as string | null) ?? null,
      cloze_text: (row.cloze_text as string | null) ?? null,
      extra: (row.extra as string | null) ?? null,
      tags: Array.isArray(row.tags) ? (row.tags as string[]) : [],
      source_ref: (row.source_ref as string | null) ?? null,
      source_quote: (row.source_quote as string | null) ?? null,
      sort_order: Number(row.sort_order ?? 0),
      created_at: String(row.created_at ?? new Date().toISOString()),
      updated_at: String(row.updated_at ?? row.created_at ?? new Date().toISOString()),
      job_id: String(row.job_id),
      source_id: jobSource.get(String(row.job_id)) ?? null,
      one_by_one: row.one_by_one === true,
    }));
    const ordered = [...added].sort((a, b) => a.sort_order - b.sort_order);

    // New cards take the top numbers; everything else moves down.
    const fresh = ordered.map<WorkspaceCard>((card) => ({ ...card, number: 0 }));
    this.deck.cards.unshift(...fresh);
    renumber(this.deck.cards);
    for (const card of fresh) this.addedIds.add(card.id);
    this.emit({ type: "added", cards: ordered });
    return fresh;
  }

  /** The deck's most used tags, for the writer to reuse. */
  deckTags(): string[] {
    const counts = new Map<string, number>();
    for (const card of this.deck.cards) for (const tag of card.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([tag]) => tag);
  }

  /** Hold credits for a writer call, or explain why it can't run. */
  async hold(credits: number, kind: WriterKind): Promise<WriterCharge | DeckAgentToolResult> {
    if (!this.writer) return { content: "The card writer isn't available right now.", isError: true };
    try {
      return await this.writer.reserve(credits, kind);
    } catch (error) {
      // The reason is the person-facing message (e.g. the usage limit and when
      // it resets); never pass credit amounts on, since the agent repeats them.
      const reason = (error instanceof Error ? error.message : "The card writer couldn't start").trim().replace(/([^.!?])$/, "$1.");
      return {
        content: `Not done at ${qualityLevelLabel(this.writer.level)} quality: ${reason} Tell the person; don't retry.`,
        isError: true,
      };
    }
  }

  private async writeNew(input: unknown, state: DeckAgentTurnState): Promise<DeckAgentToolResult> {
    const parsed = writeInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { instructions, count, source_id, query, from_selection } = parsed.data;
    const subtopics = parsed.data.subtopics ?? [];
    const picked = parsed.data.from_picked ? (this.view.picked ?? null) : null;
    if (parsed.data.from_picked && !picked?.items.length) {
      return { content: "No picked items came with this message. Write from the topic or a source instead.", isError: true };
    }
    const recipe = parsed.data.card_style ?? (picked ? PICKED_RECIPE[picked.kind] : undefined);
    // Cards the person liked, as examples of the style to match.
    const examples = (parsed.data.like_cards ?? [])
      .map((number) => this.deck.cards.find((card) => card.number === number))
      .filter((card): card is WorkspaceCard => Boolean(card) && card!.type !== "image-occlusion")
      .map((card) => ({ type: card.type as "basic" | "cloze", front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra }));
    if (parsed.data.like_cards?.length && examples.length === 0) {
      return { content: "None of those like_cards numbers is a text card in this deck.", isError: true };
    }

    // Where the text comes from: the selection, a source, or neither.
    const selection = from_selection ? this.view.selection : null;
    if (from_selection && !selection?.text?.trim()) {
      return { content: "There's no selected passage attached to this message.", isError: true };
    }
    // A glossary, table or worked example is written from the source it was found in; a syllabus or past paper is not content to write from.
    const pickedSource =
      picked?.sourceId && this.titles.has(picked.sourceId) && picked.kind !== "objectives" && picked.kind !== "exam_topics"
        ? picked.sourceId
        : null;
    const sourceId = selection
      ? (selection.sourceId && this.titles.has(selection.sourceId) ? selection.sourceId : null)
      : (source_id ?? pickedSource);
    const sourceTitle = sourceId ? this.titles.get(sourceId) : undefined;
    if (!selection && source_id && !sourceTitle) return { content: `No source ${source_id} in this deck.`, isError: true };

    // Only pages the agent's own searches returned this message.
    let webSources: WebSource[] = [];
    if (parsed.data.web_sources?.length) {
      const found = new Map(state.webResults.map((result) => [safeWebUrl(result.url), result]));
      webSources = parsed.data.web_sources.flatMap((source) => {
        const url = safeWebUrl(source.url);
        const known = url ? found.get(url) : undefined;
        return known ? [{ url: known.url, title: source.title.trim() || known.title }] : [];
      });
      if (webSources.length === 0) {
        return {
          content: "None of those web_sources came from your searches this message. Search first, then pass the pages you used.",
          isError: true,
        };
      }
    }

    type Batch = { count: number; subtopic: string | null; items?: Array<{ label: string; detail?: string }> };
    let batches: Batch[] = writeBatches(count, subtopics);
    if (picked) {
      // Picked items go to the writer a few at a time, each batch with its share of the cards.
      const total = Math.max(count, picked.items.length);
      batches = [];
      for (let i = 0; i < picked.items.length; i += PICKED_ITEMS_PER_BATCH) {
        const items = picked.items.slice(i, i + PICKED_ITEMS_PER_BATCH);
        const share = Math.round((total * items.length) / picked.items.length);
        batches.push({ count: Math.min(CARD_WRITER_MAX_CARDS, Math.max(items.length, share)), subtopic: null, items });
      }
    }
    if (batches.some((batch) => batch.count > CARD_WRITER_MAX_CARDS)) {
      return { content: `Give more subtopics: each batch takes at most ${CARD_WRITER_MAX_CARDS} cards.`, isError: true };
    }

    // Each batch's text: the selection, its own part of the source, or none.
    const texts: Array<{ title: string; text: string } | undefined> = [];
    for (const batch of batches) {
      if (selection) {
        texts.push({ title: sourceTitle ?? selection.sourceTitle ?? "the selected passage", text: selection.text.trim().slice(0, WRITER_SOURCE_CHARS) });
      } else if (sourceId && sourceTitle) {
        const text = await this.sourceText(
          sourceId,
          batch.items ? batch.items.map((item) => item.label).join(" ") : (batch.subtopic ?? query),
        );
        texts.push(text ? { title: sourceTitle, text } : undefined);
      } else {
        texts.push(undefined);
      }
    }
    if (sourceId && !selection && texts.every((text) => !text)) {
      return { content: `${sourceTitle} has no matching text to write from${query ? ` for “${query}”` : ""}.`, isError: true };
    }

    const level = this.writer?.level ?? "medium";
    const asked = batches.reduce((sum, batch) => sum + batch.count, 0);
    const charge = await this.hold(writeCredits(picked ? asked : count, level), "write");
    if (!("settle" in charge)) return charge;

    try {
      const deckTags = this.deckTags();
      const pickedNote = picked?.note?.trim()
        ? `\n\n${picked.kind === "exam_topics" ? "How the learner's exam asks questions" : "About these items"}: ${picked.note.trim()}`
        : "";
      // Batches run side by side, so a new deck needs one tag style agreed up front.
      const tagStyle =
        batches.length > 1 && deckTags.length === 0
          ? "\n\nTags: lowercase words joined by hyphens (e.g. \"krebs-cycle\"), one broad tag for the topic plus one for this batch's subtopic, so every batch tags the same way."
          : "";
      const results = await inPool(batches, WRITER_CONCURRENCY, async (batch) => {
        const index = batches.indexOf(batch);
        const focus = batch.subtopic;
        const others = batches.filter((other) => other !== batch && other.subtopic).map((other) => other.subtopic);
        const nearby = filterCards(this.deck.cards, { query: focus ?? (query?.trim() || instructions) }).slice(0, 25);
        return this.writer!.write({
          deckName: this.deck.deckName,
          instructions: (focus
            ? `${instructions}\n\nThis batch covers only: ${focus}.${others.length ? ` Other batches cover ${others.join("; ")}, so don't write cards on those.` : ""}`
            : instructions) + pickedNote + tagStyle,
          count: batch.count,
          source: texts[index],
          existingQuestions: nearby.map((card) => clip(cardQuestion(card), 160)),
          deckTags,
          styleGuide: this.deck.styleGuide,
          ...(webSources.length ? { webSources } : {}),
          ...(recipe ? { recipe } : {}),
          ...(examples.length ? { examples } : {}),
          ...(batch.items ? { items: batch.items } : {}),
        });
      });

      // Keep each batch's usable cards, dropping any the deck or an earlier batch already has.
      const seen = new Set(this.deck.cards.map((card) => questionKey(card)).filter(Boolean));
      const errors: string[] = [];
      const valid: WrittenCard[] = [];
      for (const result of results) {
        if (result.error) errors.push(result.error);
        for (const card of result.cards) {
          const ok = card.type === "cloze" ? hasDeletion(card.cloze_text ?? "") : Boolean(card.front && card.back);
          const key = questionKey(card);
          if (!ok || (key && seen.has(key))) continue;
          if (key) seen.add(key);
          valid.push(card);
        }
      }
      if (valid.length === 0) {
        await charge.release();
        if (errors.length === 0 && (sourceId || selection)) {
          return {
            content: `${selection ? "The selected passage" : sourceTitle} doesn't support cards on this (the writer found nothing to write from). Don't retry with it: write without it, and tell the person these cards aren't from their material.`,
            isError: true,
          };
        }
        return { content: `The card writer couldn't write these: ${errors[0] ?? "it returned no usable cards"}.`, isError: true };
      }
      const quote = selection ? clip(selection.text.replace(/\s+/g, " ").trim(), 240) : null;
      // A card written from a source keeps the sentence it rests on, and where that is.
      const places = sourceId && !selection ? await this.locateQuotes(sourceId, valid.map((card) => card.quote ?? null)) : [];
      const inserted = await this.insert(
        valid.map((card, index) => ({
          ...card,
          source_id: sourceId,
          source_ref: card.source_url ? `${WEB_SOURCE_REF_PREFIX}${card.source_url}` : (places[index]?.source_ref ?? null),
          source_quote: quote ?? card.quote ?? null,
          source_chunk_id: places[index]?.source_chunk_id ?? null,
        })),
        { aiWritten: true },
      );
      if ("error" in inserted) {
        await charge.release();
        return { content: `Could not save the cards: ${inserted.error}`, isError: true };
      }
      const credits = writeCredits(inserted.length, level);
      await charge.settle(credits);
      this.writerCredits += credits;
      for (const card of inserted) this.writerIds.add(card.id);
      const linked = inserted.filter((card) => card.source_ref?.startsWith(WEB_SOURCE_REF_PREFIX)).length;
      // A long list of full cards would crowd the agent's context; show a sample.
      const shown = inserted.length > 30 ? inserted.slice(0, 8) : inserted;
      return {
        content: [
          `Wrote ${inserted.length} ${inserted.length === 1 ? "card" : "cards"} at ${qualityLevelLabel(level)} quality, now cards ${numbersText(inserted)}. Older cards moved down by ${inserted.length}.`,
          !picked && inserted.length < count ? `That's ${count - inserted.length} fewer than asked${errors.length ? ` (${errors.length} of ${batches.length} batches failed: ${errors[0]})` : " (repeats and unusable cards were dropped)"}.` : null,
          webSources.length ? `${linked} of them link to the web page their facts came from.` : null,
          shown.length < inserted.length ? `A sample of them:` : null,
          ...shown.map((card) => cardFullText(card)),
        ]
          .filter(Boolean)
          .join("\n"),
      };
    } catch (error) {
      await charge.release();
      throw error;
    }
  }

  private async audit(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = auditInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const { found, missing } = parsed.data.all
      ? { found: this.deck.cards.slice(0, AUDIT_MAX_CARDS), missing: [] as string[] }
      : resolveCards(this.deck.cards, parsed.data);
    if (found.length > AUDIT_MAX_CARDS) {
      return { content: `That's ${found.length} cards; check at most ${AUDIT_MAX_CARDS} per call.`, isError: true };
    }
    // Image-occlusion cards are pictures; there's no text to check.
    const targets = found.filter((card) => card.type !== "image-occlusion");
    if (targets.length === 0) return { content: missing.length ? `No such cards: ${missing.join(", ")}.` : "No text cards to check.", isError: true };
    const level = this.writer?.level ?? "medium";
    const proposeFixes = parsed.data.propose_fixes !== false;
    const check = parsed.data.check ?? "quality";
    const focus =
      [
        check === "facts"
          ? "Check the facts only: report unsupported and inaccurate cards, comparing each card with its source passage where it has one."
          : check === "consistency"
            ? "Check consistency only: report inconsistent and formatting problems (terms, units, UK or US spelling, capitalisation, cloze style)."
            : "",
        parsed.data.focus ?? "",
      ]
        .filter(Boolean)
        .join(" ") || undefined;
    const conventions = check === "consistency" ? `Most used tags: ${this.deckTags().slice(0, 15).join(", ") || "none"}.` : undefined;
    // Fixes are written with the check, so they're held at the rewrite rate too and settled for the ones made.
    const charge = await this.hold(
      auditCredits(targets.length, level) + (proposeFixes ? rewriteCredits(targets.length, level) : 0),
      "audit",
    );
    if (!("settle" in charge)) return charge;

    try {
      const batches: WorkspaceCard[][] = [];
      for (let i = 0; i < targets.length; i += CARD_AUDIT_MAX_CARDS) batches.push(targets.slice(i, i + CARD_AUDIT_MAX_CARDS));
      const results = await inPool(batches, WRITER_CONCURRENCY, (batch) =>
        this.writer!.audit({
          focus,
          conventions,
          proposeFixes,
          styleGuide: this.deck.styleGuide,
          cards: batch.map((card) => ({
            ref: shortId(card.id),
            type: card.type,
            front: card.front,
            back: card.back,
            cloze_text: card.cloze_text,
            extra: card.extra,
            source_passage: card.source_quote,
          })),
        }),
      );
      const byRef = new Map(targets.map((card) => [shortId(card.id), card]));
      const verdicts = results.flatMap((result) => result.cards);
      const errors = results.flatMap((result) => (result.error ? [result.error] : []));
      if (verdicts.length === 0) {
        await charge.release();
        return { content: `The checker couldn't check these: ${errors[0] ?? "it returned nothing"}.`, isError: true };
      }
      const review = proposeFixes ? auditProposals(verdicts, byRef, check === "facts" ? "Fact check" : check === "consistency" ? "Consistency fixes" : "Suggested fixes") : null;
      const credits = auditCredits(verdicts.length, level) + (review ? rewriteCredits(review.proposals.length, level) : 0);
      await charge.settle(credits);
      this.writerCredits += credits;
      if (review?.proposals.length) this.emit({ type: "review", review });
      const flagged = verdicts
        .filter((verdict) => verdict.issues.length > 0)
        .map((verdict) => ({ verdict, card: byRef.get(verdict.ref)! }))
        .sort((a, b) => a.card.number - b.card.number);
      const kinds = new Map<string, number>();
      for (const { verdict } of flagged) for (const issue of verdict.issues) kinds.set(issue.kind, (kinds.get(issue.kind) ?? 0) + 1);
      const lines = [
        `Checked ${verdicts.length} ${verdicts.length === 1 ? "card" : "cards"}: ${verdicts.length - flagged.length} passed, ${flagged.length} ${flagged.length === 1 ? "has" : "have"} problems.`,
      ];
      if (kinds.size) lines.push(`Problems by kind: ${[...kinds.entries()].sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${kind} ${n}`).join(", ")}.`);
      for (const { verdict, card } of flagged.slice(0, 60)) {
        lines.push(
          `#${card.number} [${shortId(card.id)}] ${verdict.issues.map((issue) => `${issue.kind}: ${issue.note}`).join(" | ")}${verdict.fix ? `\n  Fix: ${verdict.fix}` : ""}`,
        );
      }
      if (flagged.length > 60) lines.push(`…and ${flagged.length - 60} more.`);
      if (errors.length) lines.push(`${errors.length} of ${batches.length} batches couldn't be checked: ${errors[0]}.`);
      if (missing.length) lines.push(`Not found: ${missing.join(", ")}.`);
      if (review?.proposals.length) {
        lines.push(
          `The person now sees ${review.proposals.length} suggested ${review.proposals.length === 1 ? "fix" : "fixes"} under your reply, each with Accept and Skip, and an Accept all button. Don't apply them yourself and don't list them again: say what you found in a sentence or two and that they can accept the fixes below.`,
        );
      }
      return { content: lines.join("\n") };
    } catch (error) {
      await charge.release();
      throw error;
    }
  }

  private async struggling(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = strugglingInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const limit = parsed.data.limit ?? 10;
    const byId = new Map(this.deck.cards.map((card) => [card.id, card]));
    const ids = [...byId.keys()];
    type ReviewRow = { card_id: string; reps: number; lapses: number; difficulty: number; state: number; last_review: string | null };
    const rows: ReviewRow[] = [];
    for (let i = 0; i < ids.length; i += 300) {
      const { data, error } = await this.supabase
        .from("card_reviews")
        .select("card_id, reps, lapses, difficulty, state, last_review")
        .in("card_id", ids.slice(i, i + 300))
        .gt("reps", 0);
      if (error) return { content: `Could not read the review history: ${error.message}`, isError: true };
      rows.push(...((data ?? []) as ReviewRow[]));
    }
    if (rows.length === 0) return { content: "The person hasn't reviewed any of this deck's cards yet, so there's no history to go on." };
    const hard = rows
      .filter((row) => row.lapses > 0 || (row.difficulty >= 7 && row.reps >= 3))
      .sort((a, b) => b.lapses - a.lapses || b.difficulty - a.difficulty)
      .slice(0, limit);
    if (hard.length === 0) {
      return { content: `None of the ${rows.length} reviewed cards are giving trouble: none has been forgotten after learning, and none is rated hard.` };
    }
    const lines = [`${hard.length} cards they struggle with most (of ${rows.length} reviewed), hardest first:`];
    for (const row of hard) {
      const card = byId.get(row.card_id);
      if (!card) continue;
      lines.push(
        `${cardFullText(card)}\n  Forgotten ${row.lapses} ${row.lapses === 1 ? "time" : "times"} in ${row.reps} reviews · difficulty ${row.difficulty.toFixed(1)}/10${row.state === 3 ? " · relearning now" : ""}`,
      );
    }
    return { content: lines.join("\n") };
  }

  private async outline(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = outlineInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const title = this.titles.get(parsed.data.source_id);
    if (!title) return { content: `No source ${parsed.data.source_id} in this deck.`, isError: true };
    const { data, error } = await this.supabase
      .from("sources")
      .select("type, raw_text")
      .eq("id", parsed.data.source_id)
      .eq("project_id", this.deck.deckId)
      .maybeSingle();
    if (error) return { content: `Could not read the source: ${error.message}`, isError: true };
    const row = data as { type?: string; raw_text?: string | null } | null;
    const text = (row?.raw_text ?? "").trim();
    if (!text) return { content: `${title} has no text yet (it may still be processing).` };
    const sections = outlineSections(buildGenerationChunks((row?.type ?? "text") as SourceType, text), this.deck.detailLevel);
    const total = sections.reduce((sum, section) => sum + section.cards, 0);
    if (sections.length <= 1) {
      return { content: `${title} is short (about ${sections[0]?.words ?? 0} words, roughly ${total} cards), so it doesn't need an outline: write from it or generate from it whole.` };
    }
    this.emit({ type: "outline", outline: { sourceId: parsed.data.source_id, sourceTitle: title, sections } });
    return {
      content: [
        `Showed the person ${sections.length} sections of ${title} as a checklist (about ${total} cards in all at the deck's detail level). They can tick sections and generate from them there:`,
        ...sections.map((section, index) => `${index + 1}. ${section.title}${section.where ? ` (${section.where})` : ""}: ${section.words} words, about ${section.cards} cards`),
      ].join("\n"),
    };
  }

  private async rename(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = renameInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const name = deckNameSchema.safeParse(parsed.data.name.replace(/\s+/g, " "));
    if (!name.success) return invalid(name.error);
    const { error } = await this.supabase
      .from("projects")
      .update({ name: name.data, deck_name: name.data, updated_at: new Date().toISOString() })
      .eq("id", this.deck.deckId);
    if (error) return { content: `Could not rename the deck: ${error.message}`, isError: true };
    this.deck.deckName = name.data;
    this.renamed = true;
    this.emit({ type: "renamed", name: name.data });
    return { content: `Renamed the deck to “${name.data}”.` };
  }

  private async setStyleGuide(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = styleGuideInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const guide = parsed.data.style_guide.trim();
    const { data: row, error: readError } = await this.supabase
      .from("projects")
      .select("settings")
      .eq("id", this.deck.deckId)
      .single();
    if (readError || !row) return { content: `Could not save the style guide: ${readError?.message ?? "deck not found"}`, isError: true };
    const settings = { ...((row as { settings?: Record<string, unknown> | null }).settings ?? {}) };
    if (guide) settings.styleGuide = guide;
    else delete settings.styleGuide;
    const { error } = await this.supabase
      .from("projects")
      .update({ settings, updated_at: new Date().toISOString() })
      .eq("id", this.deck.deckId);
    if (error) return { content: `Could not save the style guide: ${error.message}`, isError: true };
    this.deck.styleGuide = guide;
    this.emit({ type: "style_guide", styleGuide: guide });
    return { content: guide ? "Saved. The writer and every generation run follow it from now on." : "Cleared the style guide." };
  }

  private suggest(input: unknown): DeckAgentToolResult {
    const parsed = suggestInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const replies = cleanSuggestions(parsed.data.replies);
    if (replies.length) this.emit({ type: "suggestions", replies });
    return { content: "Shown." };
  }

  private async rewrite(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = rewriteInput.safeParse(input ?? {});
    if (!parsed.success) return invalid(parsed.error);
    const { found, missing } = resolveCards(this.deck.cards, parsed.data);
    if (found.length === 0) return { content: `No such cards: ${missing.join(", ")}.`, isError: true };
    if (found.length > CARD_WRITER_MAX_CARDS) {
      return { content: `That's ${found.length} cards; rewrite at most ${CARD_WRITER_MAX_CARDS} per call.`, isError: true };
    }
    const level = this.writer?.level ?? "medium";
    const charge = await this.hold(rewriteCredits(found.length, level), "rewrite");
    if (!("settle" in charge)) return charge;

    try {
      const byRef = new Map(found.map((card) => [shortId(card.id), card]));
      const result = await this.writer!.rewrite({
        instructions: parsed.data.instructions,
        styleGuide: this.deck.styleGuide,
        cards: found.map((card) => ({
          ref: shortId(card.id),
          type: card.type,
          front: card.front,
          back: card.back,
          cloze_text: card.cloze_text,
          extra: card.extra,
          source_passage: card.source_quote,
        })),
      });
      if (result.error || result.cards.length === 0) {
        await charge.release();
        return { content: `The card writer couldn't rewrite these: ${result.error ?? "it returned no cards"}.`, isError: true };
      }
      const problems = missing.length ? [`not found: ${missing.join(", ")}`] : [];
      const unchanged: number[] = [];
      const pending: Array<{ card: WorkspaceCard; update: Record<string, unknown> }> = [];
      for (const revised of result.cards) {
        const card = byRef.get(revised.ref)!;
        const update = sanitizeEditedCard(
          { id: card.id, type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra, tags: card.tags },
          { id: card.id, front: revised.front, back: revised.back, cloze_text: revised.cloze_text, extra: revised.extra, tags: null },
        );
        // The writer returns every card, changed or not; null also means "left as it was".
        if (update !== null) pending.push({ card, update: { ...update } });
        else if (leavesCardUnchanged(card, revised)) unchanged.push(card.number);
        else problems.push(`card ${card.number}: the rewrite broke the card, so it wasn't saved`);
      }
      const saved = await this.save(pending, problems);
      const credits = rewriteCredits(saved.length, level);
      await (credits > 0 ? charge.settle(credits) : charge.release());
      this.writerCredits += credits;
      for (const card of saved) this.writerIds.add(card.id);
      const lines = [];
      if (saved.length) {
        lines.push(`Rewrote ${saved.length} ${saved.length === 1 ? "card" : "cards"} at ${qualityLevelLabel(level)} quality: ${numbersText(saved)}.`);
        lines.push(...saved.map((card) => cardFullText(card)));
      }
      if (unchanged.length) lines.push(`Left as they were: ${unchanged.join(", ")}.`);
      if (problems.length) lines.push(`Not saved: ${problems.join("; ")}.`);
      return { content: lines.join("\n"), isError: saved.length === 0 && problems.length > 0 };
    } catch (error) {
      await charge.release();
      throw error;
    }
  }

  private remove(input: unknown): DeckAgentToolResult {
    const parsed = deleteInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const { found, missing } = resolveCards(this.deck.cards, parsed.data);
    if (found.length === 0) return { content: `No such cards: ${missing.join(", ")}.`, isError: true };
    const label = numbersText(found);
    this.removeFromDeck(found.map((card) => card.id));
    return {
      content: `Deleted cards ${label} (the person can undo). Cards below them moved up.${
        missing.length ? ` Not found: ${missing.join(", ")}.` : ""
      }`,
    };
  }

  /**
   * Take cards out of the deck as the assistant sees it and tell the page to
   * delete them (it does so with its usual undo window). Cards below move up.
   */
  removeFromDeck(ids: string[]): void {
    const gone = new Set(ids);
    if (gone.size === 0) return;
    this.deck.cards.splice(0, this.deck.cards.length, ...this.deck.cards.filter((card) => !gone.has(card.id)));
    renumber(this.deck.cards);
    for (const id of gone) this.deletedIds.add(id);
    this.emit({ type: "deleted", ids: [...gone] });
  }

  /** Take cards out of the deck as the assistant sees it without deleting them (they moved to another deck). */
  dropFromDeck(ids: string[]): void {
    const gone = new Set(ids);
    if (gone.size === 0) return;
    this.deck.cards.splice(0, this.deck.cards.length, ...this.deck.cards.filter((card) => !gone.has(card.id)));
    renumber(this.deck.cards);
  }

  private generate(input: unknown): DeckAgentToolResult {
    const parsed = generateInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    if (this.generateRequested) return { content: "A generation run is already starting for this message.", isError: true };
    const requested = (parsed.data.source_ids ?? []).filter((id) => this.titles.has(id));
    const unknown = (parsed.data.source_ids ?? []).filter((id) => !this.titles.has(id));
    if (unknown.length && requested.length === 0) {
      return { content: `Unknown sources: ${unknown.join(", ")}.`, isError: true };
    }
    const reading = this.view.readingSourceId && this.titles.has(this.view.readingSourceId) ? [this.view.readingSourceId] : [];
    const sourceIds = requested.length ? requested : reading;
    this.generateRequested = true;
    this.emit({
      type: "generate",
      instructions: parsed.data.instructions,
      sourceIds,
      ...(parsed.data.one_by_one ? { oneByOne: true } : {}),
    });
    const from = this.deck.sources.length === 0
      ? "on that topic"
      : sourceIds.length
        ? `from ${sourceIds.map((id) => this.titles.get(id)).join(", ")}`
        : "from all of the deck's sources";
    return {
      content: `Started a generation run ${from}. The new cards will appear at the top of the list over the next minute or two; the person can watch its progress in the chat.`,
    };
  }

  /** One of the deck's sources, read once per message. */
  loadSource(sourceId: string): Promise<LoadedSource | null> {
    let loading = this.sourceCache.get(sourceId);
    if (!loading) {
      loading = (async () => {
        const { data } = await this.supabase
          .from("sources")
          .select("type, raw_text")
          .eq("id", sourceId)
          .eq("project_id", this.deck.deckId)
          .maybeSingle();
        const row = data as { type?: string; raw_text?: string | null } | null;
        return row ? { type: row.type ?? "text", text: (row.raw_text ?? "").trim() } : null;
      })();
      this.sourceCache.set(sourceId, loading);
    }
    return loading;
  }

  /**
   * Where each quote sits in a source: the section's ref (page, slide, block)
   * and its stored chunk, so the card can show its passage and open it.
   */
  async locateQuotes(
    sourceId: string,
    quotes: Array<string | null>,
  ): Promise<Array<{ source_ref: string; source_chunk_id: string | null } | null>> {
    if (!quotes.some(Boolean)) return quotes.map(() => null);
    const source = await this.loadSource(sourceId);
    if (!source?.text) return quotes.map(() => null);
    const chunks = buildSourceChunks(source.type as SourceType, source.text).map((chunk) => ({
      ref: chunk.sourceRef,
      flat: flatWords(chunk.text),
    }));
    const refs = quotes.map((quote) => {
      const needle = quote ? flatWords(quote) : "";
      return needle ? (chunks.find((chunk) => chunk.flat.includes(needle))?.ref ?? null) : null;
    });
    const wanted = [...new Set(refs.filter((ref): ref is string => Boolean(ref)))];
    const ids = new Map<string, string>();
    for (let i = 0; i < wanted.length; i += 100) {
      const { data } = await this.supabase
        .from("source_chunks")
        .select("id, source_ref")
        .eq("source_id", sourceId)
        .in("source_ref", wanted.slice(i, i + 100));
      for (const row of (data ?? []) as Array<{ id: string; source_ref: string }>) ids.set(row.source_ref, row.id);
    }
    return refs.map((ref) => (ref ? { source_ref: ref, source_chunk_id: ids.get(ref) ?? null } : null));
  }

  /** A source's text for the writer: passages about `query`, or its opening. */
  async sourceText(sourceId: string, query?: string): Promise<string> {
    const text = (await this.loadSource(sourceId))?.text ?? "";
    if (!text) return "";
    if (!query?.trim()) return text.slice(0, WRITER_SOURCE_CHARS);
    let budget = WRITER_SOURCE_CHARS;
    const passages = findPassages(text, query);
    return passages.filter((passage) => (budget -= passage.length) >= 0 || passage === passages[0]).join("\n\n");
  }

  private async readSource(input: unknown): Promise<DeckAgentToolResult> {
    const parsed = readSourceInput.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const title = this.titles.get(parsed.data.source_id);
    if (!title) return { content: `No source ${parsed.data.source_id} in this deck.`, isError: true };
    const { data, error } = await this.supabase
      .from("sources")
      .select("raw_text")
      .eq("id", parsed.data.source_id)
      .eq("project_id", this.deck.deckId)
      .maybeSingle();
    if (error) return { content: `Could not read the source: ${error.message}`, isError: true };
    const text = ((data as { raw_text?: string | null } | null)?.raw_text ?? "").trim();
    if (!text) return { content: `${title} has no text to read yet (it may still be processing).` };

    if (parsed.data.query?.trim()) {
      const passages = findPassages(text, parsed.data.query);
      if (passages.length === 0) return { content: `“${parsed.data.query}” doesn't appear in ${title} (${text.length} characters).` };
      let budget = SOURCE_READ_CHARS;
      const kept = passages.filter((passage) => (budget -= passage.length) >= 0 || passage === passages[0]);
      return { content: `${title}, passages mentioning “${parsed.data.query}”:\n\n${kept.join("\n\n")}` };
    }
    const offset = Math.min(parsed.data.offset ?? 0, text.length);
    const slice = text.slice(offset, offset + SOURCE_READ_CHARS);
    const end = offset + slice.length;
    return {
      content: `${title}, characters ${offset}–${end} of ${text.length}${end < text.length ? ` (read on from offset ${end})` : ""}:\n\n${slice}`,
    };
  }
}
