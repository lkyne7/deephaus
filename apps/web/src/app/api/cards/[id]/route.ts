import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireAuth } from "@/lib/auth";
import { reconcileOcclusionStudyReviews } from "@/lib/occlusion/reconcile-reviews";

export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, supabase, response } = await requireAuth();
  if (response) return response;

  const { id } = await params;

  const { data, error } = await supabase
    .from("cards")
    .select(
      "id, type, front, back, cloze_text, extra, occlusion_data, one_by_one, tags, sort_order, user_edited, generation_jobs!inner(sources!inner(projects!inner(id, user_id, name, deck_name)))",
    )
    .eq("id", id)
    .eq("generation_jobs.sources.projects.user_id", user!.id)
    .single();

  if (error || !data) {
    return NextResponse.json({ error: "Card not found" }, { status: 404 });
  }

  const gj = Array.isArray(data.generation_jobs) ? data.generation_jobs[0] : data.generation_jobs;
  const src = Array.isArray(gj?.sources) ? gj.sources[0] : gj?.sources;
  const project = Array.isArray(src?.projects) ? src.projects[0] : src?.projects;

  // Any of the card's blanks or regions, as the Cards list and the on-device
  // copy read it. A studied cloze has rows for its blanks and none at 0, so
  // looking only there showed a suspended card as active.
  const { data: reviews } = await supabase
    .from("card_reviews")
    .select("suspended")
    .eq("card_id", id)
    .eq("user_id", user!.id)
    .eq("suspended", true)
    .limit(1);

  return NextResponse.json({
    id: data.id,
    deck_id: project?.id ?? "",
    deck_name: project?.deck_name || project?.name || "",
    type: data.type,
    front: data.front,
    back: data.back,
    cloze_text: data.cloze_text,
    extra: data.extra,
    occlusion_data: data.occlusion_data ?? null,
    one_by_one: data.one_by_one ?? false,
    tags: data.tags ?? [],
    sort_order: data.sort_order,
    user_edited: data.user_edited,
    suspended: (reviews?.length ?? 0) > 0,
  });
}, "GET /api/cards/[id]");

export const PUT = withApiTiming(async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, supabase, response } = await requireAuth({ patScope: "write" });
  if (response) return response;

  const { id } = await params;
  const body = await request.json();

  const { data: existing } = await supabase
    .from("cards")
    .select("id, type, generation_jobs!inner(sources!inner(projects!inner(user_id)))")
    .eq("id", id)
    .eq("generation_jobs.sources.projects.user_id", user!.id)
    .single();

  if (!existing) return NextResponse.json({ error: "Card not found" }, { status: 404 });

  const allowed: Record<string, unknown> = {};
  if ("front" in body) allowed.front = body.front ?? null;
  if ("back" in body) allowed.back = body.back ?? null;
  if ("cloze_text" in body) allowed.cloze_text = body.cloze_text ?? null;
  if ("extra" in body) allowed.extra = body.extra ?? null;
  const cardTypes = ["basic", "cloze", "image-occlusion"] as const;
  // Card type is immutable after creation — changing it leaves orphaned fields.
  if (
    "type" in body &&
    typeof body.type === "string" &&
    (cardTypes as readonly string[]).includes(body.type) &&
    body.type !== existing.type
  ) {
    return NextResponse.json(
      { error: "Card type cannot be changed after the card is created." },
      { status: 400 },
    );
  }
  if ("occlusion_data" in body) {
    allowed.occlusion_data = body.occlusion_data ?? null;
  }
  const nextType = existing.type as (typeof cardTypes)[number];
  if (nextType === "image-occlusion" || "cloze_text" in body) {
    allowed.cloze_text = nextType === "cloze" ? (body.cloze_text ?? null) : null;
  }
  if (nextType === "basic" || "extra" in body) {
    allowed.extra = nextType === "cloze" ? (body.extra ?? null) : null;
  }
  if (nextType !== "image-occlusion" && "occlusion_data" in body) {
    allowed.occlusion_data = null;
  }
  // Only cloze cards reveal their blanks one by one.
  if ("one_by_one" in body) allowed.one_by_one = nextType === "cloze" && body.one_by_one === true;
  if ("tags" in body && Array.isArray(body.tags)) {
    allowed.tags = body.tags.filter((t: unknown) => typeof t === "string");
  }
  // Provenance fields — allow clearing (unlink from source) or setting.
  if ("source_chunk_id" in body) {
    allowed.source_chunk_id =
      typeof body.source_chunk_id === "string" && body.source_chunk_id
        ? body.source_chunk_id
        : null;
  }
  if ("source_ref" in body) {
    allowed.source_ref =
      typeof body.source_ref === "string" && body.source_ref.trim()
        ? body.source_ref.trim()
        : null;
  }
  if ("source_quote" in body) {
    allowed.source_quote =
      typeof body.source_quote === "string" && body.source_quote.trim()
        ? body.source_quote
        : null;
  }

  const { data, error } = await supabase
    .from("cards")
    .update({
      ...allowed,
      user_edited: true,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select()
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  if (nextType === "image-occlusion" && data?.occlusion_data) {
    try {
      await reconcileOcclusionStudyReviews(supabase, id, user!.id, data.occlusion_data);
    } catch (reconcileErr) {
      console.error("[cards/PUT] reconcile occlusion reviews:", reconcileErr);
    }
  }

  return NextResponse.json(data);
}, "PUT /api/cards/[id]");

export const DELETE = withApiTiming(async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, supabase, response } = await requireAuth({ patScope: "write" });
  if (response) return response;

  const { id } = await params;

  const { data: existing } = await supabase
    .from("cards")
    .select("id, generation_jobs!inner(sources!inner(projects!inner(user_id)))")
    .eq("id", id)
    .eq("generation_jobs.sources.projects.user_id", user!.id)
    .single();

  if (!existing) return NextResponse.json({ error: "Card not found" }, { status: 404 });

  const { error } = await supabase.from("cards").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return new NextResponse(null, { status: 204 });
}, "DELETE /api/cards/[id]");
