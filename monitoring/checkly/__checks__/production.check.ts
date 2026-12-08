import * as path from "node:path";
import {
  BrowserCheck,
  EmailAlertChannel,
  Frequency,
  RetryStrategyBuilder,
  SlackAlertChannel,
  UrlAssertionBuilder,
  UrlMonitor,
  type AlertChannel,
} from "checkly/constructs";

/**
 * Scheduled production checks. `pnpm monitor:deploy` sends this file to
 * Checkly; docs/monitoring.md has the setup. Alert addresses come from the
 * environment at deploy time so none live in git.
 */
const BASE_URL = (process.env.MONITOR_BASE_URL ?? "https://www.deephaus.ai").replace(/\/+$/, "");

const alertChannels: AlertChannel[] = [];
if (process.env.CHECKLY_ALERT_EMAIL) {
  alertChannels.push(
    new EmailAlertChannel("alert-email", {
      address: process.env.CHECKLY_ALERT_EMAIL,
      sendFailure: true,
      sendRecovery: true,
      sendDegraded: false,
    }),
  );
}
if (process.env.CHECKLY_SLACK_WEBHOOK_URL) {
  alertChannels.push(
    new SlackAlertChannel("alert-slack", {
      url: new URL(process.env.CHECKLY_SLACK_WEBHOOK_URL),
      sendFailure: true,
      sendRecovery: true,
      sendDegraded: false,
    }),
  );
}

/** One retry from another region before alerting, so a single network blip doesn't page anyone. */
const retryOnce = RetryStrategyBuilder.linearStrategy({
  baseBackoffSeconds: 30,
  maxRetries: 1,
  maxDurationSeconds: 300,
  sameRegion: false,
});

const shared = {
  locations: ["us-east-1", "eu-west-2"] as const,
  tags: ["production"],
  alertChannels,
  retryStrategy: retryOnce,
};

// Database reachable and both Render workers sending heartbeats (app/api/health).
new UrlMonitor("production-health", {
  ...shared,
  locations: [...shared.locations],
  name: "Health: database + workers",
  frequency: Frequency.EVERY_1M,
  degradedResponseTime: 3_000,
  maxResponseTime: 10_000,
  request: {
    url: `${BASE_URL}/api/health`,
    followRedirects: false,
    assertions: [UrlAssertionBuilder.statusCode().equals(200)],
  },
});

new UrlMonitor("production-home", {
  ...shared,
  locations: [...shared.locations],
  name: "Home page",
  frequency: Frequency.EVERY_5M,
  degradedResponseTime: 3_000,
  maxResponseTime: 15_000,
  request: {
    url: `${BASE_URL}/`,
    followRedirects: true,
    assertions: [UrlAssertionBuilder.statusCode().lessThan(400)],
  },
});

new UrlMonitor("production-login", {
  ...shared,
  locations: [...shared.locations],
  name: "Sign-in page",
  frequency: Frequency.EVERY_5M,
  degradedResponseTime: 3_000,
  maxResponseTime: 15_000,
  request: {
    url: `${BASE_URL}/login`,
    followRedirects: true,
    assertions: [UrlAssertionBuilder.statusCode().equals(200)],
  },
});

// Signs in as the monitor account and opens each main page in a real browser.
new BrowserCheck("production-journey", {
  ...shared,
  locations: [...shared.locations],
  name: "Journey: sign in + main pages",
  frequency: Frequency.EVERY_10M,
  code: { entrypoint: path.join(__dirname, "production-journey.spec.ts") },
  // MONITOR_SIGN_IN_SECRET is a Checkly environment variable marked secret.
  environmentVariables: [{ key: "MONITOR_BASE_URL", value: BASE_URL }],
});
