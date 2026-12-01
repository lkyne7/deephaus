import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { chunk } from "@/lib/community/db";
import { loadUsernames } from "@/lib/community/members";
import { loadInbox } from "@/lib/community/notifications";
import { createServiceClient } from "@/lib/supabase/server";

/** The viewer's inbox, newest first, with the names and titles it mentions. */
export const GET = withApiTiming(async function GET(request: Request) {
  const { user, supabase, response } = await requireUser();
  if (response) return response;

  const countOnly = new URL(request.url).searchParams.get("count") === "1";
  const { items, unread } = await loadInbox(supabase, user!.id, countOnly ? 1 : 50);
  if (countOnly) return NextResponse.json({ unread });

  const service = createServiceClient();
  const publicationIds = [...new Set(items.map((item) => item.publication_id).filter((id): id is string => !!id))];
  const suggestionIds = [...new Set(items.map((item) => item.suggestion_id).filter((id): id is string => !!id))];
  const titles = new Map<string, string>();
  for (const batch of chunk(publicationIds, 100)) {
    const { data } = await service.from("deck_publications").select("id, title").in("id", batch);
    for (const row of data ?? []) titles.set(row.id as string, row.title as string);
  }
  const suggestionLines = new Map<string, { note: string | null; count: number; status: string; first: string | null }>();
  for (const batch of chunk(suggestionIds, 100)) {
    const [{ data: suggestions }, { data: items }] = await Promise.all([
      service.from("deck_suggestions").select("id, note, status").in("id", batch),
      service
        .from("deck_suggestion_items")
        .select("suggestion_id, op, reason, proposed, base, sort_order")
        .in("suggestion_id", batch)
        .order("sort_order", { ascending: true }),
    ]);
    for (const suggestion of suggestions ?? []) {
      const own = (items ?? []).filter((item) => item.suggestion_id === suggestion.id);
      const firstCard = own[0] ? ((own[0].proposed ?? own[0].base) as { front?: string; cloze_text?: string } | null) : null;
      suggestionLines.set(suggestion.id as string, {
        note: (suggestion.note as string | null) ?? (own.find((item) => item.reason)?.reason as string | null) ?? null,
        count: own.length,
        status: suggestion.status as string,
        first: firstCard?.front ?? firstCard?.cloze_text ?? null,
      });
    }
  }
  // Which invitations still wait for an answer: an answered one offers no Accept or Decline.
  const invitedTo = new Set<string>();
  const inviteDecks = [
    ...new Set(items.filter((item) => item.kind === "member_invited").map((item) => item.publication_id ?? "")),
  ].filter(Boolean);
  for (const batch of chunk(inviteDecks, 100)) {
    const { data } = await service
      .from("deck_members")
      .select("publication_id")
      .eq("user_id", user!.id)
      .eq("status", "invited")
      .in("publication_id", batch);
    for (const row of data ?? []) invitedTo.add(row.publication_id as string);
  }
  const names = await loadUsernames(service, items.map((item) => item.actor_id ?? ""));

  return NextResponse.json({
    unread,
    items: items.map((item) => ({
      ...item,
      deck_title: item.publication_id ? (titles.get(item.publication_id) ?? null) : null,
      actor: item.actor_id ? (names.get(item.actor_id) ?? null) : null,
      suggestion: item.suggestion_id ? (suggestionLines.get(item.suggestion_id) ?? null) : null,
      ...(item.kind === "member_invited"
        ? { invitation_open: !!item.publication_id && invitedTo.has(item.publication_id) }
        : {}),
    })),
  });
}, "GET /api/notifications");
