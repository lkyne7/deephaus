// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  sendEmailCodeAction: vi.fn(),
  signInAction: vi.fn(),
  verifyEmailCodeAction: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/analytics/client", () => ({ analytics: { capture: vi.fn() } }));
vi.mock("@/lib/auth-actions", () => actions);
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/components/theme-provider", () => ({ ThemeToggle: () => null }));
// The animated card stack beside the form is decoration and needs IntersectionObserver.
vi.mock("@/components/landing/study-deck", () => ({ StudyDeck: () => null }));

import { AuthForm } from "@/components/auth-form";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.resetAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("says a cancelled Google or Apple sign-in didn't finish, not that a link expired", async () => {
  await act(async () => root.render(<AuthForm mode="login" failure="auth" />));
  expect(host.querySelector(".notice-error")?.textContent).toContain("Sign-in didn't finish");
});

it("says so when a new code could not be sent", async () => {
  actions.sendEmailCodeAction.mockResolvedValueOnce({}).mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => root.render(<AuthForm mode="login" />));
  await act(async () => {
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  for (let second = 0; second < 120 && !host.textContent!.includes("Send a new code"); second += 1) {
    await act(async () => vi.advanceTimersByTime(1000));
  }
  const resend = [...host.querySelectorAll("button")].find((button) => button.textContent === "Send a new code")!;
  await act(async () => resend.click());
  expect(host.querySelector(".notice-error")?.textContent).toContain("Check your connection");
});
