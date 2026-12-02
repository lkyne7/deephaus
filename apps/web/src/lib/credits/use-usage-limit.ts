"use client";

import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";
import { usageLimitMessage } from "@/lib/credits/exhausted-message";

/**
 * Copy for a reached usage limit: when it resets, and an upgrade offer unless
 * the person is already on the largest plan.
 */
export function useUsageLimitCopy(): { message: string; actionLabel: string; canUpgrade: boolean } {
  const plan = useOptionalAppShellUser()?.plan ?? "basic";
  const canUpgrade = plan !== "pro";
  return {
    message: usageLimitMessage({ canUpgrade }),
    actionLabel: canUpgrade ? "Upgrade" : "View usage",
    canUpgrade,
  };
}
