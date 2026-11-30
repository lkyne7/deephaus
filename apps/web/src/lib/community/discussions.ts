import type { SupabaseClient } from "@supabase/supabase-js";
import { cardFields } from "./card-fields";
import { maintainerIds, notify } from "./notifications";
import { canReadDeck } from "./sharing";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

export type Thread = {
  id: string;
  publication_id: string;
  source_card_id: string | null;
  author_id: string | null;
  title: string;
  status: "open" | "resolved";
  resolved_by: string | null;
  suggestion_id: string | null;
  reply_count: number;
  last_activity_at: string;
  created_at: string;
};

export type ThreadComment = {
  id: string;
  author_id: string | null;
  body: string;
  created_at: string;
  edited_at: string | null;
};

const clean = (text: string, max: number) => text.trim().slice(0, max);

/** Usernames written as @name in a comment. */
export function mentionedUsernames(body: string): string[] {
  const names = new Set<string>();
  for (const match of body.matchAll(/(^|[^\w@])@([A-Za-z0-9_.-]{2,40})/g)) names.add(match[2].replace(/\.$/, "").toLowerCase());
  return [...names];
}

/** Tell the people mentioned who can see the deck, and the thread's other participants. */
async function notifyComment(
  service: SupabaseClient,
  input: { thread: Thread; actorId: string; body: string; isNew: boolean },
): Promise<void> {
  const mentioned = new Set<string>();
  const names = mentionedUsernames(input.body);
  if (names.length > 0) {
    const { data: profiles } = await service.from("user_profiles").select("user_id, username").in("username", names);
    for (const profile of profiles ?? []) {
      const userId = profile.user_id as string;
      if (userId !== input.actorId && (await canReadDeck(service, input.thread.publication_id, userId))) {
        mentioned.add(userId);
      }
    }
  }

  const { data: earlier } = await service
    .from("deck_thread_comments")
    .select("author_id")
    .eq("thread_id", input.thread.id);
  const participants = new Set<string>(
    [input.thread.author_id, ...(earlier ?? []).map((row) => row.author_id as string | null)].filter(
      (id): id is string => !!id && id !== input.actorId && !mentioned.has(id),
    ),
  );
  // A new discussion about the deck goes to its maintainers.
  if (input.isNew) for (const id of await maintainerIds(service, input.thread.publication_id)) {
    if (id !== input.actorId && !mentioned.has(id)) participants.add(id);
  }

  const common = { publication_id: input.thread.publication_id, actor_id: input.actorId };
  const excerpt = input.body.slice(0, 200);
  await notify(service, [
    ...[...mentioned].map((userId) => ({
      ...common,
      user_id: userId,
      kind: "mention" as const,
      data: { thread_id: input.thread.id, title: input.thread.title, excerpt },
    })),
    ...[...participants].map((userId) => ({
      ...common,
      user_id: userId,
      kind: "discussion_reply" as const,
      data: { thread_id: input.thread.id, title: input.thread.title, excerpt, new_thread: input.isNew },
    })),
  ]);
}

/** Start a discussion about the deck, or about one of its cards. */
export async function createThread(
  service: SupabaseClient,
  input: { publicationId: string; authorId: string; title: string; body: string; sourceCardId?: string | null },
): Promise<Thread> {
  const title = clean(input.title, 200);
  const body = clean(input.body, 4000);
  if (!title || !body) throw new Error("Write a title and a first message");
  if (input.sourceCardId) {
    const { data: card } = await service
      .from("publication_cards")
      .select("id")
      .eq("publication_id", input.publicationId)
      .eq("source_card_id", input.sourceCardId)
      .maybeSingle();
    if (!card) throw new Error("That card isn't in the deck");
  }
  const now = new Date().toISOString();
  const { data: thread, error } = await service
    .from("deck_threads")
    .insert({
      publication_id: input.publicationId,
      source_card_id: input.sourceCardId ?? null,
      author_id: input.authorId,
      title,
      last_activity_at: now,
    })
    .select("*")
    .single();
  if (error || !thread) throw new Error(error?.message ?? "Could not start the discussion");
  const { error: commentError } = await service
    .from("deck_thread_comments")
    .insert({ thread_id: thread.id, author_id: input.authorId, body });
  if (commentError) {
    await service.from("deck_threads").delete().eq("id", thread.id);
    throw new Error(commentError.message);
  }
  await notifyComment(service, { thread: thread as Thread, actorId: input.authorId, body, isNew: true });
  return thread as Thread;
}

export async function addComment(
  service: SupabaseClient,
  input: { threadId: string; authorId: string; body: string },
): Promise<ThreadComment> {
  const body = clean(input.body, 4000);
  if (!body) throw new Error("Write something first");
  const { data: thread } = await service.from("deck_threads").select("*").eq("id", input.threadId).maybeSingle();
  if (!thread) throw new Error("Discussion not found");
  const { data: comment, error } = await service
    .from("deck_thread_comments")
    .insert({ thread_id: input.threadId, author_id: input.authorId, body })
    .select("id, author_id, body, created_at, edited_at")
    .single();
  if (error || !comment) throw new Error(error?.message ?? "Could not post the reply");
  await service
    .from("deck_threads")
    .update({
      reply_count: ((thread.reply_count as number) ?? 0) + 1,
      last_activity_at: new Date().toISOString(),
      // A reply opens a resolved discussion again.
      status: "open",
      resolved_by: null,
      resolved_at: null,
    })
    .eq("id", input.threadId);
  await notifyComment(service, { thread: thread as Thread, actorId: input.authorId, body, isNew: false });
  return comment as ThreadComment;
}

/** Resolve or reopen a discussion: its author or a maintainer. */
export async function setThreadStatus(
  service: SupabaseClient,
  input: { threadId: string; actorId: string; maintainer: boolean; status: "open" | "resolved"; suggestionId?: string | null },
): Promise<void> {
  const { data: thread } = await service.from("deck_threads").select("author_id").eq("id", input.threadId).maybeSingle();
  if (!thread) throw new Error("Discussion not found");
  if (!input.maintainer && thread.author_id !== input.actorId) {
    throw new Error("Only its author or a maintainer can do that");
  }
  const values: Record<string, unknown> =
    input.status === "resolved"
      ? { status: "resolved", resolved_by: input.actorId, resolved_at: new Date().toISOString() }
      : { status: "open", resolved_by: null, resolved_at: null };
  if (input.suggestionId !== undefined) values.suggestion_id = input.suggestionId;
  const { error } = await service.from("deck_threads").update(values).eq("id", input.threadId);
  if (error) throw new Error(error.message);
}

export async function listThreads(
  service: SupabaseClient,
  publicationId: string,
  filter: { status?: "open" | "resolved"; sourceCardId?: string; limit?: number } = {},
): Promise<Array<Thread & { card: PublicationCardContent | null }>> {
  let query = service.from("deck_threads").select("*").eq("publication_id", publicationId);
  if (filter.status) query = query.eq("status", filter.status);
  if (filter.sourceCardId) query = query.eq("source_card_id", filter.sourceCardId);
  const { data, error } = await query.order("last_activity_at", { ascending: false }).limit(filter.limit ?? 100);
  if (error) throw new Error(error.message);
  const threads = (data ?? []) as Thread[];
  const cardIds = [...new Set(threads.map((t) => t.source_card_id).filter((id): id is string => !!id))];
  const cards = new Map<string, PublicationCardContent>();
  if (cardIds.length > 0) {
    const { data: rows } = await service
      .from("publication_cards")
      .select(`source_card_id, ${PUBLICATION_CARD_COLUMNS}`)
      .eq("publication_id", publicationId)
      .in("source_card_id", cardIds);
    for (const row of (rows ?? []) as Array<Record<string, unknown>>) {
      cards.set(row.source_card_id as string, cardFields(row as unknown as PublicationCardContent));
    }
  }
  return threads.map((thread) => ({
    ...thread,
    card: thread.source_card_id ? (cards.get(thread.source_card_id) ?? null) : null,
  }));
}

export async function loadComments(service: SupabaseClient, threadId: string): Promise<ThreadComment[]> {
  const { data, error } = await service
    .from("deck_thread_comments")
    .select("id, author_id, body, created_at, edited_at")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as ThreadComment[];
}
