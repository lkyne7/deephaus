/**
 * Contract for POST /api/projects/:id/agent, the Create page's card assistant.
 * Pure types only, safe to import from the route and from client components.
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
  | { type: "done" }
  | { type: "error"; message: string };
