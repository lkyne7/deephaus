// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  completeOnboardingAction: vi.fn(),
  generateOnboardingDeckAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
vi.mock("@/components/theme-provider", () => ({ ThemeToggle: () => null }));
vi.mock("@/lib/onboarding/actions", () => actions);
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/offline/db", () => ({ teardownPowerSync: vi.fn(), waitForPowerSyncUploads: vi.fn() }));
vi.mock("@/lib/notifications/client", () => ({ releaseThisDeviceBeforeSignOut: vi.fn() }));
vi.mock("@/lib/study/review-cache", () => ({ clearReviewQueueCache: vi.fn() }));

import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { ONBOARDING_STEPS } from "@/lib/onboarding/types";

let root: Root;
let host: HTMLDivElement;

async function open(step: (typeof ONBOARDING_STEPS)[number]) {
  await act(async () => {
    root.render(<OnboardingFlow initialStep={ONBOARDING_STEPS.indexOf(step)} />);
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label || candidate.getAttribute("aria-label") === label,
  );
  if (!match) throw new Error(`No "${label}" button in: ${host.textContent}`);
  return match;
}

async function click(label: string) {
  await act(async () => {
    button(label).click();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("Skip on the source step finishes without generating a deck", async () => {
  await open("source");
  await click("Skip");

  expect(actions.generateOnboardingDeckAction).not.toHaveBeenCalled();
  expect(host.textContent).toContain("You're ready to start");
  expect(host.textContent).not.toContain("Your first deck is ready");
  expect(button("Make a deck")).toBeTruthy();
  expect(button("Go to Home")).toBeTruthy();
});

it("a failed generation can be left behind instead of trapping the person in onboarding", async () => {
  actions.generateOnboardingDeckAction.mockResolvedValue({ error: "AI card generation isn't configured on this server." });
  await open("source");
  await click("Generate deck");

  expect(actions.generateOnboardingDeckAction).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("AI card generation isn't configured on this server.");

  await click("Continue without a deck");
  expect(host.textContent).toContain("You're ready to start");
  expect(host.textContent).not.toContain("isn't configured");
  expect(actions.generateOnboardingDeckAction).toHaveBeenCalledTimes(1);
});

it("going back from a failed generation clears the error, so the next try runs", async () => {
  actions.generateOnboardingDeckAction.mockResolvedValue({ error: "Generation failed." });
  await open("source");
  await click("Generate deck");
  await click("Go back");
  expect(host.textContent).not.toContain("Generation failed.");

  await click("Generate deck");
  expect(actions.generateOnboardingDeckAction).toHaveBeenCalledTimes(2);
});
