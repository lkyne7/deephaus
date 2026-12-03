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

let root: Root;
let actions!: ReturnType<typeof useBackgroundTasks>;
/** Requests made: method, path, body and the deadline asked for. */
let requests: Array<{ key: string; body: BodyInit | null | undefined; timeoutMs?: number }>;

function serve(routes: Record<string, () => Response>) {
  mock.fetch.mockImplementation((url: string, init?: RequestInit, timeoutMs?: number) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    requests.push({ key, body: init?.body, timeoutMs });
    const route = routes[key];
    if (!route) throw new Error(`Unexpected request: ${key}`);
    return Promise.resolve(route());
  });
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, { timeout: 3000 });
  });
}

const photo = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "whiteboard.png", { type: "image/png" });
const start = (generate: boolean) =>
  actions.startDeckGeneration({
    projectId: "deck-1",
    deckName: "Biochemistry",
    settings: {},
    sourceMode: "image",
    file: photo(),
    generate,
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

it("reads the image into a source, then generates from that source", async () => {
  serve({
    "POST /api/sources/image": () => Response.json({ id: "src-9", type: "text" }, { status: 201 }),
    "POST /api/generate": () => Response.json({ job: { id: "job-1", status: "pending" }, cards: [] }, { status: 202 }),
    "GET /api/jobs/job-1": () => Response.json({ id: "job-1", status: "ready", progress: 100, card_count: 6 }),
  });

  await act(async () => void start(true));
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));

  const [upload, generate] = requests;
  expect(upload!.key).toBe("POST /api/sources/image");
  const form = upload!.body as FormData;
  expect(form.get("project_id")).toBe("deck-1");
  expect((form.get("file") as File).name).toBe("whiteboard.png");
  // The vision model needs longer than the default 30 seconds.
  expect(upload!.timeoutMs).toBe(120_000);

  expect(generate!.key).toBe("POST /api/generate");
  expect(JSON.parse(generate!.body as string)).toMatchObject({ source_id: "src-9", settings: {} });

  expect(actions.tasks[0]).toMatchObject({
    kind: "generation",
    title: "whiteboard.png",
    deckName: "Biochemistry",
    sourceId: "src-9",
    cardsAdded: 6,
  });
});

it("only stores the source when cards were not asked for", async () => {
  serve({
    "POST /api/sources/image": () => Response.json({ id: "src-9", type: "text" }, { status: 201 }),
  });

  await act(async () => void start(false));
  await until(() => expect(actions.tasks[0]?.status).toBe("ready"));

  expect(requests.map((request) => request.key)).toEqual(["POST /api/sources/image"]);
  expect(actions.tasks[0]).toMatchObject({ kind: "source", sourceId: "src-9" });
});

it("fails the task with the route's message when the image can't be read", async () => {
  serve({
    "POST /api/sources/image": () =>
      Response.json({ error: "I couldn't read any text in that image." }, { status: 422 }),
  });

  await act(async () => void start(true));
  await until(() => expect(actions.tasks[0]?.status).toBe("failed"));

  expect(actions.tasks[0]!.error).toBe("I couldn't read any text in that image.");
  expect(requests.map((request) => request.key)).toEqual(["POST /api/sources/image"]);
});
