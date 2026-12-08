import { PostHog } from "posthog-node";

// Kept in step with apps/extraction-worker/src/crash-reporting.ts.

/** A report that can't be sent in this long is dropped rather than holding up an exit. */
const REPORT_TIMEOUT_MS = 5_000;

let client: PostHog | null | undefined;
let workerName = "worker";

function posthog(): PostHog | null {
  if (client !== undefined) return client;
  const key = process.env.POSTHOG_KEY;
  client = key
    ? new PostHog(key, {
        host: process.env.POSTHOG_HOST ?? "https://us.i.posthog.com",
        flushAt: 1,
        flushInterval: 0,
      })
    : null;
  return client;
}

/**
 * Sends an error to PostHog error tracking, next to web, phone and server
 * errors. Never throws, and gives up after a few seconds. Properties must not
 * hold card text, file names or other user content.
 */
export async function reportError(error: unknown, properties: Record<string, unknown> = {}): Promise<void> {
  const ph = posthog();
  if (!ph) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      ph.captureExceptionImmediate(error, workerName, {
        surface: "worker",
        worker: workerName,
        release: process.env.RENDER_GIT_COMMIT ?? "development",
        ...properties,
      }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, REPORT_TIMEOUT_MS);
      }),
    ]);
  } catch {
    // Reporting is best effort.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reports a crash (an uncaught exception, or a promise rejection nothing
 * handled) and then exits with code 1 as Node would have, so Render restarts
 * the worker.
 */
export function installCrashReporting(worker: string): void {
  workerName = worker;
  let exiting = false;
  process.on("uncaughtException", (error, origin) => {
    console.error(`[${worker}] ${origin}:`, error);
    if (exiting) return;
    exiting = true;
    void reportError(error, { fatal: true, origin }).finally(() => process.exit(1));
  });
}
