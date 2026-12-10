import { app } from "electron";
import type { PostHog } from "posthog-node";
import type { DesktopConfig } from "./config";

/**
 * Public PostHog project key: the same write-only key the web app and phone
 * app ship to every browser and device. Pages in the window already report
 * their own errors through the web app; this covers the main process and
 * crashed pages, which the web app can't see.
 */
const POSTHOG_KEY = "phc_CM2wB2Kbr2gWFvYyKjUNDwtXmBMgckPWrQvKnQ6e5Hcx";
const POSTHOG_HOST = "https://us.i.posthog.com";
const REPORT_TIMEOUT_MS = 5_000;

let enabled = false;
let client: Promise<PostHog> | null = null;
let baseProperties: Record<string, unknown> = {};

/**
 * The reporting library is loaded for the first report, not at launch: it is
 * some 80 files read from disk before the window could open, for something
 * most launches never use.
 */
function reportingClient(): Promise<PostHog> {
  client ??= import("posthog-node").then(
    ({ PostHog }) => new PostHog(POSTHOG_KEY, { host: POSTHOG_HOST, flushAt: 1, flushInterval: 0 }),
  );
  return client;
}

export async function reportDesktopError(error: unknown, properties: Record<string, unknown> = {}): Promise<void> {
  if (!enabled) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      reportingClient().then((posthog) =>
        posthog.captureExceptionImmediate(error, "desktop-main", { ...baseProperties, ...properties }),
      ),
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

/** Reasons a page or helper process stops that aren't a crash. */
const NORMAL_EXITS = new Set(["clean-exit", "killed"]);

/**
 * Reports main-process exceptions and crashed pages or helper processes to
 * PostHog error tracking. Development builds report nothing. Electron's own
 * handling is unchanged: the monitor event only observes.
 */
export function installCrashReporting(config: DesktopConfig): void {
  if (config.variant === "development" || !app.isPackaged) return;
  enabled = true;
  baseProperties = {
    surface: "desktop-main",
    platform: "desktop",
    variant: config.variant,
    release: config.version,
    os: process.platform,
    arch: process.arch,
  };

  process.on("uncaughtExceptionMonitor", (error, origin) => {
    void reportDesktopError(error, { fatal: true, origin });
  });

  app.on("render-process-gone", (_event, _contents, details) => {
    if (NORMAL_EXITS.has(details.reason)) return;
    const error = new Error(`Page process gone: ${details.reason}`);
    error.name = "RenderProcessGone";
    void reportDesktopError(error, { reason: details.reason, exit_code: details.exitCode });
  });

  app.on("child-process-gone", (_event, details) => {
    if (NORMAL_EXITS.has(details.reason)) return;
    const error = new Error(`${details.type} process gone: ${details.reason}`);
    error.name = "ChildProcessGone";
    void reportDesktopError(error, {
      reason: details.reason,
      exit_code: details.exitCode,
      process_type: details.type,
      service_name: details.serviceName,
    });
  });

  app.on("before-quit", () => {
    void client?.then((posthog) => posthog.shutdown(2_000)).catch(() => {});
  });
}
