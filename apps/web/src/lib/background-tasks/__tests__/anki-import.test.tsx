// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  fetch: vi.fn(),
  reads: 0,
  sentTokens: [] as string[],
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      // Each read hands back the next token, as a refresh would.
      getSession: async () => ({
        data: { session: { user: { id: "a" }, access_token: `token-${++mock.reads}` } },
      }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  }),
}));
vi.mock("@deephaus/shared", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@deephaus/shared")>()),
  fetchWithDeadline: mock.fetch,
}));
vi.mock("posthog-js", () => ({ default: { capture: vi.fn() } }));
// Every package takes the storage upload path.
vi.mock("@/lib/sources/file-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sources/file-types")>()),
  DIRECT_UPLOAD_MAX_BYTES: 0,
}));
/** A TUS upload that sends three chunks, asking for headers before each. */
vi.mock("tus-js-client", () => ({
  Upload: class {
    constructor(
      private file: File,
      private options: {
        onBeforeRequest: (request: { setHeader: (k: string, v: string) => void }) => Promise<void>;
        onProgress: (sent: number, total: number) => void;
        onSuccess: () => void;
        onError: (error: Error) => void;
      },
    ) {}
    findPreviousUploads = async () => [];
    abort = async () => {};
    async start() {
      try {
        for (let chunk = 1; chunk <= 3; chunk += 1) {
          await this.options.onBeforeRequest({
            setHeader: (key, value) => {
              if (key === "authorization") mock.sentTokens.push(value);
            },
          });
          this.options.onProgress(chunk, 3);
        }
        this.options.onSuccess();
      } catch (error) {
        this.options.onError(error as Error);
      }
    }
  },
}));

import {
  BackgroundTasksProvider,
  taskPhaseLabel,
  useBackgroundTasks,
} from "@/lib/background-tasks/context";

let root: Root;
let actions!: ReturnType<typeof useBackgroundTasks>;

/** Lets React commit between checks, so each poll's update can be seen. */
async function until(check: () => void, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mock.fetch.mockReset();
  mock.reads = 0;
  mock.sentTokens = [];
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

it("sends the current access token with every upload request, and names each import stage", async () => {
  const jobReplies = [
    { status: "pending", phase: null, progress: 0 },
    { status: "processing", phase: "parsing", progress: 6 },
    { status: "processing", phase: "media", progress: 30 },
    { status: "processing", phase: "decks", progress: 70 },
  ];
  const seen: string[] = [];
  mock.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    if (key === "POST /api/import/anki/prepare") return Response.json({ storagePath: "a/import-1/AnKing.apkg" });
    if (key === "POST /api/import/anki/enqueue") return Response.json({ jobId: "job-1", inline: false }, { status: 202 });
    if (key === "GET /api/import/anki/jobs/job-1") {
      const reply = jobReplies.shift();
      return Response.json({ id: "job-1", error: null, result: null, filename: "AnKing.apkg", ...(reply ?? { status: "ready", phase: "done", progress: 100 }) });
    }
    throw new Error(`Unexpected request: ${key}`);
  });

  await act(async () => void actions.startAnkiImport(new File(["x"], "AnKing.apkg")));
  await until(() => expect(mock.sentTokens.length).toBe(3));
  expect(new Set(mock.sentTokens).size).toBe(3);

  const label = () => taskPhaseLabel(actions.tasks[0]!);
  await until(() => {
    if (actions.tasks[0]) seen.push(label());
    expect(actions.tasks[0]?.status).toBe("ready");
  });
  for (const stage of ["Waiting for the importer…", "Reading the package…", "Copying images…", "Adding cards…"]) {
    expect(seen).toContain(stage);
  }
}, 20_000);
