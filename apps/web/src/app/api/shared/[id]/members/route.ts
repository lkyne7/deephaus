import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { answerInvitation, inviteMaintainer, listMembers, removeMember } from "@/lib/community/members";
import { canMaintain } from "@/lib/community/roles";

export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const members = await listMembers(context.service, context.publicationId, context.access.role);
  return NextResponse.json({ members });
}, "GET /api/shared/[id]/members");

const inviteSchema = z.object({
  username: z.string().trim().min(1).max(60),
  role: z.enum(["maintainer", "learner"]).optional(),
});

/** Invite someone, by username, to maintain the deck or to learn from it. Owner and maintainers only. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  const parsed = inviteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a username" }, { status: 400 });
  try {
    const invited = await inviteMaintainer(context.service, {
      publicationId: context.publicationId,
      actorId: context.userId,
      username: parsed.data.username,
      role: parsed.data.role,
    });
    return NextResponse.json(invited, { status: 201 });
  } catch (error) {
    return failed(error, "Could not send the invitation");
  }
}, "POST /api/shared/[id]/members");

const answerSchema = z.object({ accept: z.boolean() });

/** Accept or decline the viewer's own invitation. */
export const PATCH = withApiTiming(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const parsed = answerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    await answerInvitation(context.service, {
      publicationId: context.publicationId,
      userId: context.userId,
      accept: parsed.data.accept,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed(error, "Could not answer the invitation");
  }
}, "PATCH /api/shared/[id]/members");

/** Remove a maintainer (owner), or step down (a maintainer). `?user=<id>`. */
export const DELETE = withApiTiming(async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const userId = new URL(request.url).searchParams.get("user");
  if (!userId) return NextResponse.json({ error: "user required" }, { status: 400 });
  try {
    await removeMember(context.service, {
      publicationId: context.publicationId,
      actorId: context.userId,
      actorRole: context.access.role,
      userId,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed(error, "Could not remove them");
  }
}, "DELETE /api/shared/[id]/members");
