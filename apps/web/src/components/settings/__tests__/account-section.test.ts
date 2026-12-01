import { describe, expect, it } from "vitest";
import {
  isRenewingSubscriptionRefusal,
  RENEWING_SUBSCRIPTION_CONFIRM,
} from "@/components/settings/account-section";

describe("deleting an account with a subscription that still renews", () => {
  it("recognises the server's refusal, which needs its own confirmation", () => {
    expect(isRenewingSubscriptionRefusal(409, { error: "…", code: "ACTIVE_SUBSCRIPTION_RENEWS" })).toBe(true);
  });

  it("treats every other failure as a failure", () => {
    expect(isRenewingSubscriptionRefusal(409, { code: "SOMETHING_ELSE" })).toBe(false);
    expect(isRenewingSubscriptionRefusal(503, { code: "ACTIVE_SUBSCRIPTION_RENEWS" })).toBe(false);
    expect(isRenewingSubscriptionRefusal(409, null)).toBe(false);
    expect(isRenewingSubscriptionRefusal(409, "ACTIVE_SUBSCRIPTION_RENEWS")).toBe(false);
  });

  it("says the subscription keeps charging and where to cancel it", () => {
    expect(RENEWING_SUBSCRIPTION_CONFIRM).toMatch(/does not cancel/);
    expect(RENEWING_SUBSCRIPTION_CONFIRM).toMatch(/Manage subscription/);
  });
});
