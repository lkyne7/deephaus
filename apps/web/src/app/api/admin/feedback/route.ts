import { isFeedbackKind, isFeedbackStatus } from "@deephaus/shared";
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/access";
import { loadPublisherNames } from "@/lib/community/authors";

/**
 *   GET /api/admin/feedback?status=active|open|planned|in_progress|done|closed|all&kind=&q=
 *
 * What people sent, newest first. "active" is everything not done or closed.
 */
export async function GET(request: Request) {
  const { service, response } = await requireAdmin();
  if (response) return response;

  const params = new URL(request.url).searchParams;
  const status = params.get("status") ?? "active";
  const kind = params.get("kind");
  let items = service
    .from("feedback_items")
    .select("id, user_id, kind, message, status, replied_at, idea_id, surface, created_at", { count: "exact" })
    .order("created_at", { ascending: false })
    .limit(200);
  if (isFeedbackStatus(status)) items = items.eq("status", status);
  else if (status !== "all") items = items.in("status", ["open", "planned", "in_progress"]);
  if (isFeedbackKind(kind)) items = items.eq("kind", kind);
  // % and _ are wildcards in a search, and \ would escape the next character.
  const needle = (params.get("q") ?? "").trim().slice(0, 200).replace(/[%_\\]/g, (c) => `\\${c}`);
  if (needle) items = items.ilike("message", `%${needle}%`);

  const { data, error, count } = await items;
  if (error) return NextResponse.json({ error: "Could not load feedback" }, { status: 503 });
  const names = await loadPublisherNames((data ?? []).map((row) => row.user_id as string));
  return NextResponse.json({
    items: (data ?? []).map((row) => ({ ...row, username: names.get(row.user_id as string) ?? null })),
    total: count ?? data?.length ?? 0,
  });
}
