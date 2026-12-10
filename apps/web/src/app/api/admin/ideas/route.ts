import { MAX_IDEA_DESCRIPTION_CHARS, MAX_IDEA_TITLE_CHARS } from "@deephaus/shared";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auditUnavailable, recordAdminAction, requireAdmin } from "@/lib/admin/access";
import { fetchAllRows } from "@/lib/community/db";
import { addVote, loadIdeas } from "@/lib/feedback/server";

/**
 *   GET /api/admin/ideas
 *
 * The public ideas, with how many requests are part of each.
 */
export async function GET() {
  const { user, service, response } = await requireAdmin();
  if (response) return response;
  try {
    const [ideas, linked] = await Promise.all([
      loadIdeas(service, user.id),
      fetchAllRows<{ idea_id: string }>((from, to) =>
        service.from("feedback_items").select("idea_id").not("idea_id", "is", null).order("id").range(from, to),
      ),
    ]);
    const requests = new Map<string, number>();
    for (const { idea_id } of linked) requests.set(idea_id, (requests.get(idea_id) ?? 0) + 1);
    return NextResponse.json({ ideas: ideas.map((idea) => ({ ...idea, requests: requests.get(idea.id) ?? 0 })) });
  } catch {
    return NextResponse.json({ error: "Could not load ideas" }, { status: 503 });
  }
}

const bodySchema = z.object({
  title: z.string().trim().min(1).max(MAX_IDEA_TITLE_CHARS),
  description: z.string().trim().max(MAX_IDEA_DESCRIPTION_CHARS).optional(),
  feedback_id: z.string().uuid().optional(),
});

/**
 *   POST /api/admin/ideas   { title, description?, feedback_id? }
 *
 * Publishes an idea for everyone to vote on. `feedback_id` is the request it
 * came from, whose sender gets the first vote.
 */
export async function POST(request: Request) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Give the idea a title." }, { status: 400 });
  const { title, description, feedback_id: feedbackId } = parsed.data;

  let sender: string | null = null;
  if (feedbackId) {
    const { data, error } = await service
      .from("feedback_items")
      .select("user_id, idea_id")
      .eq("id", feedbackId)
      .maybeSingle();
    if (error) return NextResponse.json({ error: "Could not load this request" }, { status: 503 });
    if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (data.idea_id) return NextResponse.json({ error: "This is part of an idea already." }, { status: 409 });
    sender = data.user_id as string;
  }

  const id = crypto.randomUUID();
  if (!(await recordAdminAction(service, admin.id, "publish_idea", { type: "idea", id }, { title }))) {
    return auditUnavailable();
  }
  const failed = () => NextResponse.json({ error: "Could not publish this idea" }, { status: 503 });
  const { error } = await service
    .from("feature_ideas")
    .insert({ id, title, description: description || null, created_by: admin.id });
  if (error) return failed();
  if (feedbackId && sender) {
    const { error: linkError } = await service
      .from("feedback_items")
      .update({ idea_id: id, status: "open", updated_at: new Date().toISOString() })
      .eq("id", feedbackId);
    if (linkError) {
      await service.from("feature_ideas").delete().eq("id", id);
      return failed();
    }
    await addVote(service, id, sender);
  }
  return NextResponse.json({ id }, { status: 201 });
}
