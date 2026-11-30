import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { sharedDeckContext } from "@/lib/community/api";
import { listChanges } from "@/lib/community/history";
import { loadUsernames } from "@/lib/community/members";

/** The deck's history, newest first. `?before=<version>` pages back. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const { service, publicationId } = context;

  const before = Number(new URL(request.url).searchParams.get("before")) || undefined;
  const changes = await listChanges(service, publicationId, { before, limit: 30 });
  const names = await loadUsernames(service, changes.flatMap((c) => [c.author_id ?? "", c.accepted_by ?? ""]));
  return NextResponse.json({
    changes: changes.map((change) => ({
      ...change,
      author: change.author_id ? (names.get(change.author_id) ?? null) : null,
      accepted_by_name: change.accepted_by ? (names.get(change.accepted_by) ?? null) : null,
    })),
  });
}, "GET /api/shared/[id]/changes");
