import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import {
  loadLearnedStyleSummary,
  resetLearnedStyle,
  setAdaptiveGenerationEnabled,
} from "@/lib/generation-style/service";

/**
 * Adaptive generation settings: whether card generation learns from the
 * person's edits and each deck's cards, and what it has learned so far.
 *
 * GET    the switch and the learned preferences
 * PATCH  { enabled } turns it on or off
 * DELETE forgets everything learned (the switch stays as it is)
 */

export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;
  const supabase = await createClient();
  return NextResponse.json(await loadLearnedStyleSummary(supabase, user!.id));
}, "GET /api/generation-style");

const patchSchema = z.object({ enabled: z.boolean() });

export const PATCH = withApiTiming(async function PATCH(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const supabase = await createClient();
  try {
    await setAdaptiveGenerationEnabled(supabase, user!.id, parsed.data.enabled);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save the setting" },
      { status: 500 },
    );
  }
  return NextResponse.json(await loadLearnedStyleSummary(supabase, user!.id));
}, "PATCH /api/generation-style");

export const DELETE = withApiTiming(async function DELETE() {
  const { user, response } = await requireUser();
  if (response) return response;

  const supabase = await createClient();
  try {
    await resetLearnedStyle(supabase, user!.id);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not clear what was learned" },
      { status: 500 },
    );
  }
  return NextResponse.json(await loadLearnedStyleSummary(supabase, user!.id));
}, "DELETE /api/generation-style");
