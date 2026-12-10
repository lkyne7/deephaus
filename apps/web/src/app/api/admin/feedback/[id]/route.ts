import { isFeedbackStatus, type FeedbackStatus } from "@deephaus/shared";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { auditUnavailable, isUuid, recordAdminAction, requireAdmin } from "@/lib/admin/access";
import { loadPublisherNames } from "@/lib/community/authors";
import { notify } from "@/lib/community/notifications";
import { addVote, feedbackNotice, signScreenshots } from "@/lib/feedback/server";

type RouteContext = { params: Promise<{ id: string }> };

/**
 *   GET /api/admin/feedback/{id}
 *
 * One report with its sender's email and links to its screenshots.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data, error } = await service
    .from("feedback_items")
    .select(
      "id, user_id, kind, message, status, reply, replied_at, idea_id, surface, context, screenshots, created_at, idea:feature_ideas(id, title)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Could not load this report" }, { status: 503 });
  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const paths = data.screenshots as string[];
  const [links, names, account] = await Promise.all([
    signScreenshots(service, paths),
    loadPublisherNames([data.user_id as string]),
    service.auth.admin.getUserById(data.user_id as string).catch(() => null),
  ]);
  return NextResponse.json({
    item: {
      ...data,
      screenshots: paths.map((path) => links.get(path)).filter(Boolean),
      username: names.get(data.user_id as string) ?? null,
      email: account?.data.user?.email ?? null,
    },
  });
}

const bodySchema = z
  .object({
    status: z.custom<FeedbackStatus>(isFeedbackStatus).optional(),
    reply: z.string().trim().max(4000).optional(),
    idea_id: z.string().uuid().nullable().optional(),
  })
  .refine((body) => body.status !== undefined || body.reply !== undefined || body.idea_id !== undefined);

/**
 *   PATCH /api/admin/feedback/{id}   { status?, reply?, idea_id? }
 *
 * Moves a report along, answers it, or makes it part of a public idea, which
 * then sets its status. The sender is told in their inbox.
 */
export async function PATCH(request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const body = parsed.data;

  const { data: item, error: readError } = await service
    .from("feedback_items")
    .select("id, user_id, kind, message, status, reply, idea_id")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not load this report" }, { status: 503 });
  if (!item) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const ideaId = body.idea_id === undefined ? (item.idea_id as string | null) : body.idea_id;
  if (body.status !== undefined && ideaId) {
    return NextResponse.json({ error: "Its status follows the idea it's part of." }, { status: 400 });
  }
  let status = body.status ?? (item.status as FeedbackStatus);
  if (body.idea_id) {
    const { data: idea, error } = await service
      .from("feature_ideas")
      .select("status")
      .eq("id", body.idea_id)
      .maybeSingle();
    if (error) return NextResponse.json({ error: "Could not load this idea" }, { status: 503 });
    if (!idea) return NextResponse.json({ error: "That idea no longer exists." }, { status: 404 });
    status = idea.status as FeedbackStatus;
  }
  const reply = body.reply === undefined ? (item.reply as string | null) : body.reply || null;
  const replied = reply !== item.reply;
  const moved = status !== item.status;

  if (!(await recordAdminAction(service, admin.id, "update_feedback", { type: "feedback", id }, {
    kind: item.kind,
    ...(moved ? { status } : {}),
    ...(replied ? { replied: reply !== null } : {}),
    ...(ideaId !== item.idea_id ? { idea_id: ideaId } : {}),
  }))) {
    return auditUnavailable();
  }

  const now = new Date().toISOString();
  const { error } = await service
    .from("feedback_items")
    .update({
      status,
      idea_id: ideaId,
      updated_at: now,
      ...(replied ? { reply, replied_at: reply ? now : null } : {}),
    })
    .eq("id", id);
  if (error) return NextResponse.json({ error: "Could not save this" }, { status: 503 });

  // Asking for something counts as a vote for it.
  if (body.idea_id) await addVote(service, body.idea_id, item.user_id as string);

  const note = replied && reply ? reply : undefined;
  if (note || (moved && status !== "open")) {
    const told = { id, user_id: item.user_id, kind: item.kind, message: item.message };
    after(() => notify(service, [feedbackNotice(told, { status, note })]));
  }
  return NextResponse.json({ ok: true });
}
