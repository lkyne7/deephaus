import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { canMaintain } from "@/lib/community/roles";
import { loadShareSettings, resetDeckLink, updateShareSettings, VISIBILITIES } from "@/lib/community/sharing";

/** Who can find the deck and whether maintainers' changes need a second maintainer. The link for maintainers. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const settings = await loadShareSettings(context.service, context.publicationId, canMaintain(context.access.role));
  return NextResponse.json(settings);
}, "GET /api/shared/[id]/settings");

const patchSchema = z.object({
  visibility: z.enum(VISIBILITIES).optional(),
  require_review: z.boolean().optional(),
});

/** Change the deck's sharing. Its owner only. */
export const PATCH = withApiTiming(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (context.access.role !== "owner") return forbidden("Only the deck's owner can change who sees it");
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const settings = await updateShareSettings(context.service, {
      publicationId: context.publicationId,
      publisherId: context.userId,
      visibility: parsed.data.visibility,
      requireReview: parsed.data.require_review,
    });
    return NextResponse.json(settings);
  } catch (error) {
    return failed(error, "Could not change the sharing");
  }
}, "PATCH /api/shared/[id]/settings");

/** A new link; the old one stops working. Owner and maintainers. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  try {
    const token = await resetDeckLink(context.service, context.publicationId);
    return NextResponse.json({ link_token: token });
  } catch (error) {
    return failed(error, "Could not make a new link");
  }
}, "POST /api/shared/[id]/settings");
