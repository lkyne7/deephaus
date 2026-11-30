import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { sharedDeckContext } from "@/lib/community/api";
import { loadChangeCards } from "@/lib/community/history";

/** Every card one change touched, before and after. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; changeId: string }> },
) {
  const { id, changeId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  const cards = await loadChangeCards(context.service, context.publicationId, changeId);
  return NextResponse.json({ cards });
}, "GET /api/shared/[id]/changes/[changeId]");
