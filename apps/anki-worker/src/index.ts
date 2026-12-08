import "dotenv/config";
import { claimNextJob, createServiceClient, updateJob } from "./jobs.js";
import { startHeartbeat } from "./heartbeat.js";
import { removeStorageObject } from "./storage.js";
import { processJob } from "./process-job.js";
import { ImportAbortedError } from "@deephaus/anki-import";
import {
  claimNextExportJob,
  failExportJob,
  processExportJob,
  sweepExports,
} from "./process-export.js";
import {
  assertSupabaseAdminAccess,
  resolveSupabaseAdminConfig,
} from "./supabase-config.js";
import { installCrashReporting, reportError } from "./crash-reporting.js";

installCrashReporting("anki-worker");

const POLL_INTERVAL_MS = Number(process.env.ANKI_WORKER_POLL_MS) || 5000;
/** Expired exports are swept this often while the worker is idle. */
const EXPORT_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const config = resolveSupabaseAdminConfig();
  const supabase = createServiceClient();
  await assertSupabaseAdminAccess(supabase, config);
  console.log(
    `[anki-worker] connected to ${config.url} (${config.keyKind}); polling every ${POLL_INTERVAL_MS}ms`,
  );

  const stopHeartbeat = startHeartbeat(supabase, "anki-worker");
  let stopping = false;
  // An import can run for hours, far past a host's shutdown grace period, so a
  // stop request aborts it; the job goes back to the queue for the next worker.
  let current: AbortController | null = null;
  const stop = (signal: string) => {
    console.log(`[anki-worker] received ${signal}, stopping the current import and exiting…`);
    stopping = true;
    current?.abort();
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));

  let lastSweep = 0;
  while (!stopping) {
    let job;
    try {
      job = await claimNextJob(supabase);
    } catch (err) {
      console.error("[anki-worker] failed to claim job:", err);
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    if (!job?.id) {
      // Imports take priority; exports fill idle time, and expired ones are swept.
      let exportJob;
      try {
        exportJob = await claimNextExportJob(supabase);
      } catch (err) {
        console.error("[anki-worker] failed to claim export job:", err);
      }
      if (exportJob) {
        console.log(`[anki-worker] exporting job ${exportJob.id} (${exportJob.filename}, attempt ${exportJob.attempts})`);
        const startedAt = Date.now();
        try {
          await processExportJob(supabase, exportJob);
          console.log(`[anki-worker] export ${exportJob.id} ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Export failed.";
          console.error(`[anki-worker] export ${exportJob.id} failed:`, message);
          await reportError(err, { job_id: exportJob.id, job_kind: "export", attempts: exportJob.attempts });
          await failExportJob(supabase, exportJob, message);
        }
        continue;
      }
      if (Date.now() - lastSweep > EXPORT_SWEEP_INTERVAL_MS) {
        lastSweep = Date.now();
        await sweepExports(supabase);
      }
      await sleep(POLL_INTERVAL_MS);
      continue;
    }

    console.log(
      `[anki-worker] processing job ${job.id} (${job.filename ?? "package"}, ${
        job.file_size ?? "?"
      } bytes, attempt ${job.attempts})`,
    );
    const startedAt = Date.now();
    current = new AbortController();
    try {
      await processJob(supabase, job, current.signal);
      console.log(
        `[anki-worker] job ${job.id} ready in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`,
      );
    } catch (err) {
      if (err instanceof ImportAbortedError) {
        // Its partial decks are gone and the package is still stored.
        console.log(`[anki-worker] job ${job.id} stopped; queued again for the next worker`);
        await updateJob(supabase, job.id, { status: "pending", phase: null, progress: 0, error: null });
        continue;
      }
      const message = err instanceof Error ? err.message : "Import failed.";
      console.error(`[anki-worker] job ${job.id} failed:`, message);
      await reportError(err, { job_id: job.id, job_kind: "import", attempts: job.attempts });
      await updateJob(supabase, job.id, {
        status: "failed",
        progress: 100,
        error: message,
      });
      await removeStorageObject(supabase, job.storage_path);
    } finally {
      current = null;
    }
  }

  stopHeartbeat();
  console.log("[anki-worker] stopped");
  process.exit(0);
}

main().catch(async (err) => {
  console.error("[anki-worker] fatal:", err);
  await reportError(err, { fatal: true });
  process.exit(1);
});
