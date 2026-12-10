import { describe, expect, it } from "vitest";
import { placePopover, productTourSteps, shouldOfferProductTour } from "@/lib/onboarding/product-tour";

describe("shouldOfferProductTour", () => {
  it("offers the tour to accounts that went through the current setup", () => {
    expect(shouldOfferProductTour({ user_metadata: { onboarding: { goal: "exam", daily_minutes: 20 } } })).toBe(true);
  });

  it("does not offer it again once it was finished or skipped", () => {
    expect(
      shouldOfferProductTour({
        user_metadata: { onboarding: { daily_minutes: 20 }, product_tour: { status: "skipped" } },
      }),
    ).toBe(false);
  });

  it("leaves accounts from the old setup, and accounts with no setup, alone", () => {
    expect(shouldOfferProductTour({ user_metadata: { onboarding: { daily: 20, goal: "exam" } } })).toBe(false);
    expect(shouldOfferProductTour({ user_metadata: {} })).toBe(false);
    expect(shouldOfferProductTour(null)).toBe(false);
  });
});

describe("productTourSteps", () => {
  it("starts with the day once there are cards, and names the search shortcut", () => {
    const steps = productTourSteps("Ctrl K", { hasCards: true });
    expect(steps[0].target).toBeUndefined();
    expect(steps[1].id).toBe("today");
    expect(steps.at(-1)?.body).toContain("Ctrl K");
  });

  it("ends on making the first cards when there are none", () => {
    const steps = productTourSteps("Ctrl K", { hasCards: false });
    expect(steps.map((step) => step.id)).not.toContain("today");
    expect(steps.filter((step) => step.target === "home-composer")).toHaveLength(1);
    expect(steps.at(-1)?.id).toBe("first-cards");
  });
});

describe("placePopover", () => {
  const viewport = { width: 1200, height: 800 };
  const popover = { width: 320, height: 160 };

  it("centres a step with nothing to point at", () => {
    expect(placePopover(null, popover, viewport)).toEqual({ top: 320, left: 440, side: "center" });
  });

  it("goes to the right of a sidebar item", () => {
    const placed = placePopover({ top: 200, left: 8, width: 240, height: 32 }, popover, viewport);
    expect(placed.side).toBe("right");
    expect(placed.left).toBe(8 + 240 + 14);
    expect(placed.top).toBe(200 + 16 - 80);
  });

  it("goes below a wide element, or above it near the bottom", () => {
    expect(placePopover({ top: 100, left: 300, width: 800, height: 120 }, popover, viewport).side).toBe("bottom");
    expect(placePopover({ top: 560, left: 300, width: 800, height: 120 }, popover, viewport).side).toBe("top");
  });

  it("stays inside the window", () => {
    const placed = placePopover({ top: 760, left: 8, width: 240, height: 32 }, popover, viewport);
    expect(placed.top).toBe(800 - 160 - 12);
  });
});
