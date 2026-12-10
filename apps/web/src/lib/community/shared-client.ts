/**
 * Browser calls for shared decks: overview, suggestions, history, people and
 * the inbox. Each throws an Error with the server's message on failure.
 */
import type { PublicationCardContent } from "./types";

export type DeckRole = "owner" | "maintainer" | "learner";
export type SuggestionKind = "content_error" | "adds_detail" | "clearer_wording" | "typo" | "duplicate" | "other";
export type SuggestionStatus = "open" | "changes_requested" | "accepted" | "rejected" | "withdrawn";

export const SUGGESTION_KIND_LABELS: Record<SuggestionKind, string> = {
  content_error: "Content error",
  adds_detail: "Adds detail",
  clearer_wording: "Clearer wording",
  typo: "Typo",
  duplicate: "Duplicate",
  other: "Other",
};

export type Member = {
  user_id: string;
  role: "owner" | "maintainer" | "learner";
  status: "invited" | "active";
  username: string | null;
  created_at: string;
};

export type ChangeSummary = {
  id: string;
  version: number;
  author_id: string | null;
  author: string | null;
  accepted_by_name: string | null;
  kind: "publish" | "revert";
  summary: string | null;
  added: number;
  edited: number;
  removed: number;
  created_at: string;
  suggestion_id: string | null;
};

export type SharedOverview = {
  publication: {
    id: string;
    publisher_id: string;
    source_project_id: string;
    title: string;
    description: string | null;
    subject: string | null;
    version: number;
    card_count: number;
    subscriber_count: number;
    avg_rating: number;
    rating_count: number;
    content_updated_at: string | null;
    visibility?: "public" | "unlisted" | "university" | "private";
  };
  access: {
    userId: string;
    role: DeckRole | null;
    invited: boolean;
    /** What an unanswered invitation is for. */
    invitedRole?: "maintainer" | "learner" | null;
    localProjectId: string | null;
    following: boolean;
  };
  members: Member[];
  changes: ChangeSummary[];
  counts: { pending: number; openSuggestions: number; mineOpen: number; mineAccepted: number };
};

export type PendingEdit = {
  source_card_id: string;
  local_card_id: string;
  base: PublicationCardContent;
  base_revision: number | null;
  local: PublicationCardContent;
  fields: string[];
};

export type SuggestionItem = {
  id: string;
  op: "edit" | "add" | "remove";
  source_card_id: string | null;
  local_card_id: string | null;
  kind: SuggestionKind;
  reason: string | null;
  source_url: string | null;
  base: PublicationCardContent | null;
  base_revision: number | null;
  proposed: PublicationCardContent | null;
  current: PublicationCardContent | null;
  current_revision: number | null;
};

export type Suggestion = {
  id: string;
  author_id: string | null;
  author: string | null;
  mine: boolean;
  status: SuggestionStatus;
  note: string | null;
  base_version: number;
  created_at: string;
  updated_at: string;
  resolved_by_name: string | null;
  resolution_note: string | null;
  /** The AI's advice, for maintainers, when one of them asked. */
  ai_check?: AiCheck | null;
  items: SuggestionItem[];
};

export type ChangeCard = {
  source_card_id: string;
  op: "add" | "edit" | "remove";
  revision: number;
  before: PublicationCardContent | null;
  after: PublicationCardContent | null;
  current: boolean;
};

export type InboxEntry = {
  id: string;
  kind:
    | "suggestion_received"
    | "suggestion_accepted"
    | "suggestion_rejected"
    | "changes_requested"
    | "deck_updated"
    | "member_invited"
    | "member_joined"
    | "mention"
    | "discussion_reply"
    | "feedback_update";
  publication_id: string | null;
  suggestion_id: string | null;
  change_id: string | null;
  actor: string | null;
  deck_title: string | null;
  data: Record<string, unknown>;
  suggestion: { note: string | null; count: number; status: string; first: string | null } | null;
  /** For an invitation: false once it was accepted, declined or withdrawn. */
  invitation_open?: boolean;
  read_at: string | null;
  created_at: string;
};

export type DeckShareState = {
  publicationId: string | null;
  role?: DeckRole | null;
  isSource?: boolean;
  canPublish?: boolean;
  pending?: number;
};

const json = { "Content-Type": "application/json" };

/**
 * An unlisted deck opened from its link is readable only with the link's key.
 * The page carries it as `?key=`; every request about that deck needs it too,
 * or its tabs come back "not found" for someone who hasn't added the deck yet.
 */
export function withLinkKey(url: string, page: { pathname: string; search: string } | null): string {
  const deck = page ? /^\/shared\/([0-9a-f-]{36})\/?$/i.exec(page.pathname)?.[1] : null;
  const key = deck ? new URLSearchParams(page!.search).get("key") : null;
  if (!deck || !key || !url.startsWith(`/api/shared/${deck}`) || /[?&]key=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}key=${encodeURIComponent(key)}`;
}

async function call<T>(url: string, init: RequestInit = {}, fallback = "Something went wrong"): Promise<T> {
  const res = await fetch(withLinkKey(url, typeof window === "undefined" ? null : window.location), {
    credentials: "include",
    ...init,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? fallback);
  }
  return res.json() as Promise<T>;
}

export const sharedKeys = {
  overview: (id: string) => `/api/shared/${id}`,
  pending: (id: string) => `/api/shared/${id}/pending`,
  suggestions: (id: string, status: string, mine = false) =>
    `/api/shared/${id}/suggestions?status=${status}${mine ? "&mine=1" : ""}`,
  changes: (id: string) => `/api/shared/${id}/changes`,
  change: (id: string, changeId: string) => `/api/shared/${id}/changes/${changeId}`,
  members: (id: string) => `/api/shared/${id}/members`,
  byDeck: (deckId: string) => `/api/shared/by-deck/${deckId}`,
  inbox: "/api/notifications",
  unread: "/api/notifications?count=1",
};

export const fetchJson = <T>(url: string) => call<T>(url);

export function sendSuggestion(
  publicationId: string,
  body: {
    items: Array<{
      op: "edit" | "add" | "remove";
      source_card_id?: string;
      local_card_id?: string;
      kind?: SuggestionKind;
      reason?: string | null;
      source_url?: string | null;
    }>;
    note?: string | null;
    publish?: boolean;
  },
) {
  return call<{ suggestionId: string; status: SuggestionStatus; changeId: string | null }>(
    `/api/shared/${publicationId}/suggestions`,
    { method: "POST", headers: json, body: JSON.stringify(body) },
    body.publish ? "Could not publish" : "Could not send the suggestion",
  );
}

export function actOnSuggestion(
  publicationId: string,
  suggestionId: string,
  body: {
    action: "accept" | "reject" | "request_changes" | "withdraw" | "resubmit";
    note?: string | null;
    edited?: Record<string, PublicationCardContent>;
  },
) {
  return call<{ ok: true }>(
    `/api/shared/${publicationId}/suggestions/${suggestionId}`,
    { method: "POST", headers: json, body: JSON.stringify(body) },
    "Could not update the suggestion",
  );
}

export function revertChange(publicationId: string, changeId: string) {
  return call<{ changeId: string | null }>(
    `/api/shared/${publicationId}/changes/${changeId}/revert`,
    { method: "POST" },
    "Could not undo the change",
  );
}

export function inviteMaintainer(publicationId: string, username: string) {
  return call<{ username: string }>(
    `/api/shared/${publicationId}/members`,
    { method: "POST", headers: json, body: JSON.stringify({ username }) },
    "Could not send the invitation",
  );
}

export function answerInvitation(publicationId: string, accept: boolean) {
  return call<{ ok: true }>(
    `/api/shared/${publicationId}/members`,
    { method: "PATCH", headers: json, body: JSON.stringify({ accept }) },
    "Could not answer the invitation",
  );
}

export function removeMember(publicationId: string, userId: string) {
  return call<{ ok: true }>(
    `/api/shared/${publicationId}/members?user=${encodeURIComponent(userId)}`,
    { method: "DELETE" },
    "Could not remove them",
  );
}

export function markNotificationsRead(ids: string[] | "all") {
  return call<{ ok: true }>(
    "/api/notifications/read",
    { method: "POST", headers: json, body: JSON.stringify(ids === "all" ? { all: true } : { ids }) },
    "Could not mark read",
  );
}

export type Visibility = "public" | "unlisted" | "university" | "private";

export type ShareSettings = {
  visibility: Visibility;
  require_review: boolean;
  university_domain: string | null;
  link_token: string | null;
};

export type Thread = {
  id: string;
  source_card_id: string | null;
  author: string | null;
  mine: boolean;
  title: string;
  status: "open" | "resolved";
  reply_count: number;
  last_activity_at: string;
  created_at: string;
  card: PublicationCardContent | null;
};

export type ThreadComment = { id: string; author: string | null; body: string; created_at: string };

export type FlagReason = "wrong" | "unclear" | "duplicate" | "outdated" | "other";

export const FLAG_REASON_LABELS: Record<FlagReason, string> = {
  wrong: "Wrong",
  unclear: "Unclear",
  duplicate: "Duplicate",
  outdated: "Outdated",
  other: "Other",
};

export type FlagGroup = {
  source_card_id: string;
  card: PublicationCardContent | null;
  count: number;
  reasons: Partial<Record<FlagReason, number>>;
  notes: string[];
  latest: string;
};

export type CardShare = { publicationId: string | null; sourceCardId?: string; title?: string };

export const sharingKeys = {
  settings: (id: string) => `/api/shared/${id}/settings`,
  threads: (id: string, status: string, card?: string | null) =>
    `/api/shared/${id}/threads?status=${status}${card ? `&card=${card}` : ""}`,
  thread: (id: string, threadId: string) => `/api/shared/${id}/threads/${threadId}`,
  flags: (id: string) => `/api/shared/${id}/flags`,
  card: (localCardId: string) => `/api/shared/card/${localCardId}`,
};

/** A link to the deck's page: with its key when the deck is unlisted. */
export function deckLink(publicationId: string, settings: Pick<ShareSettings, "visibility" | "link_token">): string {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const key = settings.visibility === "unlisted" && settings.link_token ? `?key=${settings.link_token}` : "";
  return `${origin}/shared/${publicationId}${key}`;
}

export function updateShareSettings(publicationId: string, body: { visibility?: Visibility; require_review?: boolean }) {
  return call<ShareSettings>(
    sharingKeys.settings(publicationId),
    { method: "PATCH", headers: json, body: JSON.stringify(body) },
    "Could not change the sharing",
  );
}

export function resetLink(publicationId: string) {
  return call<{ link_token: string }>(sharingKeys.settings(publicationId), { method: "POST" }, "Could not make a new link");
}

export function inviteMember(publicationId: string, username: string, role: "maintainer" | "learner") {
  return call<{ username: string }>(
    `/api/shared/${publicationId}/members`,
    { method: "POST", headers: json, body: JSON.stringify({ username, role }) },
    "Could not send the invitation",
  );
}

export function startThread(publicationId: string, body: { title: string; body: string; source_card_id?: string | null }) {
  return call<{ id: string }>(
    `/api/shared/${publicationId}/threads`,
    { method: "POST", headers: json, body: JSON.stringify(body) },
    "Could not start the discussion",
  );
}

export function replyToThread(publicationId: string, threadId: string, body: string) {
  return call<{ id: string }>(
    sharingKeys.thread(publicationId, threadId),
    { method: "POST", headers: json, body: JSON.stringify({ body }) },
    "Could not post the reply",
  );
}

export function setThreadStatus(publicationId: string, threadId: string, status: "open" | "resolved") {
  return call<{ ok: true }>(
    sharingKeys.thread(publicationId, threadId),
    { method: "PATCH", headers: json, body: JSON.stringify({ status }) },
    "Could not update the discussion",
  );
}

export function flagMyCard(localCardId: string, reason: FlagReason, note: string | null) {
  return call<{ openFlags: number }>(
    sharingKeys.card(localCardId),
    { method: "POST", headers: json, body: JSON.stringify({ reason, note }) },
    "Could not flag the card",
  );
}

export function resolveFlags(publicationId: string, sourceCardIds: string[]) {
  return call<{ ok: true }>(
    sharingKeys.flags(publicationId),
    { method: "POST", headers: json, body: JSON.stringify({ source_card_ids: sourceCardIds }) },
    "Could not close the flags",
  );
}

/** Add a deck to the viewer's decks, following updates; `key` opens an unlisted deck. */
export function addSharedDeck(publicationId: string, key?: string | null) {
  return call<{ localProjectId: string }>(
    `/api/community/decks/${publicationId}/subscribe`,
    { method: "POST", headers: json, body: JSON.stringify({ sync_mode: "follow", ...(key ? { key } : {}) }) },
    "Could not add this deck",
  );
}

export type AiVerdict = "looks_right" | "check" | "likely_wrong";
export type AiCheck = { verdict: AiVerdict; summary: string; items: Array<{ verdict: AiVerdict; notes: string[] }> };

export const AI_VERDICT_LABELS: Record<AiVerdict, string> = {
  looks_right: "Looks right",
  check: "Worth a closer look",
  likely_wrong: "Probably wrong",
};

/** Check a suggestion with AI: one credit, free if it was checked already. */
export function checkSuggestionWithAi(publicationId: string, suggestionId: string) {
  return call<{ check: AiCheck; cached: boolean }>(
    `/api/shared/${publicationId}/suggestions/${suggestionId}/check`,
    { method: "POST" },
    "Could not check it",
  );
}

export type DraftedFix = {
  current: PublicationCardContent;
  draft: PublicationCardContent | null;
  explanation: string;
};

/** Draft a fix for a flagged card with AI: one credit. Nothing is saved. */
export function draftFixWithAi(publicationId: string, sourceCardId: string) {
  return call<DraftedFix>(
    `/api/shared/${publicationId}/flags/draft`,
    { method: "POST", headers: json, body: JSON.stringify({ source_card_id: sourceCardId }) },
    "Could not draft a fix",
  );
}

export function publishFlagFix(publicationId: string, sourceCardId: string, card: PublicationCardContent, summary: string | null) {
  return call<{ changeId: string | null }>(
    `/api/shared/${publicationId}/flags/fix`,
    { method: "POST", headers: json, body: JSON.stringify({ source_card_id: sourceCardId, card, summary }) },
    "Could not publish the fix",
  );
}
