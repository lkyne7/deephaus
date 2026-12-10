// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const limit = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: () => ({ select: () => ({ eq: () => ({ limit }) }) }) }),
}));

import { AppShellUserProvider, type AppShellUser } from "@/lib/client-cache/user-context";
import { useFirstSession, type FirstSession } from "@/lib/onboarding/first-session";

const NEW_USER: AppShellUser = {
  id: "u1",
  displayName: "Sam",
  plan: "basic",
  setup: { goal: "school", daily_minutes: 20, exam_date: null },
};

let root: Root;
let seen: FirstSession | null;
let markSeen: () => void;

function Probe({ active }: { active: boolean }) {
  [seen, markSeen] = useFirstSession(active);
  return null;
}

async function open(user: AppShellUser, active = true) {
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <AppShellUserProvider value={user}>
        <Probe active={active} />
      </AppShellUserProvider>,
    ),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const data = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) },
  });
  limit.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
});

const logs = (count: number) => ({ data: Array.from({ length: count }, (_, id) => ({ id })), error: null });

it("is the first session until five cards have been graded", async () => {
  limit.mockResolvedValue(logs(0));
  await open(NEW_USER);
  expect(seen).toEqual({ neverGraded: true });

  limit.mockResolvedValue(logs(3));
  await open(NEW_USER);
  expect(seen).toEqual({ neverGraded: false });

  limit.mockResolvedValue(logs(5));
  await open(NEW_USER);
  expect(seen).toBeNull();
});

it("does not come back once the plan was shown", async () => {
  limit.mockResolvedValue(logs(2));
  await open(NEW_USER);
  markSeen();
  await open(NEW_USER);
  expect(seen).toBeNull();
});

it("leaves accounts from before this setup, exam sessions and failed checks alone", async () => {
  limit.mockResolvedValue(logs(0));
  await open({ ...NEW_USER, setup: null });
  expect(seen).toBeNull();
  await open(NEW_USER, false);
  expect(seen).toBeNull();
  expect(limit).not.toHaveBeenCalled();
  limit.mockResolvedValue({ data: null, error: { message: "offline" } });
  await open(NEW_USER);
  expect(seen).toBeNull();
});
