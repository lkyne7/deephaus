import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { forbidden, sharedDeckContext } from "@/lib/community/api";
import { draftFixWithAi } from "@/lib/community/ai-help";
import { canMaintain } from "@/lib/community/roles";
import { aiCreditsExhaustedResponse, isAiCreditsExhaustedError } from "@/lib/credits/service";

const schema = z.object({ source_card_id: z.string().uuid() });

/** Draft a fix for a flagged card with AI: one credit from the maintainer who asks. Nothing is saved. */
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
    const draft = await draftFixWithAi(context.service, {
      publicationId: context.publicationId,
      sourceCardId: parsed.data.source_card_id,
      userId: context.userId,
      idempotency: request.headers.get("idempotency-key"),
    });
    return NextResponse.json(draft);
  } catch (error) {
    if (isAiCreditsExhaustedError(error)) return aiCreditsExhaustedResponse(error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not draft a fix" }, { status: 502 });
  }
}, "POST /api/shared/[id]/flags/draft");
