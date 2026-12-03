import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { recordReplyFeedback } from "@/lib/generation-style/service";
import { MAX_FEEDBACK_COMMENT_CHARS, REPLY_FEEDBACK_REASON_VALUES } from "@/lib/create-agent/feedback";

/**
 * POST /api/projects/:id/agent/feedback
 * ---------------------------------------------------------------------
 * A thumbs up or down on one of the Create assistant's replies (rating null
 * takes it back). Kept as adaptive-generation evidence, so later cards for
 * this person lean towards what they rated well and away from what they
 * didn't. Responds { recorded: false } when adaptive generation is off.
 */

const bodySchema = z.object({
  feedbackId: z.string().uuid(),
  rating: z.enum(["up", "down"]).nullable(),
  reasons: z.array(z.enum(REPLY_FEEDBACK_REASON_VALUES)).max(REPLY_FEEDBACK_REASON_VALUES.length).optional(),
  comment: z.string().max(MAX_FEEDBACK_COMMENT_CHARS).optional(),
  request: z.string().max(4000).optional(),
  reply: z.string().max(8000).optional(),
  cardIds: z.array(z.string().uuid()).max(200).optional(),
});

export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid feedback" }, { status: 400 });
  }

  const { id: projectId } = await params;
  const supabase = await createClient();
  const { data: deck } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("user_id", user!.id)
    .maybeSingle();
  if (!deck) return NextResponse.json({ error: "Deck not found" }, { status: 404 });

  try {
    const recorded = await recordReplyFeedback(supabase, { userId: user!.id, projectId, ...body });
    return NextResponse.json({ recorded });
  } catch (error) {
    console.error("[POST /api/projects/[id]/agent/feedback]", error);
    return NextResponse.json({ error: "Couldn't save your feedback." }, { status: 500 });
  }
}, "POST /api/projects/[id]/agent/feedback");
