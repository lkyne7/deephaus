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
  // Running tasks are kept across reloads; each test starts with none.
  globalThis.localStorage?.clear?.();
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

it("follows the run the server chains from source to source, keeping every job and what each left out", async () => {
  serve({
    "POST /api/generate/sources": () => started("job-1"),
    "GET /api/jobs/job-1": () =>
      job("job-1", "ready", {
        card_count: 4,
        queued_source_ids: ["src-2"],
        next_job_id: "job-2",
        error: "1 of 5 sections could not be read.",
      }),
    "GET /api/jobs/job-2": () =>
      job("job-2", "ready", { card_count: 3, queued_source_ids: [], error: "2 of 9 sections could not be read." }),
  });

  await act(async () => void run());
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));

  const task = actions.tasks[0]!;
  // `jobId` alone names the last source's job; the New review needs them all.
  expect(task.jobId).toBe("job-2");
  expect(task.jobIds).toEqual(["job-1", "job-2"]);
  expect(task.cardsAdded).toBe(7);
  expect(task.note).toContain("1 of 5 sections");
  expect(task.note).toContain("2 of 9 sections");
  expect(task.error).toBeNull();
  // One request starts the whole run; the page never starts a source itself.
  expect(requests.filter((r) => r.startsWith("POST"))).toEqual(["POST /api/generate/sources"]);
});

it("waits while the server starts the next source", async () => {
  let reads = 0;
  serve({
    "POST /api/generate/sources": () => started("job-1"),
    "GET /api/jobs/job-1": () => {
      reads += 1;
      return job("job-1", "ready", { card_count: 4, queued_source_ids: ["src-2"], next_job_id: reads > 1 ? "job-2" : null });
    },
    "GET /api/jobs/job-2": () => job("job-2", "ready", { card_count: 2, queued_source_ids: [] }),
  });

  await act(async () => void run());
  // Polls are a second apart: the first sees no next job yet, a later one does.
  await act(() => new Promise((resolve) => setTimeout(resolve, 2500)));
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));
  expect(actions.tasks[0]).toMatchObject({ cardsAdded: 6, jobId: "job-2" });
}, 10_000);

it("says why the rest of the run didn't start", async () => {
  serve({
    "POST /api/generate/sources": () => started("job-1"),
    "GET /api/jobs/job-1": () =>
      job("job-1", "ready", { card_count: 4, queued_source_ids: ["src-2"], chain_error: "You've reached your usage limit." }),
  });

  await act(async () => void run());
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));
  expect(actions.tasks[0]!.note).toBe("1 more source didn't start: You've reached your usage limit.");
});

it("stops the run, keeping the cards its earlier sources made", async () => {
  serve({
    "POST /api/generate/sources": () => started("job-1"),
    "GET /api/jobs/job-1": () => job("job-1", "ready", { card_count: 4, queued_source_ids: ["src-2"], next_job_id: "job-2" }),
    "GET /api/jobs/job-2": () => job("job-2", "generating", { card_count: 1, queued_source_ids: [] }),
    "POST /api/jobs/job-2/cancel": () => Response.json({ card_count: 1 }),
  });

  let taskId = "";
  await act(async () => void (taskId = run()));
  await until(() => expect(actions.tasks[0]?.jobId).toBe("job-2"));
  await act(async () => {
    await actions.stopGeneration(taskId, "job-2");
  });
  expect(actions.tasks[0]).toMatchObject({ status: "ready", stopped: true, cardsAdded: 5 });
});

it("calls the run off when its row is dismissed while it is being created", async () => {
  const created = held();
  serve({
    "POST /api/generate/sources": () => created.response,
    "POST /api/jobs/job-1/cancel": () => Response.json({ card_count: 0 }),
  });

  let taskId = "";
  await act(async () => void (taskId = run()));
  await act(async () => actions.dismissTask(taskId));
  await act(async () => created.release(started("job-1")));
  // Cancelling the first job also stops the sources queued after it, on the server.
  await until(() => expect(requests).toContain("POST /api/jobs/job-1/cancel"));
  expect(requests).not.toContain("GET /api/jobs/job-1");
});

it("offers to continue a run that failed part way", async () => {
  serve({
    "POST /api/generate/sources": () => started("job-1"),
    "GET /api/jobs/job-1": () =>
      job("job-1", "failed", { card_count: 4, error: "Something went wrong.", unfinished_chunks: [3, 4] }),
  });

  await act(async () => void run());
  await until(() => expect(actions.tasks[0]?.status).toBe("failed"));
  expect(actions.tasks[0]).toMatchObject({ cardsAdded: 4, continueJobId: "job-1" });
});

it.each([
  ["a topic run", { sourceMode: "topic" as const, topicQuery: "The Krebs cycle" }, "/api/generate/topic", undefined],
  ["a whole source", { sourceMode: "text" as const, existingSourceId: "src-1" }, "/api/generate", "job-1"],
])("offers to continue a stopped run only when it has sections left: %s", async (_name, input, path, continueJobId) => {
  serve({
    [`POST ${path}`]: () => started("job-1"),
    "GET /api/jobs/job-1": () => job("job-1", "generating"),
    "POST /api/jobs/job-1/cancel": () => Response.json({ card_count: 2 }),
  });
  await act(async () => void actions.startDeckGeneration({ projectId: "deck-1", deckName: "Biology", settings: {}, ...input }));
  await until(() => expect(actions.tasks[0]?.jobId).toBe("job-1"));
  await act(async () => actions.stopGeneration(actions.tasks[0]!.id, "job-1"));
  expect(actions.tasks[0]).toMatchObject({ status: "ready", stopped: true, cardsAdded: 2 });
  expect(actions.tasks[0]?.continueJobId).toBe(continueJobId);
});

it("doesn't offer to continue a run that had written everything when Stop arrived", async () => {
  serve({
    "POST /api/generate": () => started("job-1"),
    "GET /api/jobs/job-1": () => job("job-1", "generating"),
    "POST /api/jobs/job-1/cancel": () => Response.json({ card_count: 23, nothing_left: true }),
  });
  await act(
    async () =>
      void actions.startDeckGeneration({
        projectId: "deck-1",
        deckName: "Biology",
        settings: {},
        sourceMode: "text",
        existingSourceId: "src-1",
      }),
  );
  await until(() => expect(actions.tasks[0]?.jobId).toBe("job-1"));
  await act(async () => actions.stopGeneration(actions.tasks[0]!.id, "job-1"));
  expect(actions.tasks[0]).toMatchObject({ status: "ready", cardsAdded: 23 });
  expect(actions.tasks[0]?.continueJobId).toBeUndefined();
});
