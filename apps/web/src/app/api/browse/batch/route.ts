import { NextResponse } from "next/server";
import { z } from "zod";
import { MAX_NEW_CARD_MOVE } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { invalidateUserStudyCaches } from "@/lib/cache/invalidate";
import { CARD_ID_CHUNK, CardBatchError, moveCards, suspendCards, tagCards } from "@/lib/cards/batch";
import { moveNewCards, restoreCardPositions } from "@/lib/cards/new-card-order";
import { chunk } from "@/lib/community/db";
import { createClient } from "@/lib/supabase/server";

const cardIds = z.array(z.string().uuid()).min(1).max(500);

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["suspend", "unsuspend", "delete"]), card_ids: cardIds }),
  /** Move the cards into another of the user's decks. */
  z.object({ action: z.literal("move"), card_ids: cardIds, deck_id: z.string().uuid() }),
  /** Add one tag to the cards, or take it off them. */
  z.object({ action: z.enum(["tag", "untag"]), card_ids: cardIds, tag: z.string().min(1).max(200) }),
  /**
   * Put the unstudied cards first or last in their decks' line. They keep their
   * order among themselves, so the whole selection comes in one request.
   */
  z.object({
    action: z.enum(["study_first", "study_last"]),
    card_ids: z.array(z.string().uuid()).min(1).max(MAX_NEW_CARD_MOVE),
  }),
  /** Undo a Study first or Study last: the positions it answered with. */
  z.object({
    action: z.literal("restore_order"),
    positions: z
      .array(
        z.object({
          id: z.string().uuid(),
          sort_order: z.number().int().min(-2_147_483_648).max(2_147_483_647),
        }),
      )
      .min(1)
      .max(MAX_NEW_CARD_MOVE),
  }),
]);

export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const supabase = await createClient();

  // The database checks whose cards these are as it moves them.
  if (body.action === "study_first" || body.action === "study_last" || body.action === "restore_order") {
    try {
      const result =
        body.action === "restore_order"
          ? { restored: await restoreCardPositions(supabase, user!.id, body.positions) }
          : await moveNewCards(supabase, user!.id, [...new Set(body.card_ids)], body.action);
      invalidateUserStudyCaches(user!.id);
      return NextResponse.json(result);
    } catch (e) {
      if (e instanceof CardBatchError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }
  }

  const uniqueIds = [...new Set(body.card_ids)];

  // Ids go in the request URL, so every `.in()` below takes them a chunk at a time.
  const ownedIds = new Set<string>();
  for (const ids of chunk(uniqueIds, CARD_ID_CHUNK)) {
    const { data: owned, error } = await supabase
      .from("cards")
      .select("id, generation_jobs!inner(sources!inner(projects!inner(user_id)))")
      .in("id", ids)
      .eq("generation_jobs.sources.projects.user_id", user!.id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const card of owned ?? []) ownedIds.add(card.id as string);
  }
  const allowedIds = uniqueIds.filter((id) => ownedIds.has(id));
  if (allowedIds.length === 0) {
    return NextResponse.json({ error: "No matching cards" }, { status: 404 });
  }

  if (body.action === "delete") {
    for (const ids of chunk(allowedIds, CARD_ID_CHUNK)) {
      const { error } = await supabase.from("cards").delete().in("id", ids);
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    }
    // Deck card counts and due counts changed.
    invalidateUserStudyCaches(user!.id);
    return NextResponse.json({ updated: allowedIds.length });
  }

  try {
    if (body.action === "move") {
      const moved = await moveCards(supabase, user!.id, allowedIds, body.deck_id);
      // Deck counts changed on both sides.
      if (moved.moved > 0) invalidateUserStudyCaches(user!.id);
      return NextResponse.json({ updated: moved.moved, ...moved });
    }
    if (body.action === "tag" || body.action === "untag") {
      return NextResponse.json(await tagCards(supabase, allowedIds, body.tag, body.action));
    }
    const suspended = body.action === "suspend";
    await suspendCards(supabase, user!.id, allowedIds, suspended);
    // Suspended cards leave the due and new counts.
    invalidateUserStudyCaches(user!.id);
    return NextResponse.json({ updated: allowedIds.length, suspended });
  } catch (e) {
    if (e instanceof CardBatchError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }
}, "POST /api/browse/batch");
