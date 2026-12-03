import type { WebSource } from "./card-explain.js";

/**
 * The Create assistant's contract and the pure helpers both apps use to show
 * it: the request and streamed events of POST /api/projects/:id/agent, step
 * summaries, and reply feedback. Shared so web and phone can't drift apart.
 */

/** What is on the person's screen when they send a message. */
export type AgentView = {
  /** The card open in the side panel. */
  openCardId?: string | null;
  /** Cards ticked in the list. */
  selectedIds?: string[];
  /** The source shown in the left pane. */
  readingSourceId?: string | null;
  /** The list is narrowed to one source's cards. */
  filterSourceId?: string | null;
  /** The list shows only cards not opened yet. */
  showingNew?: boolean;
  /** The list is narrowed to cards matching this search. */
  search?: string | null;
  /** Cards already gone from the list: deletes still in their undo window. */
  hiddenIds?: string[];
  /** The deck was made for this message and has no name yet. */
  newDeck?: boolean;
  /** A passage the person selected in a source and attached to the message. */
  selection?: { sourceId: string | null; sourceTitle?: string | null; text: string } | null;
};

/** One section of a source, as outline_source shows it for the person to pick from. */
export type AgentOutlineSection = {
  /** The section's chunks, in the order generation numbers them. */
  chunkIndices: number[];
  title: string;
  /** Where it is, e.g. "Pages 4–9". */
  where: string | null;
  words: number;
  /** About how many cards it would make at the deck's detail level. */
  cards: number;
  /** Its first passage, to scroll the source to. */
  snippet?: string;
};

export type AgentOutline = {
  sourceId: string;
  sourceTitle: string;
  sections: AgentOutlineSection[];
};

/** `note`: what the app recorded about an assistant turn (changes, undo). */
export type AgentHistoryTurn = { role: "user" | "assistant"; text: string; note?: string };

export type AgentRequest = {
  message: string;
  history: AgentHistoryTurn[];
  view: AgentView;
  /** The composer's quality level: which model writes card text, and its per-card rate. */
  qualityLevel?: "low" | "medium" | "high";
};

/** Card fields the agent can change, as stored. */
export type AgentCardFields = {
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[];
};

export type AgentEditedCard = AgentCardFields & { id: string; updated_at: string };

/** A card the agent added, in the shape the Create list uses. */
export type AgentAddedCard = AgentCardFields & {
  id: string;
  type: "basic" | "cloze";
  source_ref: string | null;
  source_quote: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
  job_id: string;
  source_id: string | null;
  one_by_one?: boolean;
};

/** One line of the response stream (newline-delimited JSON). */
export type AgentEvent =
  /** A step the agent is taking, e.g. "Finding cards about glycolysis". */
  | { type: "step"; label: string }
  | { type: "text"; delta: string }
  /** Cards it rewrote, with their content before, for Undo. */
  | { type: "edited"; cards: AgentEditedCard[]; before: Array<AgentCardFields & { id: string }> }
  | { type: "added"; cards: AgentAddedCard[] }
  /** Cards to delete; the page deletes them with its usual undo window. */
  | { type: "deleted"; ids: string[] }
  /** Start a generation run (the page runs it like a typed request). */
  | { type: "generate"; instructions: string; sourceIds: string[]; oneByOne?: boolean }
  /** Web pages the reply searched and cited, sent once it has finished. */
  | { type: "sources"; sources: WebSource[] }
  /** The deck's new name. */
  | { type: "renamed"; name: string }
  /** The deck's new style guide ("" when cleared). */
  | { type: "style_guide"; styleGuide: string }
  /** Tappable replies to show under the message. */
  | { type: "suggestions"; replies: string[] }
  /** A source's sections, shown as a checklist to generate from. */
  | { type: "outline"; outline: AgentOutline }
  | { type: "done" }
  | { type: "error"; message: string };

/* Steps */
/**
 * The assistant's step labels ("Searching the web for “x”", "Writing 4 cards")
 * folded into one past-tense line for the collapsed steps row, like Claude's
 * "Searched the web, wrote 4 cards". Pure, so it is easy to test.
 */

const PAST: Record<string, string> = {
  Adding: "Added",
  Checking: "Checked",
  Deleting: "Deleted",
  Editing: "Edited",
  Finding: "Found",
  Looking: "Looked",
  Naming: "Named",
  Outlining: "Outlined",
  Reading: "Read",
  Rewriting: "Rewrote",
  Saving: "Saved",
  Searching: "Searched",
  Starting: "Started",
  Tagging: "Tagged",
  Working: "Worked",
  Writing: "Wrote",
};

const WEB_SEARCH = /^Searching the web\b/;
const WRITING = /^Writing (\d+) cards?\b/;

/** "Writing 4 cards from X" → "Wrote 4 cards from X". */
export function pastTenseStep(label: string): string {
  const space = label.indexOf(" ");
  const verb = space === -1 ? label : label.slice(0, space);
  const past = PAST[verb];
  return past ? past + (space === -1 ? "" : label.slice(space)) : label;
}

function lowerFirst(text: string): string {
  return text ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** One line for every step taken: "Searched the web 2 times, wrote 4 cards". */
export function summarizeSteps(steps: readonly string[]): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  let searches = 0;
  let searchAt = -1;
  let written = 0;
  let writeAt = -1;

  for (const step of steps) {
    if (WEB_SEARCH.test(step)) {
      if (searchAt === -1) searchAt = parts.push("") - 1;
      searches += 1;
      continue;
    }
    const writing = WRITING.exec(step);
    if (writing) {
      if (writeAt === -1) writeAt = parts.push("") - 1;
      written += Number(writing[1]);
      continue;
    }
    const past = pastTenseStep(step);
    if (seen.has(past)) continue;
    seen.add(past);
    parts.push(past);
  }

  if (searchAt !== -1) parts[searchAt] = searches === 1 ? "Searched the web" : `Searched the web ${searches} times`;
  if (writeAt !== -1) parts[writeAt] = `Wrote ${written} ${written === 1 ? "card" : "cards"}`;

  const line = parts.map((part, index) => (index === 0 ? part : lowerFirst(part))).join(", ");
  return line || `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
}

/* Reply feedback */
/**
 * Thumbs up / thumbs down on the Create assistant's replies. A rating is
 * adaptive-generation evidence: the next learning pass reads it with the
 * person's edits and deletions. Pure data, safe for client and server.
 */

export type ReplyRating = "up" | "down";

/** What can be wrong with a reply, offered after a thumbs down. */
export const REPLY_FEEDBACK_REASONS = [
  { value: "not_what_asked", label: "Not what I asked for" },
  { value: "inaccurate", label: "Inaccurate or made up" },
  { value: "too_easy", label: "Too easy or obvious" },
  { value: "too_long", label: "Too long or too hard" },
  { value: "wrong_format", label: "Wrong card type or format" },
  { value: "repetitive", label: "Repeats or overlaps" },
] as const;

export type ReplyFeedbackReason = (typeof REPLY_FEEDBACK_REASONS)[number]["value"];

export const REPLY_FEEDBACK_REASON_VALUES = REPLY_FEEDBACK_REASONS.map((reason) => reason.value) as [
  ReplyFeedbackReason,
  ...ReplyFeedbackReason[],
];

export function replyFeedbackReasonLabel(value: string): string {
  return REPLY_FEEDBACK_REASONS.find((reason) => reason.value === value)?.label ?? value;
}

/** Longest comment kept with a rating. */
export const MAX_FEEDBACK_COMMENT_CHARS = 1000;
/** Cards a rating keeps as examples of what was rated. */
export const FEEDBACK_SAMPLE_CARDS = 6;

/** The rating as the assistant sees it in the conversation, so it can adjust before anything is learned. */
export function feedbackHistoryNote(feedback: { rating: ReplyRating; reasons?: string[]; comment?: string } | undefined): string {
  if (!feedback) return "";
  if (feedback.rating === "up") {
    return `The person rated this reply thumbs up${feedback.comment ? `: “${feedback.comment}”` : ""}.`;
  }
  const why = [
    ...(feedback.reasons ?? []).map(replyFeedbackReasonLabel),
    ...(feedback.comment ? [`“${feedback.comment}”`] : []),
  ];
  return `The person rated this reply thumbs down${why.length ? ` (${why.join("; ")})` : ""}. Do better from here.`;
}

/* The Create conversation, as both apps show it and save it */

export type CreateThreadSourceRef = { icon: string; label: string };

/**
 * One entry in the Create conversation. The thread is a client-side record of
 * this session: user requests, live background-task progress, and edit results.
 */
export type CreateThreadMessage =
  | {
      id: string;
      role: "user";
      text: string;
      sources: CreateThreadSourceRef[];
      /** Cards the message was scoped to, e.g. "3 selected cards". */
      scope?: string;
    }
  | {
      id: string;
      role: "assistant";
      kind: "tasks";
      taskIds: string[];
      /** Shown while sources finish processing before generation starts. */
      pendingGeneration?: boolean;
      /** Cards come from a named topic rather than a stored source. */
      topic?: boolean;
      /** What each task is working from, by task id, when its own title is less specific. */
      labels?: Record<string, string>;
    }
  | {
      id: string;
      role: "assistant";
      kind: "edit";
      status: "running" | "done" | "error";
      scopeLabel: string;
      updated?: number;
      summary?: string;
      error?: string;
      canUndo?: boolean;
    }
  | { id: string; role: "assistant"; kind: "note"; text: string; tone?: "error" }
  | CreateAgentMessage;

/** What one agent message changed in the deck. */
export type CreateAgentChanges = { edited: number; added: number; deleted: number; generated?: boolean };

/** A reply from the card assistant: the steps it took, its answer, and what changed. */
export type CreateAgentMessage = {
  id: string;
  role: "assistant";
  kind: "agent";
  status: "running" | "done" | "error";
  text: string;
  steps: string[];
  changes?: CreateAgentChanges;
  error?: string;
  canUndo?: boolean;
  /** Its changes were put back. */
  undone?: boolean;
  /** The person stopped it partway. */
  stopped?: boolean;
  /** Web pages the reply searched and cited. */
  sources?: WebSource[];
  /** Tappable replies the assistant offered (shown on the newest reply only). */
  suggestions?: string[];
  /** A source's sections, as a checklist to generate from. */
  outline?: AgentOutline;
  /** Indexes of the outline's sections already sent to generation. */
  outlineGenerated?: number[];
  /** Cards this reply wrote or changed, so a rating can say which cards it was about. */
  cardIds?: string[];
  /** The person's thumbs up or down. */
  feedback?: { id: string; rating: ReplyRating; reasons?: string[]; comment?: string };
};


export function agentChangesText(changes: CreateAgentChanges | undefined): string {
  if (!changes) return "";
  const parts = [
    changes.edited ? `edited ${cardCount(changes.edited)}` : "",
    changes.added ? `added ${cardCount(changes.added)}` : "",
    changes.deleted ? `deleted ${cardCount(changes.deleted)}` : "",
  ].filter(Boolean);
  const text = parts.join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function cardCount(count: number): string {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/** A generation or source task, as a saved conversation keeps it. */
export type SavedCreateTask = {
  id: string;
  kind: string;
  title: string;
  status: "running" | "ready" | "failed";
  cardsAdded?: number;
  error?: string | null;
  stopped?: boolean;
  note?: string;
};

/** A deck's Create conversation as stored by PUT /api/projects/:id/conversation. */
export type SavedCreateConversation = {
  version: 1;
  messages: CreateThreadMessage[];
  tasks: SavedCreateTask[];
};
