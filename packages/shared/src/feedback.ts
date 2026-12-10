/**
 * Feedback: the pieces web and phone must agree on. What people can send, what
 * happens to it, and the words used for each.
 */

export const FEEDBACK_KINDS = [
  {
    value: "bug",
    label: "Report a bug",
    short: "Bug",
    prompt: "What happened, and what did you expect instead?",
  },
  {
    value: "feature",
    label: "Request a feature",
    short: "Request",
    prompt: "What would you like to do that you can't do now?",
  },
  {
    value: "feedback",
    label: "Share feedback",
    short: "Feedback",
    prompt: "What's working well, and what isn't?",
  },
] as const;

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number]["value"];

export const FEEDBACK_STATUSES = ["open", "planned", "in_progress", "done", "closed"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const FEEDBACK_SURFACES = ["web", "desktop", "ios", "android"] as const;
export type FeedbackSurface = (typeof FEEDBACK_SURFACES)[number];

export const MAX_FEEDBACK_CHARS = 4000;
export const MAX_FEEDBACK_SCREENSHOTS = 3;
/** All the screenshots of one report together: the server takes about 4.5 MB a request. */
export const MAX_FEEDBACK_UPLOAD_BYTES = 4 * 1024 * 1024;
export const FEEDBACK_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_IDEA_TITLE_CHARS = 120;
export const MAX_IDEA_DESCRIPTION_CHARS = 2000;

/** Where a report came from, sent with it so a bug can be found. */
export type FeedbackContext = {
  /** The screen it was sent from, without its query. */
  page?: string;
  version?: string;
  device?: string;
  screen?: string;
};

/** Something the viewer sent, as GET /api/feedback returns it. */
export type FeedbackItem = {
  id: string;
  kind: FeedbackKind;
  message: string;
  status: FeedbackStatus;
  reply: string | null;
  replied_at: string | null;
  /** The public idea this request became part of. */
  idea: { id: string; title: string } | null;
  /** Short-lived links. */
  screenshots: string[];
  created_at: string;
};

/** A feature request the team made public. */
export type FeatureIdea = {
  id: string;
  title: string;
  description: string | null;
  status: FeedbackStatus;
  votes: number;
  voted: boolean;
  created_at: string;
};

export function isFeedbackKind(value: unknown): value is FeedbackKind {
  return FEEDBACK_KINDS.some((kind) => kind.value === value);
}

export function isFeedbackStatus(value: unknown): value is FeedbackStatus {
  return (FEEDBACK_STATUSES as readonly unknown[]).includes(value);
}

export function feedbackKindLabel(kind: FeedbackKind): string {
  return FEEDBACK_KINDS.find((option) => option.value === kind)?.short ?? "Feedback";
}

/** The status of something a person sent, in their words. */
export function feedbackStatusLabel(status: FeedbackStatus, kind: FeedbackKind): string {
  if (status === "open") return "Received";
  if (status === "planned") return "Planned";
  if (status === "in_progress") return "In progress";
  if (status === "done") return kind === "bug" ? "Fixed" : "Done";
  return "Closed";
}

/** The status of a public idea. */
export function ideaStatusLabel(status: FeedbackStatus): string {
  if (status === "open") return "Under review";
  if (status === "planned") return "Planned";
  if (status === "in_progress") return "In progress";
  if (status === "done") return "Done";
  return "Not planned";
}

/** Voting says what to build next, so it ends once an idea is built or turned down. */
export function ideaTakesVotes(status: FeedbackStatus): boolean {
  return status !== "done" && status !== "closed";
}

const IDEA_ORDER: Record<FeedbackStatus, number> = { in_progress: 0, planned: 0, open: 0, done: 1, closed: 2 };

/** Ideas still to build first, most votes first, then the newest. */
export function sortIdeas<T extends Pick<FeatureIdea, "status" | "votes" | "created_at">>(ideas: T[]): T[] {
  return [...ideas].sort(
    (a, b) =>
      IDEA_ORDER[a.status] - IDEA_ORDER[b.status] ||
      b.votes - a.votes ||
      Date.parse(b.created_at) - Date.parse(a.created_at),
  );
}

/** The list with this person's vote for one idea added or taken back, every row in its place. */
export function withIdeaVote(ideas: FeatureIdea[], ideaId: string, voted: boolean): FeatureIdea[] {
  return ideas.map((idea) =>
    idea.id === ideaId && idea.voted !== voted
      ? { ...idea, voted, votes: Math.max(0, idea.votes + (voted ? 1 : -1)) }
      : idea,
  );
}

/** The inbox line for a `feedback_update` item, from its stored data. */
export function feedbackUpdateTitle(data: Record<string, unknown>): string {
  if (!data.feedback_id) return "An idea you voted for is ready";
  const kind: FeedbackKind = isFeedbackKind(data.feedback_kind) ? data.feedback_kind : "feedback";
  const what = kind === "bug" ? "bug report" : kind === "feature" ? "request" : "feedback";
  if (typeof data.note === "string" && data.note) return `The Dekki team replied to your ${what}`;
  const status: FeedbackStatus = isFeedbackStatus(data.status) ? data.status : "open";
  if (status === "done" && kind === "bug") return "A bug you reported is fixed";
  return `Your ${what} is now ${feedbackStatusLabel(status, kind).toLowerCase()}`;
}
