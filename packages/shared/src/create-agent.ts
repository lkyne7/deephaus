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
  /** Cards ticked in the list (the first 500, when more are ticked). */
  selectedIds?: string[];
  /** How many cards are ticked, when that is more than `selectedIds` holds. */
  selectedCount?: number;
  /** Every card the list shows is ticked (Select all). */
  selectedAll?: boolean;
  /** The source shown in the left pane. */
  readingSourceId?: string | null;
  /** The list is narrowed to one source's cards. */
  filterSourceId?: string | null;
  /** The list shows only cards not opened yet. */
  showingNew?: boolean;
  /** The list is narrowed to cards matching this search. */
  search?: string | null;
  /** The list is narrowed to cards with this tag (and its subtags). */
  tag?: string | null;
  /** The list shows only active or only suspended cards. */
  state?: "active" | "suspended" | null;
  /** Cards already gone from the list: deletes still in their undo window. */
  hiddenIds?: string[];
  /** The deck was made for this message and has no name yet. */
  newDeck?: boolean;
  /** A passage the person selected in a source and attached to the message. */
  selection?: { sourceId: string | null; sourceTitle?: string | null; text: string } | null;
  /** Items the person ticked in a list the assistant showed (terms, objectives, topics), sent with their go-ahead. */
  picked?: AgentPicked | null;
};

/** What a list the assistant shows is a list of. */
export type AgentPickListKind = "glossary" | "objectives" | "exam_topics" | "tables" | "worked_examples";

export type AgentPickItem = {
  label: string;
  /** A definition, what a table compares, a sample question. */
  detail?: string;
  /** How often it comes up (exam topics), or how many rows or steps it has. */
  count?: number;
  /** For a syllabus checked against the deck: whether the deck's cards cover it. */
  status?: "covered" | "partial" | "missing";
  /** Numbers of the cards that cover it, as the list showed them then. */
  cards?: number[];
};

/**
 * Things the assistant found for the person to pick from: a source's defined
 * terms, a syllabus checked against the deck, the topics past papers test.
 * Ticking some and pressing the button sends them back as `view.picked`.
 */
export type AgentPickList = {
  kind: AgentPickListKind;
  title: string;
  /** The source they were found in, when there is one. */
  sourceId: string | null;
  /** One line under the title, e.g. how the exam's questions are written. */
  note?: string;
  items: AgentPickItem[];
  /** The button, e.g. "Make cards". */
  action: string;
};

export type AgentPicked = {
  kind: AgentPickListKind;
  sourceId: string | null;
  note?: string;
  items: Array<{ label: string; detail?: string }>;
};

/** A question with tappable answers, for when guessing would waste the person's time. */
export type AgentQuestion = {
  question: string;
  options: Array<{ label: string; detail?: string }>;
  /** Several answers can be picked together. */
  multi?: boolean;
};

/** One stage of a long job, shown as a checklist that fills in as the assistant works. */
export type AgentTask = { label: string; status: "pending" | "active" | "done" };

/** Card text as a proposal shows it. */
export type AgentCardText = {
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
};

export type AgentNewCard = AgentCardText & { type: "basic" | "cloze"; tags: string[] };

/** What accepting a proposal does. */
export type AgentProposalChange =
  /** Rewrite one card's text. */
  | { kind: "edit"; after: Pick<AgentCardText, "front" | "back" | "cloze_text" | "extra"> }
  /** Replace the cards with new ones (a split, a merge, a change of type). Their study history starts again. */
  | { kind: "replace"; cards: AgentNewCard[] }
  | { kind: "delete" }
  | { kind: "suspend" };

/** A change the assistant suggests and the person accepts or skips. */
export type AgentProposal = {
  id: string;
  /** The cards it changes. */
  cardIds: string[];
  /** "Card 12", or "Cards 4 and 9". */
  target: string;
  /** What it does, in a few words: "Split into 2 cards". */
  title: string;
  /** Why, in one sentence. */
  reason?: string;
  /** Problem labels, e.g. "More than one fact". */
  labels?: string[];
  /** The card as it is now (the first one, for proposals over several). */
  before?: AgentCardText;
  /** Words from the source that back the change. */
  evidence?: string;
  change: AgentProposalChange;
};

/** A set of proposals shown together, e.g. the fixes from a card check. */
export type AgentReview = { title: string; proposals: AgentProposal[] };

/** POST /api/projects/:id/agent/apply: accept proposals; answers with the same change events a reply streams. */
export type AgentApplyRequest = { proposals: AgentProposal[]; hiddenIds?: string[] };
export type AgentApplyResponse = { events: AgentEvent[]; applied: string[]; failed: Array<{ id: string; reason: string }> };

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
  /** The person's IANA time zone, for dates they give ("exam on 15 Jan"). */
  timezone?: string;
  message: string;
  history: AgentHistoryTurn[];
  view: AgentView;
  /** The composer's quality level: which model writes card text, and its per-card rate. */
  qualityLevel?: "low" | "medium" | "high";
  /**
   * The client's id for this turn. With it the turn is saved as it runs and
   * keeps going if the app is closed or the connection drops: the client picks
   * it back up from `GET /api/projects/:id/agent/turns/:turnId`, and a card
   * run the assistant asks for is started by the server
   * (`generation_started`), not by the page.
   */
  turnId?: string;
  /** The composer's settings for a card run the assistant starts (its instructions are added by the server). */
  runSettings?: Record<string, unknown>;
};

/**
 * A card run the server started for an assistant turn: one job, or the first
 * job of a run over several sources (later jobs follow it on the server, see
 * `next_job_id` on the job).
 */
export type AgentStartedRun = {
  jobId: string;
  /** What it reads: a source's title, "3 sources", or the topic. */
  label: string;
  sourceIds: string[];
  topic?: boolean;
};

/** A saved turn as `GET /api/projects/:id/agent/turns/:turnId` returns it. */
export type AgentTurnStatus = "running" | "done" | "error" | "stopped" | "lost";
export type AgentTurnPoll = {
  id: string;
  status: AgentTurnStatus;
  /** The person's message that started it. */
  message: string;
  createdAt: string;
  /** Events after the `after` sequence number asked for, in order, each with its `seq`. */
  events: SequencedAgentEvent[];
  /** The sequence number of the last event returned (or `after` when none were). */
  lastSeq: number;
  /** More events are waiting than one poll returns: ask again straight away. */
  more: boolean;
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

/** A web page or video the assistant saved into the deck as a source. */
export type AgentAddedSource = {
  id: string;
  title: string;
  type: "website" | "youtube";
  /** Where it came from. */
  url: string | null;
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
  /** Things found for the person to pick from (terms, objectives, exam topics). */
  | { type: "picklist"; list: AgentPickList }
  /** A question with tappable answers. */
  | { type: "question"; question: AgentQuestion }
  /** Changes for the person to accept or skip. */
  | { type: "review"; review: AgentReview }
  /** The stages of a long job; each event replaces the list. */
  | { type: "tasks"; tasks: AgentTask[] }
  /** Cards suspended or put back into study. */
  | { type: "suspended"; ids: string[]; suspended: boolean }
  /** Cards moved to another deck. */
  | { type: "moved"; ids: string[]; deckId: string; deckName: string }
  /** The deck changed in a way the list can't patch in place (a new study order, picture cards); reload it. */
  | { type: "refresh" }
  /** An exam was set up. */
  | { type: "exam"; exam: { id: string; name: string; examAt: string } }
  /** A web page or video was saved into the deck as a source. */
  | { type: "source_added"; source: AgentAddedSource }
  /** The card run the reply asked for, started by the server (turns sent with a `turnId`). */
  | { type: "generation_started"; runs: AgentStartedRun[]; failed?: Array<{ label: string; error: string }> }
  /** Cards the server deleted itself because no page was following the turn when it deleted them. */
  | { type: "deleted_on_server"; ids: string[] }
  /** Sent while a turn is quiet, so a client can tell a live connection from a dead one. */
  | { type: "ping" }
  | { type: "done" }
  | { type: "error"; message: string };

/** A streamed or saved event with its place in the turn, so a client can resume after the last one it saw. */
export type SequencedAgentEvent = AgentEvent & { seq?: number };

/* Steps */
/**
 * The assistant's step labels ("Searching the web for “x”", "Writing 4 cards")
 * folded into one past-tense line for the collapsed steps row, like Claude's
 * "Searched the web, wrote 4 cards". Pure, so it is easy to test.
 */

const PAST: Record<string, string> = {
  Adding: "Added",
  Applying: "Applied",
  Building: "Built",
  Checking: "Checked",
  Comparing: "Compared",
  Converting: "Converted",
  Merging: "Merged",
  Moving: "Moved",
  Ordering: "Ordered",
  Planning: "Planned",
  Replacing: "Replaced",
  Scanning: "Scanned",
  Setting: "Set",
  Sorting: "Sorted",
  Splitting: "Split",
  Suspending: "Suspended",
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

/**
 * Whether a reply ended in the middle of its last step (Stop, or an error):
 * it said nothing afterwards and changed no cards, so "Writing 5 cards" can't
 * be reported as done.
 */
export function endedMidStep(reply: {
  stopped?: boolean;
  status: string;
  text: string;
  changes?: CreateAgentChanges;
}): boolean {
  return (
    (Boolean(reply.stopped) || reply.status === "error") &&
    !reply.text.trim() &&
    !agentChangesText(reply.changes)
  );
}

/** The step a reply ended on: "Writing 4 cards" → "Stopped while writing 4 cards". */
export function cutShortStep(label: string): string {
  return `Stopped while ${lowerFirst(label)}`;
}

/**
 * One line for every step taken: "Searched the web 2 times, wrote 4 cards".
 * With `cutShort`, the last step never finished: "…, stopped while writing 4 cards".
 */
export function summarizeSteps(steps: readonly string[], { cutShort = false } = {}): string {
  const last = steps[steps.length - 1];
  if (cutShort && last) {
    const finished = steps.slice(0, -1);
    const end = cutShortStep(last);
    return finished.length > 0 ? `${summarizeSteps(finished)}, ${lowerFirst(end)}` : end;
  }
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
export type CreateAgentChanges = {
  edited: number;
  added: number;
  deleted: number;
  generated?: boolean;
  suspended?: number;
  moved?: number;
};

/** A reply from the card assistant: the steps it took, its answer, and what changed. */
/**
 * The longest an assistant turn runs on the server (the route's 300 s limit).
 * A turn left running is followed this long after it started.
 */
export const AGENT_TURN_MAX_MS = 300_000;

export type CreateAgentMessage = {
  id: string;
  role: "assistant";
  kind: "agent";
  status: "running" | "done" | "error";
  text: string;
  steps: string[];
  /** When it was sent (ms since epoch), so a reopened page knows whether the turn could still be running. */
  startedAt?: number;
  /** The saved turn behind it, so a reopened page (or another device) follows it to the end. */
  turnId?: string;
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
  /** Things found for the person to pick from. */
  picklist?: AgentPickList;
  /** The pick list's button was used. */
  picklistUsed?: boolean;
  /** A question with tappable answers (answerable while it is the newest reply). */
  question?: AgentQuestion;
  /** Changes to accept or skip, and what the person decided for each. */
  review?: AgentReview;
  reviewState?: Record<string, "accepted" | "skipped" | "failed">;
  /** The stages of a long job. */
  tasks?: AgentTask[];
  /** An exam this reply set up. */
  exam?: { id: string; name: string; examAt: string };
  /** Sources this reply found and added to the deck. */
  addedSources?: AgentAddedSource[];
  /** It did something Undo can't put back (a new study order, picture cards), so it isn't offered to run again. */
  lasting?: boolean;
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
    changes.suspended ? `suspended ${cardCount(changes.suspended)}` : "",
    changes.moved ? `moved ${cardCount(changes.moved)}` : "",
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
  /** A run that ended with sections unwritten: the job a new run can continue. */
  continueJobId?: string;
  /** A run still going when saved: its current job, so any device can pick it up again. */
  jobId?: string;
  projectId?: string;
};

/** A deck's Create conversation as stored by PUT /api/projects/:id/conversation. */
export type SavedCreateConversation = {
  version: 1;
  messages: CreateThreadMessage[];
  tasks: SavedCreateTask[];
};
