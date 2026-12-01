import { NextResponse, after } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { loadUsernames } from "@/lib/community/members";
import { canMaintain, canSuggest } from "@/lib/community/roles";
import { syncFollowersOfPublication } from "@/lib/community/subscribe";
import {
  createSuggestion,
  currentAiCheck,
  listSuggestions,
  SUGGESTION_KINDS,
  type SuggestionStatus,
} from "@/lib/community/suggestions";

const FILTERS: Record<string, SuggestionStatus[]> = {
  open: ["open"],
  returned: ["changes_requested"],
  closed: ["accepted", "rejected", "withdrawn"],
  all: [],
};

/**
 * Suggestions for the deck. Maintainers see everyone's; anyone else sees their
 * own. `?status=open|returned|closed|all`, `?mine=1` for the viewer's only.
 */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;

  const url = new URL(request.url);
  const statuses = FILTERS[url.searchParams.get("status") ?? "open"] ?? FILTERS.open;
  const mine = url.searchParams.get("mine") === "1" || !canMaintain(access.role);
  const suggestions = await listSuggestions(service, publicationId, {
    statuses,
    authorId: mine ? userId : undefined,
  });
  const names = await loadUsernames(
    service,
    suggestions.flatMap((s) => [s.author_id ?? "", s.resolved_by ?? ""]),
  );
  return NextResponse.json({
    suggestions: suggestions.map(({ ai_check, ai_checked_at, ...s }) => ({
      ...s,
      // AI advice is for the maintainers.
      ...(canMaintain(access.role) ? currentAiCheck(ai_check, ai_checked_at, s.updated_at) : {}),
      author: s.author_id ? (names.get(s.author_id) ?? null) : null,
      resolved_by_name: s.resolved_by ? (names.get(s.resolved_by) ?? null) : null,
      mine: s.author_id === userId,
    })),
  });
}, "GET /api/shared/[id]/suggestions");

const createSchema = z.object({
  items: z
    .array(
      z.object({
        op: z.enum(["edit", "add", "remove"]),
        source_card_id: z.string().uuid().optional(),
        local_card_id: z.string().uuid().optional(),
        kind: z.enum(SUGGESTION_KINDS).optional(),
        reason: z.string().max(1000).nullable().optional(),
        source_url: z.string().max(500).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
  note: z.string().max(1000).nullable().optional(),
  /** A maintainer publishing their own edits rather than suggesting them. */
  publish: z.boolean().optional(),
});

/** Suggest changes from the viewer's copy, or, for a maintainer, publish them. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;

  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  if (!canSuggest(access)) return forbidden("Add this deck to suggest changes to it");
  if (parsed.data.publish && !canMaintain(access.role)) return forbidden();

  try {
    const result = await createSuggestion(service, {
      publicationId,
      userId,
      access,
      items: parsed.data.items,
      note: parsed.data.note,
      publish: parsed.data.publish,
    });
    if (result.changeId) after(() => syncFollowersOfPublication(service, publicationId).then(() => undefined));
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return failed(error, "Could not save the suggestion");
  }
}, "POST /api/shared/[id]/suggestions");
