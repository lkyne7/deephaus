import { NextResponse, after } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { publishFlagFix } from "@/lib/community/ai-help";
import { canMaintain } from "@/lib/community/roles";
import { syncFollowersOfPublication } from "@/lib/community/subscribe";
import type { PublicationCardContent } from "@/lib/community/types";

const schema = z.object({
  source_card_id: z.string().uuid(),
  card: z.object({
    type: z.enum(["basic", "cloze", "image-occlusion"]),
    front: z.string().max(20000).nullable(),
    back: z.string().max(20000).nullable(),
    cloze_text: z.string().max(20000).nullable(),
    extra: z.string().max(20000).nullable(),
    occlusion_data: z.unknown().optional(),
    tags: z.array(z.string().max(200)).max(100),
    sort_order: z.number().int(),
  }),
  summary: z.string().max(500).nullable().optional(),
});

/** Publish a maintainer's fix to a flagged card; its flags close and its flaggers hear. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  try {
    const result = await publishFlagFix(context.service, {
      publicationId: context.publicationId,
      sourceCardId: parsed.data.source_card_id,
      userId: context.userId,
      card: parsed.data.card as PublicationCardContent,
      summary: parsed.data.summary,
    });
    if (result.changeId) {
      after(() => syncFollowersOfPublication(context.service, context.publicationId).then(() => undefined));
    }
    return NextResponse.json({ changes: result.changes, changeId: result.changeId });
  } catch (error) {
    return failed(error, "Could not publish the fix");
  }
}, "POST /api/shared/[id]/flags/fix");
