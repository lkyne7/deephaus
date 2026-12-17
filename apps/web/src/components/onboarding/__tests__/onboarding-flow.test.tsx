// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ completeOnboardingAction: vi.fn() }));
const auth = vi.hoisted(() => ({ refreshSession: vi.fn(), getUser: vi.fn() }));
const capture = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/analytics/client", () => ({ analytics: { capture } }));
vi.mock("@/components/theme-provider", () => ({ ThemeToggle: () => null }));
vi.mock("@/lib/onboarding/actions", () => actions);
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth }) }));
vi.mock("@/lib/offline/db", () => ({ teardownPowerSync: vi.fn(), waitForPowerSyncUploads: vi.fn() }));
vi.mock("@/lib/notifications/client", () => ({ releaseThisDeviceBeforeSignOut: vi.fn() }));
vi.mock("@/lib/study/review-cache", () => ({ clearReviewQueueCache: vi.fn() }));

import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { ONBOARDING_STEPS } from "@/lib/onboarding/types";

let root: Root;
let host: HTMLDivElement;
const assign = vi.fn();

async function open(step: (typeof ONBOARDING_STEPS)[number]) {
  await act(async () => {
    root.render(<OnboardingFlow initialStep={ONBOARDING_STEPS.indexOf(step)} />);
  });
}

function button(label: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find(
    (candidate) =>
      candidate.textContent?.trim() === label ||
      candidate.getAttribute("aria-label") === label ||
      candidate.querySelector(".title")?.textContent === label,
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
  actions.completeOnboardingAction.mockResolvedValue({ ok: true });
  auth.refreshSession.mockResolvedValue({ error: null });
  auth.getUser.mockResolvedValue({
    data: { user: { created_at: "2026-12-01T00:00:00Z", user_metadata: { onboarding_completed: true } } },
    error: null,
  });
  Object.defineProperty(window, "location", { value: { assign }, writable: true });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("asks for the exam date, and lets the person go on without one", async () => {
  await open("goal");
  await click("An exam");
  expect(button("Exam date: Pick a date").disabled).toBe(false);
  expect(button("Continue").disabled).toBe(true);

  const unsure = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => unsure.click());
  expect(button("Continue").disabled).toBe(false);
  expect(button("Exam date: Pick a date").disabled).toBe(true);

  await click("A language");
  expect(host.querySelector(".dh-date")).toBeNull();
});

it("saves the exam date picked from the calendar", async () => {
  await open("goal");
  await click("Exam date: Pick a date");
  await click("Next month");
  const day = host.querySelector<HTMLButtonElement>("[data-date]:not(:disabled)")!;
  const picked = day.dataset.date;
  await act(async () => day.click());
  await click("Continue");
  await click("Continue");
  expect(actions.completeOnboardingAction).toHaveBeenCalledWith({ goal: "exam", minutes: 20, examDate: picked, targetExam: null });
});

it("asks which exam for the exam goal and saves the one picked", async () => {
  await open("goal");
  const trigger = host.querySelector<HTMLButtonElement>("#onboarding-target-exam")!;
  expect(trigger.textContent).toContain("Something else");
  await act(async () => trigger.click());
  const option = [...host.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")].find(
    (item) => item.querySelector(".dh-menu-item__label")?.textContent === "USMLE Step 1",
  )!;
  await act(async () => option.click());
  expect(trigger.textContent).toContain("USMLE Step 1");
  await act(async () => host.querySelector<HTMLInputElement>(".onboarding-date-unsure input")!.click());
  await click("Continue");
  await click("Continue");
  expect(actions.completeOnboardingAction).toHaveBeenCalledWith(
    expect.objectContaining({ goal: "exam", targetExam: "usmle_step1" }),
  );
});

it("shows what a daily time budget becomes, then saves it and opens Home", async () => {
  await open("minutes");
  await click("30 minutes");
  expect(host.textContent).toContain("12 new cards a day");
  expect(host.textContent).toContain("~30 min");

  await click("Continue");
  expect(actions.completeOnboardingAction).toHaveBeenCalledWith({ goal: "exam", minutes: 30, examDate: null, targetExam: null });
  expect(assign).toHaveBeenCalledWith("/dashboard");
  expect(capture).toHaveBeenCalledWith("onboarding_completed", expect.objectContaining({ minutes: 30 }));
});

it("Skip on the time question still finishes with the default", async () => {
  await open("minutes");
  await click("Skip");
  expect(actions.completeOnboardingAction).toHaveBeenCalledWith(expect.objectContaining({ minutes: 20 }));
  expect(capture).toHaveBeenCalledWith("onboarding_skipped", expect.objectContaining({ step: "minutes" }));
  expect(assign).toHaveBeenCalledWith("/dashboard");
});

it("stays put with a message when saving fails", async () => {
  actions.completeOnboardingAction.mockResolvedValue({ error: "Auth down" });
  await open("minutes");
  await click("Continue");
  expect(host.textContent).toContain("Auth down");
  expect(assign).not.toHaveBeenCalled();
});
