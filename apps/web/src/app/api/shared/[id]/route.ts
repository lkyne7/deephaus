import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { sharedDeckContext } from "@/lib/community/api";
import { listChanges } from "@/lib/community/history";
import { listMembers, loadUsernames } from "@/lib/community/members";
import { canMaintain } from "@/lib/community/roles";
import { listSuggestions, loadPendingEdits } from "@/lib/community/suggestions";

/** A shared deck's overview: the listing, the viewer's role, its people and what's new. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;

  const [{ data: publication }, members, changes] = await Promise.all([
    service
      .from("deck_publications")
      .select(
        "id, publisher_id, source_project_id, title, description, subject, version, card_count, subscriber_count, avg_rating, rating_count, published_at, content_updated_at",
      )
      .eq("id", publicationId)
      .single(),
    listMembers(service, publicationId, access.role),
    listChanges(service, publicationId, { limit: 5 }),
  ]);

  const maintainer = canMaintain(access.role);
  const [pending, open, mine] = await Promise.all([
    access.subscription ? loadPendingEdits(service, publicationId, userId, access.subscription) : Promise.resolve([]),
    maintainer ? listSuggestions(service, publicationId, { statuses: ["open"], limit: 100 }) : Promise.resolve([]),
    listSuggestions(service, publicationId, { authorId: userId, limit: 100 }),
  ]);

  const names = await loadUsernames(service, [
    ...changes.map((c) => c.author_id ?? ""),
    ...changes.map((c) => c.accepted_by ?? ""),
  ]);

  return NextResponse.json({
    publication,
    access: {
      userId,
      role: access.role,
      invited: access.invited,
      localProjectId: access.subscription?.local_project_id ?? (access.role === "owner" ? publication?.source_project_id : null),
      following: access.subscription?.sync_mode === "follow",
    },
    members,
    changes: changes.map((change) => ({
      ...change,
      author: change.author_id ? (names.get(change.author_id) ?? null) : null,
      accepted_by_name: change.accepted_by ? (names.get(change.accepted_by) ?? null) : null,
    })),
    counts: {
      pending: pending.length,
      openSuggestions: open.length,
      mineOpen: mine.filter((s) => s.status === "open" || s.status === "changes_requested").length,
      mineAccepted: mine.filter((s) => s.status === "accepted").length,
    },
  });
}, "GET /api/shared/[id]");
