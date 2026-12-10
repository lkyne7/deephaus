import {
  isFeedbackStatus,
  MAX_IDEA_DESCRIPTION_CHARS,
  MAX_IDEA_TITLE_CHARS,
  type FeedbackKind,
  type FeedbackStatus,
} from "@deephaus/shared";
import { after, NextResponse } from "next/server";
import { z } from "zod";
import { auditUnavailable, isUuid, recordAdminAction, requireAdmin } from "@/lib/admin/access";
import { announceIdea } from "@/lib/feedback/server";

type RouteContext = { params: Promise<{ id: string }> };

const bodySchema = z
  .object({
    title: z.string().trim().min(1).max(MAX_IDEA_TITLE_CHARS).optional(),
    description: z.string().trim().max(MAX_IDEA_DESCRIPTION_CHARS).optional(),
    status: z.custom<FeedbackStatus>(isFeedbackStatus).optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined));

/**
 *   PATCH /api/admin/ideas/{id}   { title?, description?, status? }
 *
 * A new status carries over to every request that is part of the idea, and
 * their senders are told. Once it's done, so is everyone who voted for it.
 */
export async function PATCH(request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Give the idea a title." }, { status: 400 });
  const body = parsed.data;

  const { data: idea, error: readError } = await service
    .from("feature_ideas")
    .select("id, title, status")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not load this idea" }, { status: 503 });
  if (!idea) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const title = body.title ?? (idea.title as string);
  const status = body.status ?? (idea.status as FeedbackStatus);
  const moved = status !== idea.status;
  if (!(await recordAdminAction(service, admin.id, "update_idea", { type: "idea", id }, {
    title,
    ...(moved ? { status } : {}),
  }))) {
    return auditUnavailable();
  }

  const now = new Date().toISOString();
  const failed = () => NextResponse.json({ error: "Could not save this idea" }, { status: 503 });
  // The requests first: if the second write fails, saving again still finds
  // the idea unmoved and repeats both.
  let requests: Array<{ id: string; user_id: string; kind: FeedbackKind; message: string }> = [];
  if (moved) {
    const { data, error } = await service
      .from("feedback_items")
      .update({ status, updated_at: now })
      .eq("idea_id", id)
      .select("id, user_id, kind, message");
    if (error) return failed();
    requests = (data ?? []) as typeof requests;
  }
  const { error } = await service
    .from("feature_ideas")
    .update({
      title,
      status,
      updated_at: now,
      ...(body.description !== undefined ? { description: body.description || null } : {}),
    })
    .eq("id", id);
  if (error) return failed();

  if (moved) {
    after(() =>
      announceIdea(service, { id, title, status }, requests).catch((cause) => {
        console.error("[feedback] could not announce an idea", cause instanceof Error ? cause.message : cause);
      }),
    );
  }
  return NextResponse.json({ ok: true });
}

/**
 *   DELETE /api/admin/ideas/{id}
 *
 * Takes an idea off the list, with its votes. The requests that were part of
 * it stay, with the status they had.
 */
export async function DELETE(_request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { data: idea, error: readError } = await service
    .from("feature_ideas")
    .select("title")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not load this idea" }, { status: 503 });
  if (!idea) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!(await recordAdminAction(service, admin.id, "delete_idea", { type: "idea", id }, { title: idea.title }))) {
    return auditUnavailable();
  }
  const { error } = await service.from("feature_ideas").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "Could not delete this idea" }, { status: 503 });
  return NextResponse.json({ ok: true });
}
