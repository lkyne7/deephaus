// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "a" }, access_token: "token-a" } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  }),
}));
vi.mock("@deephaus/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/shared")>()),
  fetchWithDeadline: mock.fetch,
}));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));

import { BackgroundTasksProvider, useBackgroundTasks } from "@/lib/background-tasks/context";

type Reply = Response | Promise<Response>;

/** A response the test hands over when it chooses to. */
function held() {
  let release!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { response, release };
}

let root: Root;
let actions!: ReturnType<typeof useBackgroundTasks>;
/** Requests made, as "METHOD path". */
let requests: string[];

/** Answer each request by method and path; anything unlisted is a test mistake. */
function serve(routes: Record<string, () => Reply>) {
  mock.fetch.mockImplementation((url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    requests.push(key);
    const route = routes[key];
    if (!route) throw new Error(`Unexpected request: ${key}`);
    return Promise.resolve(route());
  });
}

const job = (id: string, status: string, fields: Record<string, unknown> = {}) =>
  Response.json({ id, status, progress: 50, ...fields });
const started = (id: string) => Response.json({ job: { id, status: "pending" }, cards: [] }, { status: 202 });

/** One answer per call, in order: the run asks for a job per source. */
function inTurn(...replies: Array<() => Reply>) {
  let call = 0;
  return () => replies[call++]!();
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, { timeout: 3000 });
  });
}

const run = () =>
  actions.startMultiSourceGeneration({
    projectId: "deck-1",
    deckName: "Biology",
    settings: {},
    sources: [
      { id: "src-1", title: "Ch1.pdf" },
      { id: "src-2", title: "Ch2.pdf" },
    ],
  });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  requests = [];
  mock.fetch.mockReset();
  function Consumer() {
    actions = useBackgroundTasks();
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <BackgroundTasksProvider>
        <Consumer />
      </BackgroundTasksProvider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
});

it("keeps every source's job on the task, and what each run left out", async () => {
  serve({
    "POST /api/generate": inTurn(
      () => started("job-1"),
      () => started("job-2"),
    ),
    "GET /api/jobs/job-1": () => job("job-1", "ready", { card_count: 4 }),
    "GET /api/jobs/job-2": () =>
      job("job-2", "ready", { card_count: 3, error: "2 of 9 sections could not be read. Generate again to cover them." }),
  });

  await act(async () => void run());
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));

  const task = actions.tasks[0]!;
  // `jobId` alone names the last source's job; the New review needs them all.
  expect(task.jobId).toBe("job-2");
  expect(task.jobIds).toEqual(["job-1", "job-2"]);
  expect(task.cardsAdded).toBe(7);
  expect(task.note).toBe("Ch2.pdf: 2 of 9 sections could not be read. Generate again to cover them.");
  expect(task.error).toBeNull();
});

it("stops the next source's job when Stop lands while that job is being created", async () => {
  const secondJob = held();
  serve({
    "POST /api/generate": inTurn(
      () => started("job-1"),
      () => secondJob.response,
    ),
    "GET /api/jobs/job-1": () => job("job-1", "ready", { card_count: 4 }),
    "POST /api/jobs/job-1/cancel": () => Response.json({ card_count: 4 }),
    "POST /api/jobs/job-2/cancel": () => Response.json({ card_count: 0 }),
  });

  let taskId = "";
  await act(async () => void (taskId = run()));
  // Source 1 is done and source 2's job is on its way.
  await until(() => expect(requests.filter((r) => r === "POST /api/generate")).toHaveLength(2));

  // The page only knows the first job, so that is the one Stop names.
  await act(async () => {
    await actions.stopGeneration(taskId, "job-1");
  });
  await act(async () => secondJob.release(started("job-2")));
  await until(() => expect(requests).toContain("POST /api/jobs/job-2/cancel"));

  const task = actions.tasks[0]!;
  expect(task).toMatchObject({ status: "ready", stopped: true, cardsAdded: 4 });
  // The stopped job is never followed.
  expect(requests).not.toContain("GET /api/jobs/job-2");
});

it("stops the new job when the Stop request for the old one is still in flight as it starts", async () => {
  const cancelFirst = held();
  const secondJob = held();
  serve({
    "POST /api/generate": inTurn(
      () => started("job-1"),
      () => secondJob.response,
    ),
    "GET /api/jobs/job-1": () => job("job-1", "ready", { card_count: 4 }),
    "GET /api/jobs/job-2": () => job("job-2", "generating", { card_count: 0 }),
    "POST /api/jobs/job-1/cancel": () => cancelFirst.response,
    "POST /api/jobs/job-2/cancel": () => Response.json({ card_count: 0 }),
  });

  let taskId = "";
  await act(async () => void (taskId = run()));
  await until(() => expect(requests.filter((r) => r === "POST /api/generate")).toHaveLength(2));

  let stopping!: Promise<void>;
  await act(async () => {
    stopping = actions.stopGeneration(taskId, "job-1");
  });
  // The second job starts and is being followed before the stop has answered.
  await act(async () => secondJob.release(started("job-2")));
  await until(() => expect(requests).toContain("GET /api/jobs/job-2"));

  await act(async () => {
    cancelFirst.release(Response.json({ card_count: 4 }));
    await stopping;
  });
  await until(() => expect(actions.tasks[0]).toMatchObject({ status: "ready", stopped: true }));

  expect(requests).toContain("POST /api/jobs/job-2/cancel");
  // The first source's 4 cards are counted once, not again as the stopped job's.
  expect(actions.tasks[0]!.cardsAdded).toBe(4);
});
