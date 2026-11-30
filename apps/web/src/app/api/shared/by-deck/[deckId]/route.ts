import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { canMaintain, deckAccess } from "@/lib/community/roles";
import { loadPendingEdits } from "@/lib/community/suggestions";
import { createServiceClient } from "@/lib/supabase/server";

/**
 * The shared deck behind one of the viewer's own decks: the listing they
 * published, or the one their copy follows. For the deck pane's Changes line.
 * `{ publicationId: null }` when the deck isn't shared.
 */
export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ deckId: string }> },
) {
  const { user, supabase, response } = await requireUser();
  if (response) return response;
  const { deckId } = await params;

  const [{ data: published }, { data: copy }] = await Promise.all([
    supabase.from("deck_publications").select("id").eq("source_project_id", deckId).eq("publisher_id", user!.id).maybeSingle(),
    supabase
      .from("deck_subscriptions")
      .select("publication_id")
      .eq("local_project_id", deckId)
      .eq("subscriber_id", user!.id)
      .maybeSingle(),
  ]);
  const publicationId = (published?.id ?? copy?.publication_id ?? null) as string | null;
  if (!publicationId) return NextResponse.json({ publicationId: null });

  const service = createServiceClient();
  const access = await deckAccess(service, publicationId, user!.id);
  const pending =
    copy && access.subscription ? await loadPendingEdits(service, publicationId, user!.id, access.subscription) : [];
  return NextResponse.json({
    publicationId,
    role: access.role,
    isSource: Boolean(published),
    canPublish: canMaintain(access.role),
    pending: pending.length,
  });
}, "GET /api/shared/by-deck/[deckId]");
