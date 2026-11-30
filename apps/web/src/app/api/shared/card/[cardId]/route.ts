import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { FLAG_REASONS, flagCard, sharedCardFor } from "@/lib/community/flags";
import { createServiceClient } from "@/lib/supabase/server";

type Params = { params: Promise<{ cardId: string }> };

/**
 * The shared deck behind one of the viewer's own cards, for Flag and Discuss
 * while studying. `{ publicationId: null }` when it isn't from a shared deck.
 */
export const GET = withApiTiming(async function GET(_request: Request, { params }: Params) {
  const { user, response } = await requireUser();
  if (response) return response;
  const { cardId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(cardId)) return NextResponse.json({ publicationId: null });
  const shared = await sharedCardFor(createServiceClient(), user!.id, cardId);
  return NextResponse.json(shared ?? { publicationId: null });
}, "GET /api/shared/card/[cardId]");

const flagSchema = z.object({
  reason: z.enum(FLAG_REASONS),
  note: z.string().max(1000).nullable().optional(),
});

/** Flag one of the viewer's own cards as a problem in its shared deck. */
export const POST = withApiTiming(async function POST(request: Request, { params }: Params) {
  const { user, response } = await requireUser();
  if (response) return response;
  const { cardId } = await params;
  const parsed = flagSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Choose what's wrong" }, { status: 400 });
  const service = createServiceClient();
  const shared = /^[0-9a-f-]{36}$/i.test(cardId) ? await sharedCardFor(service, user!.id, cardId) : null;
  if (!shared) return NextResponse.json({ error: "Only cards from shared decks can be flagged" }, { status: 404 });
  try {
    const result = await flagCard(service, {
      publicationId: shared.publicationId,
      sourceCardId: shared.sourceCardId,
      userId: user!.id,
      reason: parsed.data.reason,
      note: parsed.data.note,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not flag the card" }, { status: 400 });
  }
}, "POST /api/shared/card/[cardId]");
