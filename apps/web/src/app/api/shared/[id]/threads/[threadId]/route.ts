import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, sharedDeckContext } from "@/lib/community/api";
import { addComment, loadComments, setThreadStatus } from "@/lib/community/discussions";
import { loadUsernames } from "@/lib/community/members";
import { canMaintain } from "@/lib/community/roles";

type Params = { params: Promise<{ id: string; threadId: string }> };

async function threadIn(context: { service: import("@supabase/supabase-js").SupabaseClient; publicationId: string }, threadId: string) {
  const { data } = await context.service.from("deck_threads").select("id, publication_id").eq("id", threadId).maybeSingle();
  return data && data.publication_id === context.publicationId;
}

/** A discussion's messages, oldest first. */
export const GET = withApiTiming(async function GET(request: Request, { params }: Params) {
  const { id, threadId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  if (!(await threadIn(context, threadId))) return NextResponse.json({ error: "Discussion not found" }, { status: 404 });
  const comments = await loadComments(context.service, threadId);
  const names = await loadUsernames(context.service, comments.map((c) => c.author_id ?? ""));
  return NextResponse.json({
    comments: comments.map((comment) => ({
      ...comment,
      author: comment.author_id ? (names.get(comment.author_id) ?? null) : null,
    })),
  });
}, "GET /api/shared/[id]/threads/[threadId]");

const replySchema = z.object({ body: z.string().trim().min(1).max(4000) });

/** Reply. Anyone who can see the deck. */
export const POST = withApiTiming(async function POST(request: Request, { params }: Params) {
  const { id, threadId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  if (!(await threadIn(context, threadId))) return NextResponse.json({ error: "Discussion not found" }, { status: 404 });
  const parsed = replySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Write something first" }, { status: 400 });
  try {
    const comment = await addComment(context.service, { threadId, authorId: context.userId, body: parsed.data.body });
    return NextResponse.json(comment, { status: 201 });
  } catch (error) {
    return failed(error, "Could not post the reply");
  }
}, "POST /api/shared/[id]/threads/[threadId]");

const statusSchema = z.object({
  status: z.enum(["open", "resolved"]),
  suggestion_id: z.string().uuid().nullable().optional(),
});

/** Resolve or reopen: its author or a maintainer. */
export const PATCH = withApiTiming(async function PATCH(request: Request, { params }: Params) {
  const { id, threadId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  if (!(await threadIn(context, threadId))) return NextResponse.json({ error: "Discussion not found" }, { status: 404 });
  const parsed = statusSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    await setThreadStatus(context.service, {
      threadId,
      actorId: context.userId,
      maintainer: canMaintain(context.access.role),
      status: parsed.data.status,
      suggestionId: parsed.data.suggestion_id,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed(error, "Could not update the discussion");
  }
}, "PATCH /api/shared/[id]/threads/[threadId]");
