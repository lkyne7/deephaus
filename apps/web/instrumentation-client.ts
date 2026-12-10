import { scheduleAnalytics } from "@/lib/analytics/client";

// Runs once in the browser before the app hydrates. PostHog itself (pageviews,
// session replay, unhandled exceptions) is downloaded after the page has
// loaded, so it no longer stands between the visitor and an interactive page;
// see lib/analytics/client.ts for its settings.
scheduleAnalytics();
