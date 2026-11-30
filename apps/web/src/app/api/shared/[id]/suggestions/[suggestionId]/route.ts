import { NextResponse, after } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, forbidden, sharedDeckContext } from "@/lib/community/api";
import { canMaintain } from "@/lib/community/roles";
import { syncFollowersOfPublication } from "@/lib/community/subscribe";
import {
  acceptSuggestion,
  resolveSuggestion,
  resubmitSuggestion,
  withdrawSuggestion,
} from "@/lib/community/suggestions";
import type { PublicationCardContent } from "@/lib/community/types";

const card = z.object({
  type: z.enum(["basic", "cloze", "image-occlusion"]),
  front: z.string().max(20000).nullable(),
  back: z.string().max(20000).nullable(),
  cloze_text: z.string().max(20000).nullable(),
  extra: z.string().max(20000).nullable(),
  occlusion_data: z.unknown().optional(),
  tags: z.array(z.string().max(200)).max(100),
  sort_order: z.number().int(),
});

const actionSchema = z.object({
  action: z.enum(["accept", "reject", "request_changes", "withdraw", "resubmit"]),
  note: z.string().max(1000).nullable().optional(),
  /** "Edit, then accept": the maintainer's version of an item's card, by item id. */
  edited: z.record(z.string().uuid(), card).optional(),
});

/** Review a suggestion (maintainers), or withdraw or resubmit it (its author). */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; suggestionId: string }> },
) {
  const { id, suggestionId } = await params;
  const { context, response } = await sharedDeckContext(Promise.resolve({ id }), request);
  if (response) return response;
  const { service, publicationId, access, userId } = context;

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const { action, note, edited } = parsed.data;

  const { data: suggestion } = await service
    .from("deck_suggestions")
    .select("id, publication_id, author_id")
    .eq("id", suggestionId)
    .maybeSingle();
  if (!suggestion || suggestion.publication_id !== publicationId) {
    return NextResponse.json({ error: "Suggestion not found" }, { status: 404 });
  }

  try {
    if (action === "withdraw") {
      await withdrawSuggestion(service, suggestionId, userId);
    } else if (action === "resubmit") {
      if (!access.subscription) return forbidden("Your copy of this deck is gone");
      await resubmitSuggestion(service, { suggestionId, userId, subscription: access.subscription });
    } else {
      if (!canMaintain(access.role)) return forbidden();
      if (action === "accept") {
        await acceptSuggestion(service, {
          suggestionId,
          actorId: userId,
          note,
          edited: edited as Record<string, PublicationCardContent> | undefined,
        });
        after(() => syncFollowersOfPublication(service, publicationId).then(() => undefined));
      } else {
        await resolveSuggestion(service, { suggestionId, actorId: userId, action, note });
      }
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed(error, "Could not update the suggestion");
  }
}, "POST /api/shared/[id]/suggestions/[suggestionId]");
