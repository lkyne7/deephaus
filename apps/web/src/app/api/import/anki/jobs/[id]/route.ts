import { NextResponse } from "next/server";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { removeApkgImportObject } from "@/lib/import/apkg-storage-server";
import {
  ANKI_IMPORT_JOBS_TABLE,
  ankiWorkerRunning,
} from "@/lib/import/anki-import-jobs-server";

export const runtime = "nodejs";

/** A job that hasn't advanced in this long is treated as dead and failed. */
const STALE_PROCESSING_MS = 30 * 60 * 1000;
/** How long a queued job waits before we check that a worker is there to take it. */
const PENDING_GRACE_MS = 3 * 60 * 1000;

export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  const { id } = await params;
  const supabase = await createClient();

  const { data, error } = await supabase
    .from(ANKI_IMPORT_JOBS_TABLE)
    .select(
      "id, status, phase, progress, error, result, filename, storage_path, created_at, updated_at",
    )
    .eq("id", id)
    .eq("user_id", user!.id)
    .single();

  if (error || !data) {
    return NextResponse.json({ error: "Import job not found" }, { status: 404 });
  }

  // Safety net: a job stuck in `processing` past the stale window (e.g. the
  // serverless function was killed mid-import) is reported as failed so the
  // client stops polling forever.
  if (
    data.status === "processing" &&
    Date.now() - new Date(data.updated_at).getTime() > STALE_PROCESSING_MS
  ) {
    const message = "Import timed out or was interrupted before completing.";
    await supabase
      .from(ANKI_IMPORT_JOBS_TABLE)
      .update({ status: "failed", error: message, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("user_id", user!.id);
    return NextResponse.json(publicJob({ ...data, status: "failed", error: message }));
  }

  // A queued job can wait behind another import, but with no worker running it
  // would wait forever. Fail it, and free the uploaded package, once the
  // worker's heartbeat shows it is down.
  if (
    data.status === "pending" &&
    Date.now() - new Date(data.updated_at).getTime() > PENDING_GRACE_MS
  ) {
    const service = createServiceClient();
    if ((await ankiWorkerRunning(service)) === false) {
      const message =
        "The importer isn't running right now, so this import couldn't start. Try again later.";
      const { data: failed } = await supabase
        .from(ANKI_IMPORT_JOBS_TABLE)
        .update({ status: "failed", error: message, updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("user_id", user!.id)
        .eq("status", "pending")
        .select("id");
      // A worker may have claimed it just now; then it isn't failed after all.
      if (failed?.length) {
        await removeApkgImportObject(service, data.storage_path as string);
        return NextResponse.json(publicJob({ ...data, status: "failed", error: message }));
      }
    }
  }

  return NextResponse.json(publicJob(data));
}, "GET /api/import/anki/jobs/[id]");

/** The job without its storage path, which the client has no use for. */
function publicJob<T extends { storage_path?: unknown }>(job: T): Omit<T, "storage_path"> {
  const { storage_path: _path, ...rest } = job;
  return rest;
}
