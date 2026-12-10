import type { CaptureResult, PostHog, PostHogConfig, Properties } from "posthog-js";
import { analyticsContext } from "@/lib/analytics/platform";
import { analyticsStorageAllowed } from "@/lib/consent";

/**
 * The browser's PostHog client, loaded after the page is up rather than with
 * it. The library is the largest single script the site ships, and it used to
 * be downloaded and run before any page could become interactive, on every
 * page including the landing and sign-in pages. Nothing here imports it
 * directly: calls made before it has loaded wait in a short queue and run, in
 * order, once it has.
 */
const KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const enabled = Boolean(KEY) && typeof window !== "undefined";

type Call = (client: PostHog) => void;

let client: PostHog | null = null;
let loading: Promise<PostHog | null> | null = null;
let queue: Call[] = [];
/** Calls kept while loading; beyond this the oldest are dropped. */
const MAX_QUEUED = 200;

function run(call: Call): void {
  if (!enabled) return;
  if (client) {
    call(client);
    return;
  }
  if (queue.length >= MAX_QUEUED) queue.shift();
  queue.push(call);
}

/** Downloads and starts PostHog now. Safe to call more than once. */
export function loadAnalytics(): Promise<PostHog | null> {
  if (!enabled) return Promise.resolve(null);
  loading ??= import("posthog-js")
    .then(({ default: posthog }) => {
      // EU/UK visitors who haven't accepted analytics get in-memory analytics
      // only: no cookies or local storage and no replay. The consent banner
      // upgrades the running client when they accept.
      const storageAllowed = analyticsStorageAllowed();
      posthog.init(KEY!, {
        persistence: storageAllowed ? "localStorage+cookie" : "memory",
        disable_session_recording: !storageAllowed,
        // First-party reverse proxy (see next.config.ts) so ad-blockers don't
        // drop events.
        api_host: "/ingest",
        ui_host: "https://us.posthog.com",
        defaults: "2026-01-30",
        capture_exceptions: true,
        // Cards, deck names, and tokens are on screen throughout the app, so
        // rendered text never leaves the browser, on any screen present or
        // future. Replays still show layout, clicks, and URLs.
        mask_all_text: true,
        session_recording: { maskAllInputs: true, maskTextSelector: "*" },
        // Verbose SDK logging is opt-in: it reports its own transport failures
        // as console errors, which is indistinguishable from an app bug.
        debug: process.env.NEXT_PUBLIC_POSTHOG_DEBUG === "1",
      });
      // The desktop app loads this same web origin, so `platform` tells them apart.
      posthog.register(analyticsContext());
      client = posthog;
      const waiting = queue;
      queue = [];
      for (const call of waiting) {
        try {
          call(posthog);
        } catch {
          // One bad call must not drop the rest.
        }
      }
      return posthog;
    })
    .catch(() => {
      // Blocked or offline: analytics are best effort. Try again next time.
      loading = null;
      return null;
    });
  return loading;
}

/**
 * Starts PostHog once the page has loaded and the browser has a quiet moment,
 * or a few seconds in at the latest. Errors thrown before then are kept and
 * reported when it starts; PostHog's own handlers take over from there.
 */
export function scheduleAnalytics(): void {
  if (!enabled) return;

  const onError = (event: ErrorEvent) => {
    analytics.captureException(event.error ?? new Error(event.message));
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    analytics.captureException(event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);

  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    void loadAnalytics().then(() => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    });
  };
  const whenIdle = () => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(start, { timeout: 2_000 });
    } else {
      setTimeout(start, 200);
    }
  };
  if (document.readyState === "complete") whenIdle();
  else window.addEventListener("load", whenIdle, { once: true });
  // A page whose load event is held up (a slow image, a stalled request)
  // still gets its analytics.
  setTimeout(start, 5_000);
}

/** Whether analytics are configured for this build. Calls are no-ops when not. */
export const analyticsEnabled = enabled;

export const analytics = {
  capture(event: string, properties?: Properties | null): void {
    // An event that waits for the library keeps the time it happened at.
    const happenedAt = client ? undefined : new Date();
    run((posthog) => {
      posthog.capture(event, properties, happenedAt ? { timestamp: happenedAt } : undefined);
    });
  },
  captureException(error: unknown, properties?: Properties): void {
    run((posthog) => {
      posthog.captureException(error, properties);
    });
  },
  identify(distinctId: string, set?: Properties, setOnce?: Properties): void {
    run((posthog) => posthog.identify(distinctId, set, setOnce));
  },
  register(properties: Properties): void {
    run((posthog) => posthog.register(properties));
  },
  reset(): void {
    run((posthog) => posthog.reset());
  },
  setConfig(config: Partial<PostHogConfig>): void {
    run((posthog) => posthog.set_config(config));
  },
  startSessionRecording(): void {
    run((posthog) => posthog.startSessionRecording());
  },
  stopSessionRecording(): void {
    run((posthog) => posthog.stopSessionRecording());
  },
};

export type { CaptureResult };
