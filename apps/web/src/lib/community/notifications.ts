import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingSchema } from "./db";

export type NotificationKind =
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

export type NewNotification = {
  user_id: string;
  kind: NotificationKind;
  publication_id?: string | null;
  suggestion_id?: string | null;
  change_id?: string | null;
  actor_id?: string | null;
  data?: Record<string, unknown>;
};

type Pusher = (service: SupabaseClient, rows: NewNotification[]) => Promise<void>;
let pusher: Pusher | null = null;

/** The server registers web push for inbox items here; tests leave it unset. */
export function setInboxPusher(next: Pusher | null) {
  pusher = next;
}

/** Put notifications in people's inboxes. Never fails the action that caused them. */
export async function notify(service: SupabaseClient, rows: NewNotification[]): Promise<void> {
  // Nobody is told about their own action.
  const wanted = rows.filter((row) => row.user_id && row.user_id !== row.actor_id);
  if (wanted.length === 0) return;
  const { error } = await service.from("notifications").insert(wanted.map((row) => ({ data: {}, ...row })));
  if (error) {
    if (!isMissingSchema(error)) console.warn("[community] could not notify", error.message);
    return;
  }
  await pusher?.(service, wanted).catch(() => undefined);
}

/** The deck's active owner and maintainers. */
export async function maintainerIds(service: SupabaseClient, publicationId: string): Promise<string[]> {
  const { data } = await service
    .from("deck_members")
    .select("user_id")
    .eq("publication_id", publicationId)
    .eq("status", "active")
    // Invited learners of a private deck are members too, and review nothing.
    .in("role", ["owner", "maintainer"]);
  return (data ?? []).map((row) => row.user_id as string);
}

export type InboxItem = {
  id: string;
  kind: NotificationKind;
  publication_id: string | null;
  suggestion_id: string | null;
  change_id: string | null;
  actor_id: string | null;
  data: Record<string, unknown>;
  read_at: string | null;
  created_at: string;
};

/** A person's newest notifications, read as them. */
export async function loadInbox(
  supabase: SupabaseClient,
  userId: string,
  limit = 50,
): Promise<{ items: InboxItem[]; unread: number }> {
  const [{ data, error }, { count }] = await Promise.all([
    supabase
      .from("notifications")
      .select("id, kind, publication_id, suggestion_id, change_id, actor_id, data, read_at, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .is("read_at", null),
  ]);
  if (error) {
    if (isMissingSchema(error)) return { items: [], unread: 0 };
    throw new Error(error.message);
  }
  return { items: (data ?? []) as InboxItem[], unread: count ?? 0 };
}

/** Mark some notifications, or all of them, read. */
export async function markRead(supabase: SupabaseClient, userId: string, ids: string[] | "all"): Promise<void> {
  let query = supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", userId);
  query = ids === "all" ? query.is("read_at", null) : query.in("id", ids);
  const { error } = await query;
  if (error && !isMissingSchema(error)) throw new Error(error.message);
}
