import { describe, expect, it } from "vitest";
import { hasPaidSubscription, normalizeBillingStatus } from "@/components/settings/billing-section";
import type { BillingStatus } from "@/lib/billing/server";

const status = (fields: Record<string, unknown>) => normalizeBillingStatus(fields as unknown as BillingStatus);

describe("billing section: is there a subscription to manage?", () => {
  it("counts a billing issue in its grace period, so the plan card manages it instead of selling another", () => {
    const billing = status({ plan: "pro", status: "billing_issue", isActive: true });
    expect(billing.isActive).toBe(true);
    expect(hasPaidSubscription(billing)).toBe(true);
  });

  it("goes by the server's isActive rather than the status name", () => {
    expect(hasPaidSubscription(status({ plan: "plus", status: "trialing", isActive: true }))).toBe(true);
    expect(hasPaidSubscription(status({ plan: "pro", status: "active", isActive: false }))).toBe(false);
  });

  it("falls back to the statuses the server treats as paid access when isActive is missing", () => {
    expect(hasPaidSubscription(status({ plan: "pro", status: "billing_issue" }))).toBe(true);
    expect(hasPaidSubscription(status({ plan: "pro", status: "expired" }))).toBe(false);
  });

  it("has nothing to manage on the free plan or before billing loads", () => {
    expect(hasPaidSubscription(status({ plan: "basic", status: "inactive", isActive: false }))).toBe(false);
    expect(hasPaidSubscription(null)).toBe(false);
  });
});
