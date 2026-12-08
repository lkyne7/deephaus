import { NextResponse } from "next/server";
import { auditUnavailable, isUuid, recordAdminAction, requireAdmin } from "@/lib/admin/access";

type RouteContext = { params: Promise<{ id: string }> };

/**
 *   PATCH /api/admin/decks/{id}   { verified: boolean }
 *
 * Marks a published deck as verified by the Dekki team, or takes the mark off.
 */
export async function PATCH(request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const body = (await request.json().catch(() => ({}))) as { verified?: unknown };
  if (typeof body.verified !== "boolean") {
    return NextResponse.json({ error: "verified must be true or false" }, { status: 400 });
  }

  const { data: deck, error: readError } = await service
    .from("deck_publications")
    .select("id, title, version")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not load this deck" }, { status: 503 });
  if (!deck) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (!(await recordAdminAction(
    service,
    admin.id,
    body.verified ? "verify_deck" : "unverify_deck",
    { type: "deck", id },
    { title: deck.title, version: deck.version },
  ))) {
    return auditUnavailable();
  }

  // Only the verification columns change; updated_at stays, so the deck
  // doesn't jump to the top of "recently updated".
  const { data, error } = await service
    .from("deck_publications")
    .update(
      body.verified
        ? { verified_at: new Date().toISOString(), verified_by: admin.id }
        : { verified_at: null, verified_by: null },
    )
    .eq("id", id)
    .select("id, verified_at, verified_by")
    .single();
  if (error) return NextResponse.json({ error: "Could not update this deck" }, { status: 503 });
  return NextResponse.json({ deck: data });
}

/**
 *   DELETE /api/admin/decks/{id}
 *
 * Takes a deck out of Community, as if its publisher had unpublished it.
 * People who added it keep their copy and their progress; it stops getting
 * updates. The publisher's own deck isn't touched.
 */
export async function DELETE(_request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const { data: deck, error: readError } = await service
    .from("deck_publications")
    .select("id, title, publisher_id, subscriber_count, card_count")
    .eq("id", id)
    .maybeSingle();
  if (readError) return NextResponse.json({ error: "Could not load this deck" }, { status: 503 });
  if (!deck) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (!(await recordAdminAction(service, admin.id, "remove_deck", { type: "deck", id }, {
    title: deck.title,
    publisher_id: deck.publisher_id,
    subscriber_count: deck.subscriber_count,
    card_count: deck.card_count,
  }))) {
    return auditUnavailable();
  }

  const { error } = await service.from("deck_publications").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "Could not remove this deck" }, { status: 503 });
  return NextResponse.json({ ok: true });
}
