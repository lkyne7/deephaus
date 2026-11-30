import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { sharedDeckContext } from "@/lib/community/api";
import { loadPendingEdits } from "@/lib/community/suggestions";

/** The shared cards the viewer changed in their copy and hasn't suggested yet. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;
  if (!access.subscription) return NextResponse.json({ edits: [] });
  const edits = await loadPendingEdits(service, publicationId, userId, access.subscription);
  return NextResponse.json({ edits });
}, "GET /api/shared/[id]/pending");
