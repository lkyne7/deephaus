import { NextResponse, after } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { revertChange } from "@/lib/community/history";
import { canMaintain } from "@/lib/community/roles";
import { syncFollowersOfPublication } from "@/lib/community/subscribe";

/** Undo a change, as a new change. Maintainers only. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; changeId: string }> },
) {
  const { id, changeId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;
  if (!canMaintain(access.role)) return forbidden();

  try {
    const result = await revertChange(service, { publicationId, changeId, actorId: userId });
    after(() => syncFollowersOfPublication(service, publicationId).then(() => undefined));
    return NextResponse.json({ changes: result.changes, changeId: result.changeId });
  } catch (error) {
    return failed(error, "Could not undo the change");
  }
}, "POST /api/shared/[id]/changes/[changeId]/revert");
