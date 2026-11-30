import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { listFlagGroups, resolveFlags } from "@/lib/community/flags";
import { canMaintain } from "@/lib/community/roles";

/** Open flags, grouped by card, most flagged first. Maintainers only. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  const groups = await listFlagGroups(context.service, context.publicationId);
  return NextResponse.json({ groups });
}, "GET /api/shared/[id]/flags");

const resolveSchema = z.object({ source_card_ids: z.array(z.string().uuid()).min(1).max(500) });

/** Close the open flags on some cards. Maintainers only. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  const parsed = resolveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    await resolveFlags(context.service, {
      publicationId: context.publicationId,
      sourceCardIds: parsed.data.source_card_ids,
      actorId: context.userId,
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed(error, "Could not close the flags");
  }
}, "POST /api/shared/[id]/flags");
