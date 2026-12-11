import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const bodySchema = z
  .object({
    /** The deck was just edited in Create, or asked for something. */
    edited: z.literal(true).optional(),
    pinned: z.boolean().optional(),
  })
  .refine((body) => body.edited !== undefined || body.pinned !== undefined);

/** PATCH /api/projects/:id/recent — a deck's place in the sidebar: worked on just now, pinned or unpinned. */
export const PATCH = withApiTiming(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  const { id } = await params;
  if (!parsed.success || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }
  const { edited, pinned } = parsed.data;
  const now = new Date().toISOString();

  const supabase = await createClient();
  // Row-level security only admits decks this user owns.
  const { error } = await supabase.from("create_recents").upsert({
    project_id: id,
    user_id: user!.id,
    ...(edited ? { last_active_at: now } : {}),
    ...(pinned === undefined ? {} : { pinned_at: pinned ? now : null }),
  });
  if (error) {
    // Not this user's deck, or one deleted since.
    if (error.code === "42501" || error.code === "23503") {
      return NextResponse.json({ error: "Deck not found" }, { status: 404 });
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  return new NextResponse(null, { status: 204 });
}, "PATCH /api/projects/[id]/recent");
