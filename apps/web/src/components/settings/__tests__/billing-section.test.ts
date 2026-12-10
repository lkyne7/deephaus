import { describe, expect, it } from "vitest";
import { hasPaidSubscription, normalizeBillingStatus, priceCurrencyNote } from "@/components/settings/billing-section";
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

describe("billing section: currency of the prices", () => {
  it("names the currency of the plans on show", () => {
    const priced = (currency: string) =>
      [{ rcPackage: { webBillingProduct: { price: { currency } } } }] as unknown as Parameters<typeof priceCurrencyNote>[0];
    expect(priceCurrencyNote(priced("USD"))).toBe("Prices are in USD.");
    expect(priceCurrencyNote(priced("CAD"))).toBe("Prices are in CAD.");
    expect(priceCurrencyNote([])).toBeNull();
  });
});

describe("billing section: usage limit", () => {
  it("reads the percent used and reset time from the server's usage field", () => {
    const billing = status({
      plan: "plus",
      usage: { percentUsed: 42, resetsAt: "2027-01-01T00:00:00.000Z", limitReached: false },
      credits: { allowance: 100, used: 40, reserved: 2, remaining: 58 },
    });
    expect(billing.usage).toEqual({ percentUsed: 42, resetsAt: "2027-01-01T00:00:00.000Z", limitReached: false });
  });

  it("works out a share from an older server's credit numbers without keeping them", () => {
    const billing = status({
      plan: "basic",
      credits: { allowance: 250, used: 250, reserved: 0, remaining: 0, periodEnd: "2027-01-01" },
    });
    expect(billing.usage).toEqual({ percentUsed: 100, resetsAt: "2027-01-01", limitReached: true });
    expect(billing).not.toHaveProperty("credits");
  });
});
