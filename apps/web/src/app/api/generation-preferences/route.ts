import { NextResponse } from "next/server";
import { generationPreferencesPatchSchema } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadGenerationPreferences, saveGenerationPreferences } from "@/lib/generation-preferences/service";

/**
 * The learner's card-generation preferences, shared by every device:
 *
 * GET    { targetExam, region, newDeckSettings }
 * PATCH  any of those; null clears one
 */

export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;
  const supabase = await createClient();
  return NextResponse.json(await loadGenerationPreferences(supabase, user!.id));
}, "GET /api/generation-preferences");

export const PATCH = withApiTiming(async function PATCH(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const parsed = generationPreferencesPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const supabase = await createClient();
  try {
    return NextResponse.json(await saveGenerationPreferences(supabase, user!.id, parsed.data));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save the setting" },
      { status: 500 },
    );
  }
}, "PATCH /api/generation-preferences");
