import { isUsageLimitMessage, usageLimitReachedMessage } from "@deephaus/shared";

/**
 * Client-safe detection of a reached AI usage limit from an error string: the
 * server's "You've reached your usage limit" message, its
 * `AI_CREDITS_EXHAUSTED` code, and the older "credits exhausted" wording still
 * saved on past jobs. All render as the usage-limit notice with an upgrade
 * offer where one applies.
 */
export function isAiCreditsExhaustedMessage(message: string | null | undefined): boolean {
  return isUsageLimitMessage(message);
}

/** First day of next UTC month: when the monthly usage limit resets. */
export function nextUsageReset(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

/** "You've reached your usage limit. It resets on Jan 1." plus an upgrade line when it applies. */
export function usageLimitMessage(options: { canUpgrade?: boolean } = {}): string {
  return usageLimitReachedMessage({ resetsAt: nextUsageReset(), canUpgrade: options.canUpgrade });
}
