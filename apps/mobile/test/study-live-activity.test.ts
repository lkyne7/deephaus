// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type FakeActivity = { end: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
const state = vi.hoisted(() => ({
  started: [] as FakeActivity[],
  instances: [] as FakeActivity[],
}));
vi.mock("expo-widgets", () => ({ after: (date: Date) => ({ after: date }) }));
vi.mock("@/lib/live-activities/support", () => ({
  liveActivitiesSupported: true,
  warnLiveActivity: () => undefined,
}));
vi.mock("@/lib/live-activities/study-session-activity", () => ({
  getStudySessionActivityFactory: () => ({
    getInstances: () => state.instances,
    start: () => {
      const activity = {
        end: vi.fn(async () => undefined),
        update: vi.fn(async () => undefined),
      };
      state.started.push(activity);
      return activity;
    },
  }),
}));

import {
  endOrphanedStudyActivities,
  useStudyLiveActivity,
  type StudyLiveActivityState,
} from "@/lib/live-activities/use-study-live-activity";

const session = (overrides: Partial<StudyLiveActivityState> = {}): StudyLiveActivityState => ({
  kind: "review",
  title: "Biology",
  done: 0,
  remaining: 2,
  grades: { again: 0, hard: 0, good: 0, easy: 0 },
  startedAt: 1_000,
  status: "active",
  url: "dekki://study/bio",
  ...overrides,
});

let root: Root;
function Harness({ value }: { value: StudyLiveActivityState | null }) {
  useStudyLiveActivity(value);
  return null;
}
async function render(value: StudyLiveActivityState | null) {
  await act(async () => {
    root.render(createElement(Harness, { value }));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  state.started.length = 0;
  state.instances = [];
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

it("takes the activity down when the session ends with nothing to sum up", async () => {
  await render(session());
  expect(state.started).toHaveLength(1);

  // Its last cards were suspended ungraded: the screen passes null.
  await render(null);
  expect(state.started[0].end).toHaveBeenCalledWith("immediate");

  // Studying again from the same screen starts a fresh one.
  await render(session());
  expect(state.started).toHaveLength(2);
});

it("leaves a finished session's summary up when the screen then has nothing to show", async () => {
  await render(session());
  await render(session({ done: 2, remaining: 0, status: "complete", now: 61_000 }));
  expect(state.started[0].end).toHaveBeenCalledTimes(1);
  expect(state.started[0].end.mock.calls[0][0]).not.toBe("immediate");

  await render(null);
  expect(state.started[0].end).toHaveBeenCalledTimes(1);
});

it("clears a killed session's activity once per launch", () => {
  const orphan = { end: vi.fn(async () => undefined), update: vi.fn() };
  state.instances = [orphan];
  endOrphanedStudyActivities();
  expect(orphan.end).toHaveBeenCalledWith("immediate");

  // Later calls must not touch a session that has started since.
  endOrphanedStudyActivities();
  expect(orphan.end).toHaveBeenCalledTimes(1);
});
