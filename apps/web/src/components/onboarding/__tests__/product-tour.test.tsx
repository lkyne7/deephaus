// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ pathname: "/dashboard", search: "" }));
const finishProductTourAction = vi.hoisted(() => vi.fn());
const capture = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
}));
vi.mock("@/lib/analytics/client", () => ({ analytics: { capture } }));
vi.mock("@/lib/onboarding/actions", () => ({ finishProductTourAction }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { refreshSession: () => Promise.resolve() } }),
}));

import { ProductTour } from "@/components/onboarding/product-tour";

const TARGETS = ["home-today", "home-composer", "nav-create", "nav-decks", "nav-exams", "nav-community", "nav-insights", "account"];

// Node's own (empty) localStorage hides jsdom's, so give the window a simple one.
function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, String(value)),
  };
}

let root: Root;
let host: HTMLDivElement;
let page: HTMLDivElement;

function addTargets(targets: string[]) {
  for (const id of targets) {
    const node = document.createElement("div");
    node.dataset.tour = id;
    node.scrollIntoView = () => undefined;
    node.getBoundingClientRect = () => ({ top: 10, left: 10, width: 100, height: 30, right: 110, bottom: 40, x: 10, y: 10, toJSON: () => ({}) });
    page.appendChild(node);
  }
}

function dialog() {
  return document.querySelector('[role="dialog"]');
}

function button(text: string): HTMLButtonElement {
  const match = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) =>
    b.textContent?.includes(text),
  );
  if (!match) throw new Error(`No "${text}" button in: ${dialog()?.textContent}`);
  return match;
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  vi.clearAllMocks();
  Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true });
  nav.pathname = "/dashboard";
  nav.search = "";
  finishProductTourAction.mockResolvedValue({ ok: true });
  page = document.createElement("div");
  host = document.createElement("div");
  document.body.append(page, host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  page.remove();
  vi.useRealTimers();
});

it("starts on Home after setup, walks every step and saves it as completed", async () => {
  addTargets(TARGETS);
  await act(async () => root.render(<ProductTour autoStart userId="u1" />));
  expect(dialog()).toBeNull();
  await advance(700);

  expect(dialog()?.textContent).toContain("Welcome to Dekki");
  await act(async () => button("Show me around").click());
  expect(dialog()?.textContent).toContain("Your day starts here");
  expect(dialog()?.textContent).toContain("1 of 8");

  for (let i = 0; i < 7; i++) await act(async () => button("Next").click());
  expect(dialog()?.textContent).toContain("Settings and help");
  await act(async () => button("Done").click());

  expect(dialog()).toBeNull();
  expect(finishProductTourAction).toHaveBeenCalledWith("completed");
  expect(window.localStorage.getItem("dekki:product-tour:v1:u1")).toBe("completed");
});

it("with no cards yet, ends on the box that makes them and leaves the cursor there", async () => {
  addTargets(TARGETS.filter((id) => id !== "home-today"));
  await act(async () => root.render(<ProductTour autoStart userId="u1" />));
  await advance(700 + 1300);
  await act(async () => button("Show me around").click());
  expect(dialog()?.textContent).toContain("Create");
  expect(dialog()?.textContent).toContain("1 of 7");

  const input = document.createElement("textarea");
  page.querySelector('[data-tour="home-composer"]')!.appendChild(input);
  for (let i = 0; i < 6; i++) await act(async () => button("Next").click());
  expect(dialog()?.textContent).toContain("Now make your first cards");
  await act(async () => button("Done").click());
  expect(document.activeElement).toBe(input);
});

it("Escape skips the tour and keeps the key from the page", async () => {
  addTargets(TARGETS);
  const pageKeys = vi.fn();
  window.addEventListener("keydown", pageKeys);
  await act(async () => root.render(<ProductTour autoStart userId="u1" />));
  await advance(700);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  window.removeEventListener("keydown", pageKeys);

  expect(pageKeys).not.toHaveBeenCalled();
  expect(dialog()).toBeNull();
  expect(finishProductTourAction).toHaveBeenCalledWith("skipped");
});

it("does not start on other pages, or once this browser has seen it", async () => {
  addTargets(TARGETS);
  nav.pathname = "/welcome";
  await act(async () => root.render(<ProductTour autoStart userId="u1" />));
  await advance(4000);
  expect(dialog()).toBeNull();

  window.localStorage.setItem("dekki:product-tour:v1:u1", "skipped");
  nav.pathname = "/dashboard";
  await act(async () => root.render(<ProductTour autoStart userId="u1" />));
  await advance(4000);
  expect(dialog()).toBeNull();
});

it("replays from ?tour=1 without saving the account flag again", async () => {
  addTargets(TARGETS);
  nav.search = "tour=1";
  await act(async () => root.render(<ProductTour autoStart={false} userId="u1" />));
  await advance(10);
  expect(dialog()?.textContent).toContain("Welcome to Dekki");
  await act(async () => button("Not now").click());
  expect(finishProductTourAction).not.toHaveBeenCalled();
});

it.each([
  ["Not now", () => button("Not now").click()],
  ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
])("stays closed after leaving a replay with %s, and can be asked for again", async (_name, leave) => {
  addTargets(TARGETS);
  nav.search = "tour=1";
  await act(async () => root.render(<ProductTour autoStart={false} userId="u1" />));
  await advance(10);
  expect(dialog()).not.toBeNull();

  // The router can still report ?tour=1 when the tour closes.
  await act(async () => void leave());
  await advance(5000);
  expect(dialog()).toBeNull();

  nav.search = "";
  await act(async () => root.render(<ProductTour autoStart={false} userId="u1" />));
  nav.search = "tour=1";
  await act(async () => root.render(<ProductTour autoStart={false} userId="u1" />));
  await advance(10);
  expect(dialog()).not.toBeNull();
});

it("drops ?tour=1 in a way the Next router notices", async () => {
  addTargets(TARGETS);
  nav.search = "tour=1";
  // Next ignores replaceState calls that carry its own history state.
  window.history.replaceState({ __NA: true }, "", "/dashboard?tour=1");
  const replaceState = vi.spyOn(window.history, "replaceState");
  await act(async () => root.render(<ProductTour autoStart={false} userId="u1" />));
  expect(replaceState).toHaveBeenCalledWith(null, "", "/dashboard");
  replaceState.mockRestore();
});
