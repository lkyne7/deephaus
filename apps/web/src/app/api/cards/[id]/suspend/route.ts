import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { CardBatchError, suspendCards } from "@/lib/cards/batch";
import { createClient } from "@/lib/supabase/server";

const bodySchema = z.object({
  suspended: z.boolean(),
});

export const PATCH = withApiTiming(async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  const { id: cardId } = await params;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  const supabase = await createClient();

  const { data: cardRow } = await supabase
    .from("cards")
    .select("id, generation_jobs!inner(sources!inner(projects!inner(user_id)))")
    .eq("id", cardId)
    .eq("generation_jobs.sources.projects.user_id", user!.id)
    .maybeSingle();

  if (!cardRow) {
    return NextResponse.json({ error: "Card not found" }, { status: 404 });
  }

  // The same steps as a bulk suspend: existing review rows only change their
  // flag, and a card with none gets a row that can never replace one.
  try {
    await suspendCards(supabase, user!.id, [cardId], body.suspended);
  } catch (e) {
    if (e instanceof CardBatchError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    throw e;
  }

  return NextResponse.json({ suspended: body.suspended });
}, "PATCH /api/cards/[id]/suspend");
