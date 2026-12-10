import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { z } from "zod";
import { easyDaysSchema, parsePartialReviewOrder } from "@deephaus/shared";
import { requireUser } from "@/lib/auth";
import { invalidateUserStudyCaches } from "@/lib/cache/invalidate";
import { createClient } from "@/lib/supabase/server";
import { loadUserWeights } from "@/lib/fsrs/scheduler";
import { OPTIMIZER_MIN_LOGS } from "@/lib/fsrs/optimizer-config";
import { getOptimizerReadiness } from "@/lib/fsrs/optimizer-readiness";
import {
  DEFAULT_GLOBAL_STUDY_SETTINGS,
  loadGlobalStudySettings,
  saveGlobalStudySettings,
} from "@/lib/fsrs/user-study-settings";

export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;

  const supabase = await createClient();
  const [global, userWeights, readiness] = await Promise.all([
    loadGlobalStudySettings(supabase, user!.id),
    loadUserWeights(supabase, user!.id),
    getOptimizerReadiness(supabase, user!.id),
  ]);

  const { data: paramsRow } = await supabase
    .from("user_fsrs_params")
    .select("fsrs7_optimized_at")
    .eq("user_id", user!.id)
    .maybeSingle();

  return NextResponse.json({
    ...global,
    // Personalization means FSRS-7 weights: an earlier FSRS-6 fit only covers
    // the cards still scheduled with that model.
    hasOptimizedParams: Boolean(userWeights.fsrs7),
    lastOptimizedAt: paramsRow?.fsrs7_optimized_at ?? null,
    fsrsLogCount: readiness.totalLogs,
    usableItems: readiness.usableItems,
    optimizerMinLogs: OPTIMIZER_MIN_LOGS,
  });
}, "GET /api/fsrs/settings");

const patchSchema = z.object({
  easyDays: easyDaysSchema.optional(),
  desiredRetention: z.number().min(0.7).max(0.97).optional(),
  newCardsPerDay: z.number().int().min(0).max(200).optional(),
  dayStartHour: z.number().int().min(0).max(23).optional(),
  timezone: z.string().min(1).max(64).nullable().optional(),
  /** Save `timezone` only when none is saved yet (a device filling it in, not the student choosing). */
  onlyIfUnset: z.boolean().optional(),
  reviewOrder: z
    .object({
      spaceOutSiblings: z.boolean().optional(),
      newCardPosition: z.enum(["after", "mixed", "before"]).optional(),
      newCardPlacement: z.enum(["end", "start"]).optional(),
      reviewSortOrder: z.enum(["due", "retrievability", "random"]).optional(),
      maxReviewsPerDay: z.number().int().min(0).max(9999).nullable().optional(),
    })
    .optional(),
});

export const PATCH = withApiTiming(async function PATCH(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  let body: z.infer<typeof patchSchema>;
  try {
    body = patchSchema.parse(await request.json());
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Invalid body" },
      { status: 400 },
    );
  }

  if (
    body.desiredRetention === undefined &&
    body.newCardsPerDay === undefined &&
    body.dayStartHour === undefined &&
    body.easyDays === undefined &&
    body.reviewOrder === undefined &&
    body.timezone === undefined
  ) {
    return NextResponse.json({ error: "No settings to update" }, { status: 400 });
  }

  const supabase = await createClient();
  const current = await loadGlobalStudySettings(supabase, user!.id);
  // The app fills in the browser's timezone for a student who has none saved,
  // so their study days stop following UTC. It never replaces a saved one:
  // that is set by saving Study settings, wherever a browser happens to be.
  const keepTimezone =
    body.timezone === undefined || (body.onlyIfUnset === true && current.timezone !== null);
  const timezoneOnly =
    body.desiredRetention === undefined &&
    body.newCardsPerDay === undefined &&
    body.dayStartHour === undefined &&
    body.easyDays === undefined &&
    body.reviewOrder === undefined;
  if (timezoneOnly && (keepTimezone || body.timezone === current.timezone)) {
    return NextResponse.json({
      ...current,
      defaults: DEFAULT_GLOBAL_STUDY_SETTINGS,
      timezoneChanged: false,
    });
  }
  const next = {
    easyDays: body.easyDays ?? current.easyDays,
    desiredRetention: body.desiredRetention ?? current.desiredRetention,
    newCardsPerDay: body.newCardsPerDay ?? current.newCardsPerDay,
    dayStartHour: body.dayStartHour ?? current.dayStartHour,
    timezone: keepTimezone ? current.timezone : (body.timezone ?? null),
    reviewOrder: { ...current.reviewOrder, ...parsePartialReviewOrder(body.reviewOrder) },
  };

  await saveGlobalStudySettings(supabase, user!.id, next);
  // Today's counts and the streak are cached by study day, which just moved.
  if (next.timezone !== current.timezone) invalidateUserStudyCaches(user!.id);

  return NextResponse.json({
    ...next,
    defaults: DEFAULT_GLOBAL_STUDY_SETTINGS,
    // Lets the app refetch today's counts only when the study day really moved.
    timezoneChanged: next.timezone !== current.timezone,
  });
}, "PATCH /api/fsrs/settings");
