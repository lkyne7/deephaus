import { NextResponse } from "next/server";
import type { AgentApplyResponse, AgentEvent } from "@deephaus/shared";
import { detailChoice, parseGenerationSettings } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { markDeckWorkedOn } from "@/lib/create-agent/recent-decks";
import { createClient } from "@/lib/supabase/server";
import { DeckWorkspace, loadDeckSnapshot } from "@/lib/create-agent/deck-workspace";
import { applyProposals, applyRequestSchema } from "@/lib/create-agent/proposals";

/**
 * POST /api/projects/:id/agent/apply
 * ---------------------------------------------------------------------
 * Accept changes the card assistant suggested (fixes from a card check,
 * splits, merges, duplicates to delete). The assistant's work was charged
 * when it made the suggestions, so accepting them is free. Answers with the
 * same change events a reply streams, so the page applies them the same way
 * and can undo them.
 */

export const maxDuration = 120;

export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;
  const userId = user!.id;

  const parsed = applyRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const { id: deckId } = await params;
  const supabase = await createClient();
  const { data: deck } = await supabase
    .from("projects")
    .select("id, name, deck_name, settings")
    .eq("id", deckId)
    .eq("user_id", userId)
    .single();
  if (!deck) return NextResponse.json({ error: "Deck not found" }, { status: 404 });

  let snapshot;
  try {
    const settings = parseGenerationSettings(deck.settings ?? {});
    snapshot = await loadDeckSnapshot(
      supabase,
      { id: deck.id, name: deck.deck_name || deck.name || "Untitled deck", styleGuide: settings.styleGuide, detailLevel: detailChoice(settings) },
      parsed.data.hiddenIds,
    );
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Could not load the deck" }, { status: 500 });
  }

  const events: AgentEvent[] = [];
  const workspace = new DeckWorkspace(supabase, snapshot, (event) => events.push(event), {}, { userId });
  const outcome = await applyProposals(workspace, parsed.data.proposals);
  await markDeckWorkedOn(supabase, userId, deckId);
  const body: AgentApplyResponse = { events, applied: outcome.applied, failed: outcome.failed };
  return NextResponse.json(body);
}, "POST /api/projects/[id]/agent/apply");
