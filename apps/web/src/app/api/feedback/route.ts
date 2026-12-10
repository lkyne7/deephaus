import type { FeedbackItem } from "@deephaus/shared";
import { after, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { FEEDBACK_BUCKET, readSubmission, signScreenshots } from "@/lib/feedback/server";
import { alertSlack } from "@/lib/feedback/slack";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { createServiceClient } from "@/lib/supabase/server";

/** Reports one account may send in an hour. */
const HOURLY_LIMIT = 20;

/**
 *   GET /api/feedback
 *
 * What the viewer has sent, newest first, with the team's replies.
 */
export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;
  const service = createServiceClient();
  const { data, error } = await service
    .from("feedback_items")
    .select("id, kind, message, status, reply, replied_at, screenshots, created_at, idea:feature_ideas(id, title)")
    .eq("user_id", user!.id)
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load your feedback" }, { status: 503 });
  const rows = (data ?? []) as unknown as FeedbackItem[];
  const links = await signScreenshots(service, rows.flatMap((row) => row.screenshots));
  return NextResponse.json({
    items: rows.map((row) => ({
      ...row,
      screenshots: row.screenshots.map((path) => links.get(path)).filter(Boolean),
    })),
  });
}, "GET /api/feedback");

/**
 *   POST /api/feedback   multipart: id, kind, message, surface, context, screenshots[]
 *
 * The app makes the id, so a retry after a lost answer changes nothing.
 */
export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;
  const userId = user!.id;

  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Could not read your feedback. Please try again." }, { status: 400 });
  const submission = await readSubmission(form);
  if ("error" in submission) return NextResponse.json(submission, { status: 400 });

  const service = createServiceClient();
  const unavailable = () =>
    NextResponse.json({ error: "Couldn't send your feedback. Please try again." }, { status: 503 });

  const { data: existing, error: readError } = await service
    .from("feedback_items")
    .select("user_id")
    .eq("id", submission.id)
    .maybeSingle();
  if (readError) return unavailable();
  if (existing) {
    return existing.user_id === userId
      ? NextResponse.json({ id: submission.id })
      : NextResponse.json({ error: "Invalid request" }, { status: 409 });
  }

  const { data: allowed, error: limitError } = await service.rpc("consume_api_rate_limit", {
    p_key: `feedback:${userId}`,
    p_limit: HOURLY_LIMIT,
    p_window_seconds: 3600,
  });
  if (limitError) return unavailable();
  if (!allowed) {
    return NextResponse.json(
      { error: "You've sent a lot in the last hour. Please try again later." },
      { status: 429, headers: { "Retry-After": "3600" } },
    );
  }

  const bucket = service.storage.from(FEEDBACK_BUCKET);
  const paths = submission.screenshots.map((shot, i) => `${userId}/${submission.id}/${i + 1}.${shot.extension}`);
  const uploads = await Promise.all(
    submission.screenshots.map((shot, i) =>
      bucket.upload(paths[i], shot.bytes, { contentType: shot.type, upsert: true }),
    ),
  );
  const discard = () => (paths.length ? bucket.remove(paths).then(() => undefined, () => undefined) : undefined);
  if (uploads.some((upload) => upload.error)) {
    await discard();
    return unavailable();
  }

  const { error } = await service.from("feedback_items").insert({
    id: submission.id,
    user_id: userId,
    kind: submission.kind,
    message: submission.message,
    surface: submission.surface,
    context: submission.context,
    screenshots: paths,
  });
  // The same report, sent twice at once: the other request saved it.
  if (error?.code === "23505") return NextResponse.json({ id: submission.id });
  if (error) {
    await discard();
    return unavailable();
  }

  const origin = new URL(request.url).origin;
  after(() => alertSlack({ ...submission, screenshots: paths.length, email: user!.email ?? null }, origin));
  return NextResponse.json({ id: submission.id }, { status: 201 });
}, "POST /api/feedback");
