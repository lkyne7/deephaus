import "server-only";

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { pushInboxItems } from "./inbox-push";
import { setInboxPusher } from "./notifications";
import { deckAccess, type DeckAccess } from "./roles";
import { canReadDeck } from "./sharing";

// Inbox items created by these routes are pushed to people's devices too.
setInboxPusher(pushInboxItems);

export type SharedDeckContext = {
  userId: string;
  service: SupabaseClient;
  publicationId: string;
  access: DeckAccess;
};

/**
 * The signed-in user, a service-role client and their role in the deck, for
 * the shared-deck routes. Responds 401 without a user and 404 for a deck that
 * isn't there.
 */
export async function sharedDeckContext(
  params: Promise<{ id: string }>,
  /** Its `?key=` opens an unlisted deck to someone who has the link. */
  request?: Request,
): Promise<{ context: SharedDeckContext; response: null } | { context: null; response: NextResponse }> {
  const { user, response } = await requireUser();
  if (response) return { context: null, response };
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return { context: null, response: NextResponse.json({ error: "Deck not found" }, { status: 404 }) };
  }
  const service = createServiceClient();
  const { data: publication } = await service.from("deck_publications").select("id").eq("id", id).maybeSingle();
  if (!publication) {
    return { context: null, response: NextResponse.json({ error: "Deck not found" }, { status: 404 }) };
  }
  const key = request ? new URL(request.url).searchParams.get("key") : null;
  if (!(await canReadDeck(service, id, user!.id, key))) {
    // A private deck looks the same as no deck to someone who can't see it.
    return { context: null, response: NextResponse.json({ error: "Deck not found" }, { status: 404 }) };
  }
  const access = await deckAccess(service, id, user!.id);
  return { context: { userId: user!.id, service, publicationId: id, access }, response: null };
}

export function forbidden(message = "Only the deck's maintainers can do that") {
  return NextResponse.json({ error: message }, { status: 403 });
}

export function failed(error: unknown, fallback: string, status = 400) {
  return NextResponse.json({ error: error instanceof Error ? error.message : fallback }, { status });
}
