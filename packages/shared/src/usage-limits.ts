/**
 * AI usage limits as people see them: a share of the plan's limit and when it
 * resets, the way Claude shows usage. What each AI action costs stays on the
 * server; nothing here (or in any screen) shows an amount per action.
 */

/** What the billing status API reports about AI usage. */
export type AiUsageStatus = {
  /** Whole percent of the current limit used or held by work in progress, 0 to 100. */
  percentUsed: number;
  /** When the current limit resets, as an ISO timestamp. */
  resetsAt: string;
  /** True once nothing more fits under the limit until it resets. */
  limitReached: boolean;
};

export const USAGE_LIMIT_REACHED_TEXT = "You've reached your usage limit.";

/**
 * Whole percent of a limit used. Any use shows at least 1%, so a meter never
 * reads 0% after an action, and only a full limit reads 100%.
 */
export function usagePercent(used: number, limit: number): number {
  if (!(limit > 0)) return used > 0 ? 100 : 0;
  if (!(used > 0)) return 0;
  if (used >= limit) return 100;
  return Math.min(99, Math.max(1, Math.round((used / limit) * 100)));
}

function asDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * "at 3:00 PM" within a day, "Tuesday at 3:00 PM" within a week, otherwise
 * "on Jan 1". Shown after "Resets" or "It resets".
 */
export function formatUsageReset(
  resetsAt: string | Date | null | undefined,
  now: Date = new Date(),
  timeZone?: string,
): string | null {
  const date = asDate(resetsAt);
  if (!date) return null;
  const ms = date.getTime() - now.getTime();
  const zone = timeZone ? { timeZone } : {};
  const time = () => date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...zone });
  const day = (d: Date) => d.toLocaleDateString("en-US", { year: "numeric", month: "numeric", day: "numeric", ...zone });
  if (ms <= 24 * 60 * 60 * 1000 && day(date) === day(now)) return `at ${time()}`;
  if (ms <= 6 * 24 * 60 * 60 * 1000) {
    return `${date.toLocaleDateString("en-US", { weekday: "long", ...zone })} at ${time()}`;
  }
  const onDay = `on ${date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...zone })}`;
  // A reset at local midnight reads as just the day; otherwise give the time,
  // since a UTC-midnight reset falls on the evening before west of UTC.
  return time() === "12:00 AM" ? onDay : `${onDay} at ${time()}`;
}

/** "Resets on Jan 1", or null when the reset time is unknown. */
export function usageResetLabel(
  resetsAt: string | Date | null | undefined,
  now: Date = new Date(),
): string | null {
  const when = formatUsageReset(resetsAt, now);
  return when ? `Resets ${when}` : null;
}

/** "42% of your usage limit used". */
export function usagePercentLabel(percentUsed: number): string {
  return `${Math.max(0, Math.min(100, Math.round(percentUsed)))}% of your usage limit used`;
}

/**
 * "You've reached your usage limit. It resets on Jan 1." and, when the person
 * can move to a bigger plan, "Upgrade for a higher limit."
 */
export function usageLimitReachedMessage(
  options: { resetsAt?: string | Date | null; canUpgrade?: boolean; now?: Date; timeZone?: string } = {},
): string {
  const when = formatUsageReset(options.resetsAt, options.now, options.timeZone);
  return [
    USAGE_LIMIT_REACHED_TEXT,
    when ? `It resets ${when}.` : null,
    options.canUpgrade ? "Upgrade for a higher limit." : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * True for an error that means the usage limit was reached: the new wording,
 * the server's `AI_CREDITS_EXHAUSTED` code, and the older "credits exhausted"
 * strings still saved on past jobs and sent by workers not yet redeployed.
 */
export function isUsageLimitMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  return (
    message.includes("AI_CREDITS_EXHAUSTED") ||
    /usage limit/i.test(message) ||
    /credits (are )?exhausted/i.test(message) ||
    /out of (ai )?credits/i.test(message)
  );
}

/**
 * Usage from a billing status response: its `usage` field, or for a server
 * from before usage limits, the share its `credits` field implies.
 */
export function billingUsage(status: {
  usage?: Partial<AiUsageStatus> | null;
  credits?: { allowance?: number; used?: number; reserved?: number; periodEnd?: string | null } | null;
}): AiUsageStatus {
  const usage = status.usage;
  if (usage && typeof usage.percentUsed === "number") {
    const percentUsed = Math.max(0, Math.min(100, Math.round(usage.percentUsed)));
    return {
      percentUsed,
      resetsAt: usage.resetsAt ?? "",
      limitReached: usage.limitReached ?? percentUsed >= 100,
    };
  }
  const credits = status.credits ?? {};
  const percentUsed = usagePercent((credits.used ?? 0) + (credits.reserved ?? 0), credits.allowance ?? 0);
  return { percentUsed, resetsAt: credits.periodEnd ?? "", limitReached: percentUsed >= 100 };
}

/**
 * Each plan's usage limit as a multiple of Basic's, the only way limits are
 * described to people. Must match the ratio of the server's plan allowances
 * (apps/web/src/lib/billing/plans.ts; a test checks it).
 */
export const PLAN_USAGE_MULTIPLE = { basic: 1, plus: 20, pro: 50 } as const;

/** "20× the usage of Basic", or "Standard usage limit" for Basic. */
export function planUsageLabel(plan: keyof typeof PLAN_USAGE_MULTIPLE): string {
  const multiple = PLAN_USAGE_MULTIPLE[plan] ?? 1;
  return multiple > 1 ? `${multiple}× the usage of Basic` : "Standard usage limit";
}
