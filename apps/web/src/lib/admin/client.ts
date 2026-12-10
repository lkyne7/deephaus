/** Admin page data, as the /api/admin routes return it. */
import type {
  FeatureIdea,
  FeedbackContext,
  FeedbackKind,
  FeedbackStatus,
  FeedbackSurface,
} from "@deephaus/shared";

export type AdminUser = {
  id: string;
  email: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  last_studied_at: string | null;
  /** The latest of the last sign-in, review and AI request. */
  last_active_at: string | null;
  username: string | null;
  full_name: string | null;
  avatar_url: string | null;
  university_name: string | null;
  university_verified: boolean;
  /** The plan the account has now: a lapsed Pro account is "basic". */
  plan: string;
  billing_status: string;
  will_renew: boolean;
  is_admin: boolean;
  deletion_status: string | null;
  review_count: number;
  deck_count: number;
  published_count: number;
};

export type AdminUserList = { users: AdminUser[]; total: number };

export type AdminUserDetail = {
  user: AdminUser;
  sign_in: {
    /** How they sign in: "email", "google", "apple". Null when it couldn't be read. */
    methods: string[] | null;
    email_confirmed: boolean | null;
  };
  study: {
    timezone: string | null;
    new_cards_per_day: number | null;
    desired_retention: number | null;
    /** Where they studied in the last 90 days: "web", "desktop", "ios", "android", "mcp". */
    surfaces: string[];
    upcoming_exams: number;
    community_decks: number;
  };
  billing: {
    plan: string;
    status: string;
    source: string | null;
    will_renew: boolean;
    expires_at: string | null;
    sandbox: boolean;
    /** Percent of this month's AI usage limit. */
    ai_percent_used: number;
    ai_resets_at: string;
  };
  publications: Array<{
    id: string;
    title: string;
    visibility: string;
    card_count: number;
    subscriber_count: number;
    verified_at: string | null;
  }>;
};

export type AdminDeck = {
  id: string;
  title: string;
  description: string | null;
  publisher_id: string;
  author: string | null;
  visibility: "public" | "unlisted" | "university" | "private" | null;
  subject: string | null;
  card_count: number;
  subscriber_count: number;
  avg_rating: number | null;
  rating_count: number | null;
  published_at: string;
  content_updated_at: string | null;
  verified_at: string | null;
  verified_by: string | null;
  open_reports: number;
};

export type AdminFeedbackRow = {
  id: string;
  user_id: string;
  username: string | null;
  kind: FeedbackKind;
  message: string;
  status: FeedbackStatus;
  replied_at: string | null;
  idea_id: string | null;
  surface: FeedbackSurface;
  created_at: string;
};

export type AdminFeedbackDetail = AdminFeedbackRow & {
  email: string | null;
  reply: string | null;
  context: FeedbackContext;
  /** Short-lived links. */
  screenshots: string[];
  idea: { id: string; title: string } | null;
};

/** A public idea, with how many requests are part of it. */
export type AdminIdea = FeatureIdea & { requests: number };

export type AdminActionRow = {
  id: string;
  admin_id: string | null;
  action:
    | "delete_user"
    | "verify_deck"
    | "unverify_deck"
    | "remove_deck"
    | "update_feedback"
    | "publish_idea"
    | "update_idea"
    | "delete_idea";
  target_type: "user" | "deck" | "feedback" | "idea";
  target_id: string;
  details: Record<string, unknown>;
  created_at: string;
};

export class AdminRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

export async function adminFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!response.ok) {
    throw new AdminRequestError(body.error ?? `Request failed (${response.status})`, response.status, body.code);
  }
  return body as T;
}

const ACTION_LABELS: Record<AdminActionRow["action"], string> = {
  delete_user: "Deleted an account",
  verify_deck: "Verified a deck",
  unverify_deck: "Removed a deck's verification",
  remove_deck: "Removed a deck from Community",
  update_feedback: "Updated someone's feedback",
  publish_idea: "Published the idea",
  update_idea: "Updated the idea",
  delete_idea: "Deleted the idea",
};

export function actionLabel(action: AdminActionRow): string {
  const title = typeof action.details.title === "string" ? ` “${action.details.title}”` : "";
  return `${ACTION_LABELS[action.action] ?? action.action}${action.target_type === "deck" || action.target_type === "idea" ? title : ""}`;
}
