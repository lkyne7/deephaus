import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { forbidden, sharedDeckContext } from "@/lib/community/api";
import { checkSuggestionWithAi } from "@/lib/community/ai-help";
import { canMaintain } from "@/lib/community/roles";
import { aiCreditsExhaustedResponse, isAiCreditsExhaustedError } from "@/lib/credits/service";

/** Check a suggestion with AI: one credit from the maintainer who asks, free once checked. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; suggestionId: string }> },
) {
  const { id, suggestionId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  if (!canMaintain(context.access.role)) return forbidden();
  try {
    const result = await checkSuggestionWithAi(context.service, {
      publicationId: context.publicationId,
      suggestionId,
      userId: context.userId,
      idempotency: request.headers.get("idempotency-key"),
    });
    return NextResponse.json(result);
  } catch (error) {
    if (isAiCreditsExhaustedError(error)) return aiCreditsExhaustedResponse(error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not check it" }, { status: 502 });
  }
}, "POST /api/shared/[id]/suggestions/[suggestionId]/check");
