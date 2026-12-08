import "dotenv/config";
import { runAccountDeletionWorker } from "./account-deletion-worker.js";
import { runReminderDispatchWorker } from "./reminder-dispatch-worker.js";
import { startHeartbeat } from "./heartbeat.js";
import { appLoopOptions, createServiceClient, resolveConfig } from "./config.js";
import { claimNextJob, isTransient, releaseJobForShutdown, updateJob, type ExtractionJobRow } from "./jobs.js";
import { releaseWorkerCreditsForJob } from "./credits.js";
import { processJob } from "./process-job.js";
import { processPreviewJob } from "./process-preview-job.js";
import { installCrashReporting, reportError } from "./crash-reporting.js";

installCrashReporting("extraction-worker");

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How long a job in flight gets to finish after SIGTERM before it is handed
 * back to the queue. A deploy kills the process about 30 seconds after the
 * signal, so this leaves time for the hand-back itself.
 */
const SHUTDOWN_RELEASE_MS = 15_000;

async function main(): Promise<void> {
  const config = resolveConfig();
  const supabase = createServiceClient(config);
  const { error: probeError } = await supabase
    .from("source_extraction_jobs")
    .select("id")
    .limit(1);
  if (probeError) throw new Error(`Supabase connection failed: ${probeError.message}`);
  console.log(`[extraction-worker] ready; polling every ${config.pollMs}ms`);

  const stopHeartbeat = startHeartbeat(supabase, "extraction-worker");
  let stopping = false;
  let current: ExtractionJobRow | null = null;
  const cleanupAbort = new AbortController();
  const cleanup = runAccountDeletionWorker({ ...appLoopOptions(config), signal: cleanupAbort.signal });
  const reminders = runReminderDispatchWorker({ ...appLoopOptions(config), signal: cleanupAbort.signal });
  const stop = (signal: string) => {
    if (stopping) return;
    console.log(`[extraction-worker] received ${signal}; stopping after the current job`);
    stopping = true;
    cleanupAbort.abort();
    // A long book outlasts the shutdown grace period. Killed mid-job it used
    // up an attempt and sat ten minutes before being taken back; hand it back
    // now instead, and exit so the half-done run can't write over the retry.
    const timer = setTimeout(() => {
      const job = current;
      if (!job) return;
      void releaseJobForShutdown(supabase, job)
        .then(() => console.log(`[extraction-worker] handed ${job.id} back to the queue`))
        .catch((error) => {
          console.error(
            `[extraction-worker] could not hand ${job.id} back:`,
            error instanceof Error ? error.message : error,
          );
        })
        .finally(() => process.exit(0));
    }, SHUTDOWN_RELEASE_MS);
    timer.unref();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  try {
  while (!stopping) {
    let job;
    try {
      job = await claimNextJob(supabase);
    } catch (error) {
      console.error(
        "[extraction-worker] claim failed:",
        error instanceof Error ? error.message : error,
      );
      await sleep(config.pollMs);
      continue;
    }
    if (!job) {
      await sleep(config.pollMs);
      continue;
    }

    // Claimed while the stop signal arrived: don't start what can't finish.
    if (stopping) {
      await releaseJobForShutdown(supabase, job).catch(() => undefined);
      break;
    }
    current = job;
    const started = Date.now();
    console.log(
      `[extraction-worker] processing ${job.id} (${job.kind ?? "extract"}, ${job.file_size ?? "unknown"} bytes, attempt ${job.attempts})`,
    );
    try {
      if (job.kind === "preview") {
        await processPreviewJob(supabase, config, job);
      } else {
        await processJob(supabase, config, job);
      }
      console.log(
        `[extraction-worker] completed ${job.id} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "PDF extraction failed.";
      const retry = job.attempts < 3 && isTransient(message);
      console.error(`[extraction-worker] ${retry ? "retrying" : "failed"} ${job.id}: ${message}`);
      // Retries are expected (OCR timeouts); a job that gives up is worth a look.
      if (!retry) await reportError(error, { job_id: job.id, job_kind: job.kind ?? "extract", attempts: job.attempts });
      if (!retry) {
        await releaseWorkerCreditsForJob(supabase, job.id).catch(
          (releaseError) => {
            console.error(
              `[extraction-worker] failed to release OCR credits for ${job.id}:`,
              releaseError,
            );
          },
        );
      }
      // If this write fails too, keep polling: the claim takes a stale job
      // back (or fails it once its attempts are spent). Throwing here ended
      // the loop and the process with the job still marked processing.
      await updateJob(supabase, job.id, retry
        ? {
            status: "pending",
            phase: "retrying",
            progress: 0,
            pages_completed: 0,
            error: message,
          }
        : {
            status: "failed",
            phase: "failed",
            progress: 100,
            error: message,
          }).catch((updateError) => {
            console.error(
              `[extraction-worker] could not record the outcome of ${job.id}:`,
              updateError instanceof Error ? updateError.message : updateError,
            );
          });
    } finally {
      current = null;
    }
  }
  } finally {
    stopHeartbeat();
    cleanupAbort.abort();
    await Promise.all([cleanup, reminders]);
  }
}

main().catch(async (error) => {
  console.error(
    "[extraction-worker] fatal:",
    error instanceof Error ? error.message : error,
  );
  await reportError(error, { fatal: true });
  process.exit(1);
});
