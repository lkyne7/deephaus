import { ideaTakesVotes, isFeedbackStatus } from "@deephaus/shared";
import { NextResponse } from "next/server";
import { isUuid } from "@/lib/admin/access";
import { requireUser } from "@/lib/auth";
import { addVote } from "@/lib/feedback/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { createServiceClient } from "@/lib/supabase/server";

type RouteContext = { params: Promise<{ id: string }> };

/** PUT adds the viewer's vote for an idea, DELETE takes it back. Both can be repeated. */
async function setVote(context: RouteContext, wanted: boolean) {
  const { user, response } = await requireUser();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const service = createServiceClient();
  const failed = () => NextResponse.json({ error: "Couldn't save your vote. Please try again." }, { status: 503 });
  const { data: idea, error: readError } = await service
    .from("feature_ideas")
    .select("status")
    .eq("id", id)
    .maybeSingle();
  if (readError) return failed();
  if (!idea) return NextResponse.json({ error: "This idea is no longer listed." }, { status: 404 });
  if (!isFeedbackStatus(idea.status) || !ideaTakesVotes(idea.status)) {
    return NextResponse.json({ error: "Voting has ended for this idea." }, { status: 409 });
  }

  const { error } = wanted
    ? await addVote(service, id, user!.id)
    : await service.from("feature_votes").delete().eq("idea_id", id).eq("user_id", user!.id);
  return error ? failed() : NextResponse.json({ voted: wanted });
}

export const PUT = withApiTiming(
  (_request: Request, context: RouteContext) => setVote(context, true),
  "PUT /api/feedback/ideas/[id]/vote",
);
export const DELETE = withApiTiming(
  (_request: Request, context: RouteContext) => setVote(context, false),
  "DELETE /api/feedback/ideas/[id]/vote",
);
