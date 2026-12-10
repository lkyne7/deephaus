"use client";
import { shortTaskError } from "@/lib/background-tasks/task-error";
import { fetchWithDeadline as deadlineFetch } from "@deephaus/shared";

import {
  ankiExportReadyLabel,
  etaLeftMs,
  extractionEta,
  generationEta,
  nextInGenerationRun,
  percentEta,
  startSerialPolling,
  updateTaskEta,
  USAGE_LIMIT_REACHED_TEXT,
  usualAnkiImportMs,
} from "@deephaus/shared";

import type { EtaModel, EtaReading, EtaTrack, GenerationJob, GenerationSettings } from "@deephaus/shared";
import { analytics } from "@/lib/analytics/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import * as tus from "tus-js-client";
import {
  type AnkiImportResult,
  type EnqueueAnkiExportResponse,
  type EnqueueAnkiImportResponse,
  type EnqueueSourceExtractionResponse,
  fetchAnkiExportDownload,
  fetchAnkiExportJob,
  fetchAnkiImportJob,
  fetchJob,
  fetchSourceExtractionJob,
  readJson,
  type GenerateResponse,
} from "@/lib/background-tasks/api";
import { goneAware, JOB_GONE_MESSAGE, jobGoneTracker } from "@/lib/background-tasks/job-gone";
import { notifyTaskFinished } from "@/lib/background-tasks/notify";
import { fitDeckName } from "@/lib/projects/deck-name";
import { isAiCreditsExhaustedMessage } from "@/lib/credits/exhausted-message";
import { ANKG_IMPORTS_BUCKET } from "@/lib/import/apkg-import-constants";
import { DIRECT_UPLOAD_MAX_BYTES, detectSourceFileKind } from "@/lib/sources/file-types";
import { prepareImageForUpload } from "@/lib/sources/prepare-image";
import { fileSha256 } from "@/lib/sources/file-sha256";
import { SLIM_UPLOAD_MIN_BYTES } from "@/lib/import/apkg-slim/constants";
import { createClient } from "@/lib/supabase/client";
import { useOptionalAppShellUser } from "@/lib/client-cache/user-context";

/** Supabase resumable uploads require a fixed 6 MB chunk size. */
const TUS_CHUNK_SIZE = 6 * 1024 * 1024;
const SOURCE_FILES_BUCKET = "pdfs";
// Hybrid OCR is the production PDF path. It preserves equations as LaTeX;
// explicitly set the flag to "false" only for emergency rollback.
const PDF_EXTRACTION_V2 = process.env.NEXT_PUBLIC_PDF_EXTRACTION_V2 !== "false";
/** Reading a photo takes the vision model up to a minute or two. */
const IMAGE_SOURCE_TIMEOUT_MS = 120_000;
/**
 * Transcribing an uploaded video or recording runs inside the request, and a
 * full lecture takes minutes: wait as long as the route may run.
 */
const TRANSCRIPTION_TIMEOUT_MS = 300_000;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_PROJECT_REF =
  SUPABASE_URL.match(/https:\/\/([^.]+)\.supabase\.co/)?.[1] ?? "_";
const SUPABASE_STORAGE_SETTINGS_URL = `https://supabase.com/dashboard/project/${SUPABASE_PROJECT_REF}/storage/settings`;

function formatApkgUploadError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    /413|maximum size exceeded|payload too large|entitytoolarge/i.test(message)
  ) {
    return (
      "Upload rejected: the file exceeds your Supabase Storage size limit. " +
      "Open Supabase → Storage → Settings and raise the Global file size limit to at least 10 GB " +
      `(the apkg-imports bucket allows up to 10 GB, but a lower global cap blocks the upload). ` +
      `Settings: ${SUPABASE_STORAGE_SETTINGS_URL}`
    );
  }
  return message;
}

export type BackgroundTaskKind = "generation" | "anki-import" | "anki-export" | "source";
export type BackgroundTaskPhase =
  | "creating"
  /** Looking through a large Anki package for images the server already has. */
  | "checking"
  | "uploading"
  | "generating"
  | "importing"
  | "chunking"
  | "extracting"
  | "exporting";
export type BackgroundTaskStatus = "running" | "ready" | "failed";

export type BackgroundTask = {
  id: string;
  kind: BackgroundTaskKind;
  title: string;
  /** The deck a generation or add-source task belongs to, when it has a name. */
  deckName?: string;
  phase: BackgroundTaskPhase;
  status: BackgroundTaskStatus;
  progress: number;
  projectId?: string;
  jobId?: string;
  /** Every job of a run over several sources, in order; `jobId` is only the latest. */
  jobIds?: string[];
  /** Cards the run's earlier jobs (earlier sources) made, before `jobId`. */
  runCardsBefore?: number;
  /** Jobs of the run already finished, before `jobId`. */
  runJobsBefore?: number;
  cardsAdded?: number;
  /** Said with a finished run's result, e.g. that some sections could not be read. */
  note?: string;
  /** The learner ended this run early; cards saved so far stay in the deck. */
  stopped?: boolean;
  /**
   * The job of a run that ended with sections unwritten (stopped, at the usage
   * limit, cut off): a new run can continue it over just those sections.
   */
  continueJobId?: string;
  /** The source created by an add-source task (kind "source"). */
  sourceId?: string;
  error?: string | null;
  ankiResult?: AnkiImportResult;
  /** Server-side phase of an export job: loading, media, packaging, uploading. */
  exportPhase?: string;
  /** Where a worker's Anki import is: queued, then preparing, media, decks. */
  importPhase?: AnkiImportStage;
  exportDownloadUrl?: string;
  exportFilename?: string;
  exportSize?: number;
  /** The finished export carries schedules or review history. */
  exportCarriesProgress?: boolean;
  createdAt: number;
  /** The measured pace of the work in hand, and when it should end (time-left estimate). */
  eta?: EtaTrack;
  extractionJobId?: string;
  pagesCompleted?: number;
  pagesTotal?: number;
};

export type StartDeckGenerationInput = {
  projectId: string | null;
  deckName: string;
  settings: Partial<GenerationSettings>;
  chunkIndices?: number[];
  /** Generate only from this highlighted passage (keeps the same source). */
  scopeText?: string;
  /** When set, generate from this already-stored source (skips re-upload). */
  existingSourceId?: string;
  sourceMode:
    | "text"
    | "document"
    | "website"
    | "google-drive"
    | "video"
    /** A photo or screenshot, read into a text source by a vision model. */
    | "image"
    | "topic"
    | "notion";
  videoInputMode?: "upload" | "youtube";
  text?: string;
  topicQuery?: string;
  youtubeUrl?: string;
  notionPageId?: string;
  notionPageTitle?: string;
  websiteUrl?: string;
  googleDriveFileId?: string;
  googleDriveFileName?: string;
  previewRawText?: string | null;
  file?: File | null;
  /** Inline document images into the editable notes (default true). */
  extractImages?: boolean;
  /**
   * When false, only persist the source (upload/extraction) without starting
   * card generation. The task gets kind "source" and reports the new sourceId.
   */
  generate?: boolean;
  onProjectCreated?: (projectId: string, deckName: string) => void;
};

export type StartMultiSourceGenerationInput = {
  projectId: string;
  deckName: string;
  settings: Partial<GenerationSettings>;
  /** Generation runs one job per source, sequentially, as a single task. */
  sources: Array<{ id: string; title?: string }>;
};

export type FollowGenerationRunInput = {
  projectId: string;
  deckName?: string;
  jobId: string;
  title?: string;
  /** Keep this task id (a saved conversation refers to it). */
  taskId?: string;
  /** Cards it had made when last seen. */
  cardsAdded?: number;
};

/** Running generation tasks are kept here, per account, so a reload picks them back up. */
const SAVED_TASKS_KEY = "deephaus:background-tasks:v1";
/** Finished tasks stay saved this long, so a page opened soon after still shows how they ended. */
const SAVED_FINISHED_MS = 10 * 60 * 1000;
/** Saved running tasks older than this are dropped (no run lasts that long). */
const SAVED_RUNNING_MS = 6 * 60 * 60 * 1000;

type SavedBackgroundTask = Pick<
  BackgroundTask,
  | "id"
  | "kind"
  | "title"
  | "deckName"
  | "phase"
  | "status"
  | "progress"
  | "projectId"
  | "jobId"
  | "jobIds"
  | "runCardsBefore"
  | "runJobsBefore"
  | "cardsAdded"
  | "note"
  | "stopped"
  | "sourceId"
  | "error"
  | "createdAt"
  | "extractionJobId"
  | "continueJobId"
>;

/**
 * The tasks worth keeping across a reload: generation and add-source runs the
 * server is doing (they have a job to follow), and ones that finished a
 * moment ago. Uploads still in the browser can't be picked up again.
 */
export function savedBackgroundTasks(tasks: BackgroundTask[], now = Date.now()): SavedBackgroundTask[] {
  return tasks
    .filter((task) => task.kind === "generation" || task.kind === "source")
    .filter((task) =>
      task.status === "running"
        ? Boolean(task.jobId || task.extractionJobId) && now - task.createdAt < SAVED_RUNNING_MS
        : now - task.createdAt < SAVED_FINISHED_MS + SAVED_RUNNING_MS,
    )
    .map((task) => ({
      id: task.id,
      kind: task.kind,
      title: task.title,
      deckName: task.deckName,
      phase: task.phase,
      status: task.status,
      progress: task.progress,
      projectId: task.projectId,
      jobId: task.jobId,
      jobIds: task.jobIds,
      runCardsBefore: task.runCardsBefore,
      runJobsBefore: task.runJobsBefore,
      cardsAdded: task.cardsAdded,
      note: task.note,
      stopped: task.stopped,
      sourceId: task.sourceId,
      error: task.error,
      createdAt: task.createdAt,
      extractionJobId: task.extractionJobId,
      // Without it, a reload would take back the offer to carry on a run that ended short.
      continueJobId: task.continueJobId,
    }));
}

function readSavedTasks(userId: string): SavedBackgroundTask[] {
  try {
    const raw = window.localStorage.getItem(`${SAVED_TASKS_KEY}:${userId}`);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return Array.isArray(parsed) ? (parsed as SavedBackgroundTask[]) : [];
  } catch {
    return [];
  }
}

/** A run to carry on: a live task, or one restored from a saved conversation. */
export type ContinueGenerationInput = Pick<BackgroundTask, "id" | "title" | "continueJobId" | "deckName" | "projectId">;

type BackgroundTasksContextValue = {
  tasks: BackgroundTask[];
  activeCount: number;
  /** Deck whose generation/source tasks a page is reporting inline (Create). */
  inlineProjectId: string | null;
  /** Tell the global toast to skip one deck's tasks while a page shows them itself. */
  setInlineProjectId: (projectId: string | null) => void;
  dismissTask: (taskId: string) => void;
  getTaskForProject: (projectId: string) => BackgroundTask | undefined;
  startDeckGeneration: (input: StartDeckGenerationInput) => string;
  startMultiSourceGeneration: (
    input: StartMultiSourceGenerationInput,
  ) => string;
  /** End a running generation, keeping the cards it has saved. */
  stopGeneration: (taskId: string, jobId: string) => Promise<void>;
  /**
   * Carry on a run that ended with sections unwritten, over just those
   * sections. Returns the new task, or null when the task has nothing to
   * continue. `onNotStarted` runs when the new run could not start and the old
   * one can still be continued (the usage limit is still reached, say).
   */
  continueGeneration: (from: ContinueGenerationInput, onNotStarted?: () => void) => string | null;
  /**
   * Follow a card run the server started (an assistant reply's), or one this
   * page knew of before it reloaded, by its job. Returns the task following
   * it, which is an existing one when something already follows that job.
   */
  followGenerationRun: (input: FollowGenerationRunInput) => string;
  startAnkiImport: (
    file: File,
    opts?: { deckName?: string; scheduling?: boolean },
  ) => string;
  /** Package a deck as .apkg in the background; the browser downloads it when ready. */
  startAnkiExport: (
    projectId: string,
    title: string,
    opts?: { jobId?: string; includeProgress?: boolean },
  ) => string;
};

const BackgroundTasksContext =
  createContext<BackgroundTasksContextValue | null>(null);

/** Start a download from a signed storage URL; the browser shows its own progress. */
function triggerBrowserDownload(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function createTaskId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function safeStorageName(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-180);
}

function truncateTopicTitle(topic?: string) {
  const trimmed = topic?.trim() ?? "";
  if (!trimmed) return "Topic generation";
  if (trimmed.length <= 48) return trimmed;
  return `${trimmed.slice(0, 47)}…`;
}

/**
 * Resumable (TUS) upload straight to Supabase Storage. Unlike a single PUT, this
 * survives flaky connections and resumes interrupted multi-GB uploads instead of
 * restarting from zero.
 *
 * Each request asks for the current access token: tokens last an hour, and a
 * multi-GB upload on a slow connection outlives the one it started with.
 */
async function resumableUpload(
  file: File,
  storagePath: string,
  getAccessToken: () => Promise<string>,
  onProgress: (fraction: number) => void,
  bucketName = ANKG_IMPORTS_BUCKET,
  signal?: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const upload = new tus.Upload(file, {
      endpoint: `${SUPABASE_URL}/storage/v1/upload/resumable`,
      retryDelays: [0, 1000, 3000, 5000, 10000],
      headers: { "x-upsert": "true" },
      onBeforeRequest: async (request) => {
        request.setHeader("authorization", `Bearer ${await getAccessToken()}`);
      },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      chunkSize: TUS_CHUNK_SIZE,
      metadata: {
        bucketName,
        objectName: storagePath,
        contentType: file.type || "application/octet-stream",
      },
      onError: (err) => {
        signal?.removeEventListener("abort", abort);
        reject(new Error(formatApkgUploadError(err)));
      },
      onProgress: (sent, total) => onProgress(total ? sent / total : 0),
      onSuccess: () => {
        signal?.removeEventListener("abort", abort);
        resolve();
      },
    });

    const abort = () => {
      void upload.abort();
      reject(new Error("Upload stopped because the account changed."));
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    upload
      .findPreviousUploads()
      .then((previous) => {
        if (signal?.aborted) return;
        if (previous.length > 0) upload.resumeFromPreviousUpload(previous[0]);
        upload.start();
      })
      .catch(() => {
        if (!signal?.aborted) upload.start();
      });
  });
}

function isTerminal(status: BackgroundTaskStatus) {
  return status === "ready" || status === "failed";
}

export type AnkiImportStage = "queued" | "preparing" | "media" | "decks";

/** An import job's status and phase as the stage its progress label names. */
export function ankiImportStage(status: string, phase: string | null): AnkiImportStage {
  if (status === "pending") return "queued";
  if (phase === "media") return "media";
  if (phase === "decks") return "decks";
  return "preparing";
}

export function taskPhaseLabel(task: BackgroundTask) {
  if (task.status === "ready") {
    if (task.kind === "anki-import") return "Import complete";
    if (task.kind === "anki-export") return ankiExportReadyLabel(task.exportCarriesProgress === true);
    if (task.kind === "source") return "Source added";
    const count = task.cardsAdded ?? 0;
    return count > 0
      ? `${count} card${count === 1 ? "" : "s"} ready`
      : "Cards ready";
  }
  if (task.status === "failed") {
    if (isAiCreditsExhaustedMessage(task.error)) {
      return USAGE_LIMIT_REACHED_TEXT;
    }
    return shortTaskError(task.error ?? "Failed");
  }
  if (task.phase === "exporting") {
    if (task.exportPhase === "media") return "Packaging images…";
    if (task.exportPhase === "packaging") return "Packaging deck…";
    if (task.exportPhase === "uploading") return "Finishing export…";
    return "Preparing export…";
  }
  if (task.phase === "creating") return "Creating deck…";
  if (task.phase === "checking") return "Checking which images are already uploaded…";
  if (task.phase === "uploading") return "Uploading…";
  if (task.phase === "importing") {
    if (task.importPhase === "queued") return "Waiting for the importer…";
    if (task.importPhase === "preparing") return "Reading the package…";
    if (task.importPhase === "media") return "Copying images…";
    if (task.importPhase === "decks") return "Adding cards…";
    return "Importing…";
  }
  if (task.phase === "extracting") {
    if (task.pagesTotal) {
      return `Extracting page ${Math.min(task.pagesCompleted ?? 0, task.pagesTotal)} of ${task.pagesTotal}…`;
    }
    return "Extracting content…";
  }
  if (task.phase === "chunking") return "Preparing source…";
  if (task.kind === "source") return "Adding source…";
  return "Generating cards…";
}

/**
 * Time a running task still needs, or null when there is nothing to measure
 * it by. The estimate itself is kept on the task as it is polled
 * (packages/shared/src/task-eta.ts); this only reads it against the clock.
 */
export function estimateTaskEtaMs(task: BackgroundTask): number | null {
  if (task.status !== "running") return null;
  return etaLeftMs(task.eta, Date.now());
}

export { formatTaskEta } from "@deephaus/shared";

/** A task's estimate after a new reading of its work; none when the reading says nothing. */
function nextEta(
  task: BackgroundTask,
  input: { reading: EtaReading; model: EtaModel } | null,
): EtaTrack | undefined {
  return input ? updateTaskEta(task.eta, input.reading, input.model) : undefined;
}

/**
 * When a job began, on this device's clock: the server's own count of how long
 * it had run at its last update, taken back from now, so a clock that is set
 * wrong on either side does not matter.
 */
function jobStartedAt(job: { created_at?: string; updated_at?: string }, now: number): number | undefined {
  const created = Date.parse(job.created_at ?? "");
  const updated = Date.parse(job.updated_at ?? "");
  if (!Number.isFinite(created) || !Number.isFinite(updated) || updated < created) return undefined;
  return now - (updated - created);
}

function mapJobPhase(status: string): BackgroundTaskPhase {
  if (status === "extracting" || status === "uploaded") return "extracting";
  if (status === "chunking") return "chunking";
  return "generating";
}

export function BackgroundTasksProvider({ children }: { children: ReactNode }) {
  // Start from the account the server rendered for: starting signed out and
  // switching the key once the session loaded remounted the whole app.
  const shellUser = useOptionalAppShellUser();
  const [userId, setUserId] = useState<string | null>(shellUser?.id ?? null);
  useEffect(() => {
    let alive = true;
    const client = createClient();
    void client.auth.getSession().then(({ data }) => {
      if (alive) setUserId(data.session?.user.id ?? null);
    });
    const { data } = client.auth.onAuthStateChange((_event, session) =>
      setUserId(session?.user.id ?? null),
    );
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  return (
    <AccountBackgroundTasks key={userId ?? "signed-out"} userId={userId}>
      {children}
    </AccountBackgroundTasks>
  );
}
function AccountBackgroundTasks({
  children,
  userId,
}: {
  children: ReactNode;
  userId: string | null;
}) {
  const active = useRef(true);
  const accountController = useRef(new AbortController());
  const accountSession = useCallback(async () => {
    if (!active.current || !userId) throw new Error("Sign in to start a task.");
    const {
      data: { session },
    } = await createClient().auth.getSession();
    if (!active.current || session?.user.id !== userId || !session.access_token)
      throw new Error(
        "The account changed. Continue from the original account.",
      );
    return session;
  }, [userId]);
  const fetchWithDeadline = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit, timeoutMs?: number) => {
      const session = await accountSession();
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${session.access_token}`);
      return deadlineFetch(
        input,
        {
          ...init,
          headers,
          credentials: "omit",
          signal: accountController.current.signal,
        },
        timeoutMs,
      );
    },
    [accountSession],
  );
  /** Job polls: a 403/404 throws JobGoneError so the poll can stop instead of spinning. */
  const pollRequest = useMemo(() => goneAware(fetchWithDeadline), [fetchWithDeadline]);
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  /** The latest tasks, for callbacks that must not wait for a render (two follows of one job). */
  const tasksRef = useRef<BackgroundTask[]>([]);
  tasksRef.current = tasks;
  const pollTimers = useRef<Map<string, ReturnType<typeof setInterval>>>(
    new Map(),
  );
  const updateTask = useCallback(
    (taskId: string, change: Partial<BackgroundTask> | ((task: BackgroundTask) => Partial<BackgroundTask>)) => {
      if (typeof change !== "function" && change.status === "failed") analytics.capture("background_job_failed");
      if (!active.current) return;
      setTasks((prev) =>
        prev.map((task) =>
          task.id === taskId ? { ...task, ...(typeof change === "function" ? change(task) : change) } : task,
        ),
      );
    },
    [],
  );

  // Every change of status lands in `tasks`, whichever path made it (a poll,
  // a failed request, Stop), so this is where a task is seen to finish. A
  // generation that ends while the tab is hidden gets a browser notification.
  const seenStatuses = useRef(new Map<string, BackgroundTaskStatus>());
  useEffect(() => {
    const seen = seenStatuses.current;
    for (const task of tasks) {
      const previous = seen.get(task.id);
      if (previous === task.status) continue;
      seen.set(task.id, task.status);
      if (previous) notifyTaskFinished(previous, task);
    }
    if (seen.size > tasks.length) {
      const current = new Set(tasks.map((task) => task.id));
      for (const id of seen.keys()) if (!current.has(id)) seen.delete(id);
    }
  }, [tasks]);

  const appendTask = useCallback((task: BackgroundTask) => {
    if (!active.current) return;
    setTasks((prev) => [task, ...prev]);
  }, []);

  /** Ends a multi-source run's wait on its current job, given that job's saved cards. */
  const stopHandlers = useRef(new Map<string, (cardCount: number, stoppedJobId?: string) => void>());
  /** Runs asked to stop, in case the request lands between two sources. */
  const stoppedRuns = useRef(new Set<string>());
  /** Tasks dismissed from the list; a multi-source run stops at its next source. */
  const dismissedRuns = useRef(new Set<string>());

  /** Runs over a topic or a highlighted passage: one piece, so a stopped one leaves nothing to continue. */
  const onePieceRuns = useRef(new Set<string>());

  const stopPolling = useCallback((taskId: string) => {
    const timer = pollTimers.current.get(taskId);
    if (timer) {
      clearInterval(timer);
      pollTimers.current.delete(taskId);
    }
  }, []);

  const finishGeneration = useCallback(
    (taskId: string, job: GenerationJob, cardsAdded: number, runNote?: string) => {
      // What the run left can be continued, whether it failed or finished short.
      const continueJobId = job.unfinished_chunks?.length ? job.id : undefined;
      if (job.status === "failed") {
        updateTask(taskId, {
          status: "failed",
          error: job.error ?? "Generation failed",
          continueJobId,
        });
        return;
      }
      analytics.capture("deck_cards_generated", { card_count: cardsAdded });
      updateTask(taskId, {
        status: "ready",
        phase: "generating",
        progress: 100,
        jobId: job.id,
        cardsAdded,
        // On a finished job this is not a failure: it says what the run left out.
        note: [job.error?.trim(), runNote].filter(Boolean).join(" ") || undefined,
        // Stopped from another page or device.
        ...(job.cancel_requested_at ? { stopped: true } : {}),
        continueJobId,
        error: null,
      });
    },
    [updateTask],
  );

  /** Where a run over several sources has got to, for the job being followed. */
  type GenerationRunProgress = { cardsBefore: number; jobsBefore: number; notes?: string[] };
  const startPollingRef = useRef<
    (taskId: string, jobId: string, range?: { start: number; end: number }, run?: GenerationRunProgress) => void
  >(() => undefined);
  /**
   * Follow a generation job until it ends. A job of a run over several
   * sources leads on to the next source's job, which the server starts
   * (`next_job_id`), so the task follows the whole run, and a reload can pick
   * it up again from whichever job it had reached.
   */
  const startPolling = useCallback(
    (
      taskId: string,
      jobId: string,
      range: { start: number; end: number } = { start: 0, end: 100 },
      run: GenerationRunProgress = { cardsBefore: 0, jobsBefore: 0 },
    ) => {
      if (!active.current) return;
      stopPolling(taskId);
      const gone = jobGoneTracker();
      let readySince: number | null = null;
      const tick = async () => {
        try {
          const job = await fetchJob(jobId, pollRequest);
          gone.ok();
          const cards = run.cardsBefore + (job.card_count ?? 0);
          if (job.status === "ready") {
            readySince ??= Date.now();
            const step = nextInGenerationRun(job, Date.now() - readySince);
            if (step.kind === "wait") return;
            if (step.kind === "next") {
              // What an earlier source left out stays on the run's note.
              const left = job.error?.trim();
              const next: GenerationRunProgress = {
                cardsBefore: cards,
                jobsBefore: run.jobsBefore + 1,
                notes: left ? [...(run.notes ?? []), left] : run.notes,
              };
              setTasks((prev) =>
                prev.map((task) =>
                  task.id === taskId
                    ? {
                        ...task,
                        jobId: step.jobId,
                        jobIds: [...new Set([...(task.jobIds ?? [jobId]), step.jobId])],
                        runCardsBefore: next.cardsBefore,
                        runJobsBefore: next.jobsBefore,
                        cardsAdded: cards,
                      }
                    : task,
                ),
              );
              startPollingRef.current(taskId, step.jobId, range, next);
              return;
            }
            stopPolling(taskId);
            finishGeneration(taskId, job, cards, [...(run.notes ?? []), step.note].filter(Boolean).join(" ") || undefined);
            return;
          }
          if (job.status === "failed") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              cardsAdded: cards,
              error: job.error ?? "Generation failed",
              // The sections it didn't get to can be continued.
              continueJobId: job.unfinished_chunks?.length ? job.id : undefined,
            });
            return;
          }
          const jobProgress = Math.min(99, Math.max(0, job.progress ?? 0));
          // A run over several sources moves through its sources in equal parts.
          const total = run.jobsBefore + 1 + (job.queued_source_ids?.length ?? 0);
          const runProgress = ((run.jobsBefore + jobProgress / 100) / total) * 100;
          const progress =
            range.start + ((range.end - range.start) * runProgress) / 100;
          const now = Date.now();
          const reading = generationEta(
            {
              progress: job.progress ?? 0,
              sections_total: job.sections_total,
              sections_done: job.sections_done,
              queued: job.queued_source_ids?.length ?? 0,
            },
            now,
            jobStartedAt(job, now),
          );
          setTasks((prev) =>
            prev.map((task) => {
              if (task.id !== taskId) return task;
              return {
                ...task,
                phase: mapJobPhase(job.status),
                progress,
                jobId: job.id,
                cardsAdded: job.card_count != null ? cards : task.cardsAdded,
                eta: nextEta(task, reading),
              };
            }),
          );
        } catch (error) {
          // Transient errors retry; a job that's gone (deck deleted) ends the task.
          if (!gone.failed(error)) return;
          stopPolling(taskId);
          updateTask(taskId, { status: "failed", error: JOB_GONE_MESSAGE });
        }
      };
      const interval = startSerialPolling(tick, 1000);
      pollTimers.current.set(taskId, interval);
    },
    [finishGeneration, stopPolling, updateTask, pollRequest],
  );
  startPollingRef.current = startPolling;

  const startExtractionPolling = useCallback(
    (taskId: string, extractionJobId: string) => {
      if (!active.current) return;
      stopPolling(taskId);
      const gone = jobGoneTracker();
      const tick = async () => {
        try {
          const job = await fetchSourceExtractionJob(
            extractionJobId,
            pollRequest,
          );
          gone.ok();
          if (job.status === "failed") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: job.error ?? "PDF extraction failed",
            });
            return;
          }
          if (job.status === "ready") {
            stopPolling(taskId);
            if (job.generation_job_id) {
              updateTask(taskId, {
                phase: "generating",
                progress: 45,
                jobId: job.generation_job_id,
                pagesCompleted: job.pages_completed,
                pagesTotal: job.pages_total ?? undefined,
              });
              startPolling(taskId, job.generation_job_id, {
                start: 45,
                end: 100,
              });
            } else if (
              job.generation_error?.trim() ||
              (job.generation_status && job.generation_status !== "not_requested")
            ) {
              // The file was read, but the card run that was asked for didn't
              // start: the usage limit was reached, or too many runs were going.
              updateTask(taskId, {
                status: "failed",
                error:
                  job.generation_error?.trim() ||
                  "The file was added, but cards couldn't be made.",
                pagesCompleted: job.pages_completed,
                pagesTotal: job.pages_total ?? undefined,
              });
            } else {
              updateTask(taskId, {
                status: "ready",
                phase: "extracting",
                progress: 100,
                pagesCompleted: job.pages_completed,
                pagesTotal: job.pages_total ?? undefined,
              });
            }
            return;
          }
          updateTask(taskId, (task) => ({
            phase: "extracting",
            progress:
              18 + Math.round(Math.min(100, Math.max(0, job.progress)) * 0.27),
            extractionJobId,
            pagesCompleted: job.pages_completed,
            pagesTotal: job.pages_total ?? undefined,
            eta: nextEta(
              task,
              extractionEta(
                { progress: job.progress, pages_total: job.pages_total, thenGenerates: task.kind === "generation" },
                Date.now(),
              ),
            ),
          }));
        } catch (error) {
          if (!gone.failed(error)) return;
          stopPolling(taskId);
          updateTask(taskId, { status: "failed", error: JOB_GONE_MESSAGE });
        }
      };
      const interval = startSerialPolling(tick, 1000);
      pollTimers.current.set(taskId, interval);
    },
    [startPolling, stopPolling, updateTask, pollRequest],
  );

  /** Terminal state for add-source tasks (kind "source", no generation). */
  const finishSourceAdd = useCallback(
    (taskId: string, source: { id?: string }) => {
      updateTask(taskId, {
        status: "ready",
        progress: 100,
        sourceId: typeof source.id === "string" ? source.id : undefined,
        error: null,
      });
    },
    [updateTask],
  );

  const handleGenerationResponse = useCallback(
    (taskId: string, data: GenerateResponse) => {
      const cardsAdded = data.cards?.length ?? 0;
      if (data.job.status === "ready") {
        finishGeneration(taskId, data.job, cardsAdded);
        return;
      }
      if (data.job.status === "failed") {
        finishGeneration(taskId, data.job, cardsAdded);
        return;
      }
      updateTask(taskId, {
        phase: mapJobPhase(data.job.status),
        progress: Math.min(99, Math.max(8, data.job.progress ?? 8)),
        jobId: data.job.id,
      });
      startPolling(taskId, data.job.id);
    },
    [finishGeneration, startPolling, updateTask],
  );

  const stopGeneration = useCallback(
    async (taskId: string, jobId: string) => {
      const res = await fetchWithDeadline(`/api/jobs/${jobId}/cancel`, {
        method: "POST",
        credentials: "include",
      });
      const { card_count: cardCount = 0, nothing_left: nothingLeft = false } = await readJson<{
        card_count?: number;
        nothing_left?: boolean;
      }>(res);
      stoppedRuns.current.add(taskId);
      // A multi-source run owns its own ending, including the sources it hasn't reached.
      const finishRun = stopHandlers.current.get(taskId);
      if (finishRun) {
        finishRun(cardCount, nothingLeft ? undefined : jobId);
        return;
      }
      stopPolling(taskId);
      setTasks((prev) =>
        prev.map((task) =>
          task.id === taskId
            ? {
                ...task,
                status: "ready",
                phase: "generating",
                progress: 100,
                // A run over several sources keeps the cards its earlier sources made.
                cardsAdded: (task.runCardsBefore ?? 0) + cardCount,
                stopped: true,
                // The sections it had not reached can be written later.
                continueJobId: nothingLeft || onePieceRuns.current.has(taskId) ? undefined : jobId,
                error: null,
              }
            : task,
        ),
      );
    },
    [fetchWithDeadline, stopPolling],
  );

  const dismissTask = useCallback(
    (taskId: string) => {
      stopPolling(taskId);
      // A multi-source run waiting on this job ends rather than hanging; its
      // later sources don't start for a task nobody is following any more.
      dismissedRuns.current.add(taskId);
      stopHandlers.current.get(taskId)?.(0);
      setTasks((prev) => prev.filter((task) => task.id !== taskId));
    },
    [stopPolling],
  );

  const getTaskForProject = useCallback(
    (projectId: string) =>
      tasks.find(
        (task) =>
          task.projectId === projectId &&
          task.kind === "generation" &&
          !isTerminal(task.status),
      ),
    [tasks],
  );

  const startDeckGeneration = useCallback(
    (input: StartDeckGenerationInput) => {
      const taskId = createTaskId();
      const shouldGenerate = input.generate !== false;
      if (input.sourceMode === "topic" || input.scopeText?.trim()) onePieceRuns.current.add(taskId);
      const title =
        input.file?.name ??
        (input.sourceMode === "topic"
          ? truncateTopicTitle(input.topicQuery)
          : input.sourceMode === "notion"
            ? input.notionPageTitle?.trim() || "Notion import"
            : input.sourceMode === "website"
              ? input.websiteUrl?.trim() || "Website import"
              : input.sourceMode === "google-drive"
                ? input.googleDriveFileName?.trim() || "Google Drive import"
                : input.sourceMode === "video" &&
                    input.videoInputMode === "youtube"
                  ? "YouTube import"
                  : input.deckName.trim() ||
                    (shouldGenerate ? "Generating cards" : "Adding source"));

      appendTask({
        id: taskId,
        kind: shouldGenerate ? "generation" : "source",
        title,
        deckName: input.deckName.trim() || undefined,
        phase: input.projectId ? "generating" : "creating",
        status: "running",
        progress: input.projectId ? 12 : 6,
        projectId: input.projectId ?? undefined,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          let activeProjectId = input.projectId;

          if (!activeProjectId) {
            updateTask(taskId, { phase: "creating", progress: 10 });
            const projectRes = await fetchWithDeadline("/api/projects", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: fitDeckName(input.deckName, "New deck"),
                deck_name: fitDeckName(input.deckName, "New deck"),
                settings: input.settings,
              }),
            });
            const project = await readJson<{ id: string }>(projectRes);
            activeProjectId = project.id;
            updateTask(taskId, {
              projectId: project.id,
              phase: "generating",
              progress: 18,
            });
            if (!active.current) return;
            input.onProjectCreated?.(project.id, input.deckName.trim());
          }

          const payload = {
            settings: input.settings,
            chunk_indices: input.chunkIndices,
            scope_text: input.scopeText,
          };

          // Generate from an existing stored source (edited document on the
          // Create page) — no re-upload, just kick off a fresh job.
          if (input.existingSourceId) {
            updateTask(taskId, { phase: "generating", progress: 35 });
            const genRes = await fetchWithDeadline("/api/generate", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                source_id: input.existingSourceId,
                ...payload,
              }),
            });
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(genRes),
            );
            return;
          }

          if (input.sourceMode === "text") {
            if (!shouldGenerate) {
              updateTask(taskId, { phase: "uploading", progress: 40 });
              const res = await fetchWithDeadline("/api/sources/text", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  project_id: activeProjectId,
                  text: input.text?.trim(),
                }),
              });
              finishSourceAdd(taskId, await readJson<{ id?: string }>(res));
              return;
            }
            updateTask(taskId, { phase: "generating", progress: 30 });
            const res = await fetchWithDeadline("/api/generate/text", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                project_id: activeProjectId,
                text: input.text?.trim(),
                ...payload,
              }),
            });
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(res),
            );
            return;
          }

          if (input.sourceMode === "topic") {
            updateTask(taskId, { phase: "generating", progress: 30 });
            const res = await fetchWithDeadline("/api/generate/topic", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                project_id: activeProjectId,
                topic: input.topicQuery?.trim(),
                settings: input.settings,
              }),
            });
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(res),
            );
            return;
          }

          if (input.sourceMode === "notion") {
            if (!input.notionPageId) {
              throw new Error("Pick a Notion page to generate from.");
            }
            updateTask(taskId, { phase: "uploading", progress: 22 });
            const sourceRes = await fetchWithDeadline("/api/sources/notion", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                project_id: activeProjectId,
                page_id: input.notionPageId,
                generate: shouldGenerate,
                ...payload,
              }),
            });
            if (!shouldGenerate) {
              finishSourceAdd(
                taskId,
                await readJson<{ id?: string }>(sourceRes),
              );
              return;
            }
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(sourceRes),
            );
            return;
          }

          if (input.sourceMode === "website") {
            if (!input.websiteUrl?.trim()) {
              throw new Error("Enter a website URL to import.");
            }
            updateTask(taskId, { phase: "uploading", progress: 22 });
            const sourceRes = await fetchWithDeadline("/api/sources/website", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                project_id: activeProjectId,
                url: input.websiteUrl.trim(),
                generate: shouldGenerate,
                ...payload,
              }),
            });
            if (!shouldGenerate) {
              finishSourceAdd(
                taskId,
                await readJson<{ id?: string }>(sourceRes),
              );
              return;
            }
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(sourceRes),
            );
            return;
          }

          if (input.sourceMode === "google-drive") {
            if (!input.googleDriveFileId) {
              throw new Error("Pick a Google Drive file to import.");
            }
            updateTask(taskId, { phase: "uploading", progress: 12 });
            const sourceRes = await fetchWithDeadline(
              "/api/sources/google-drive",
              {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  project_id: activeProjectId,
                  file_id: input.googleDriveFileId,
                  generate: shouldGenerate,
                  ...payload,
                }),
              },
            );
            const imported = await readJson<
              | EnqueueSourceExtractionResponse
              | ({ id?: string } & Partial<GenerateResponse>)
            >(sourceRes);
            if ("extraction_job" in imported && imported.extraction_job) {
              updateTask(taskId, {
                extractionJobId: imported.extraction_job.id,
                sourceId: imported.source.id,
                phase: "extracting",
                progress: 18,
              });
              startExtractionPolling(taskId, imported.extraction_job.id);
              return;
            }
            if (!shouldGenerate) {
              finishSourceAdd(taskId, imported as { id?: string });
              return;
            }
            handleGenerationResponse(taskId, imported as GenerateResponse);
            return;
          }

          if (
            input.sourceMode === "video" &&
            input.videoInputMode === "youtube"
          ) {
            updateTask(taskId, { phase: "uploading", progress: 22 });
            const sourceRes = await fetchWithDeadline("/api/sources/youtube", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                project_id: activeProjectId,
                url: input.youtubeUrl?.trim(),
                raw_text: input.previewRawText,
                generate: shouldGenerate,
                ...payload,
              }),
            });
            if (!shouldGenerate) {
              finishSourceAdd(
                taskId,
                await readJson<{ id?: string }>(sourceRes),
              );
              return;
            }
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(sourceRes),
            );
            return;
          }

          // A photo or screenshot: the server reads it into a text source, and
          // cards then come from that source as they would from pasted text.
          if (input.sourceMode === "image") {
            if (!input.file) {
              throw new Error("Choose a photo or screenshot to add.");
            }
            updateTask(taskId, {
              phase: "uploading",
              progress: 20,
              title: input.file.name,
            });
            const picture = await prepareImageForUpload(input.file);
            const form = new FormData();
            form.append("project_id", activeProjectId!);
            form.append("file", picture, picture.name);
            updateTask(taskId, { phase: "extracting", progress: 30 });
            const sourceRes = await fetchWithDeadline(
              "/api/sources/image",
              { method: "POST", credentials: "include", body: form },
              IMAGE_SOURCE_TIMEOUT_MS,
            );
            const source = await readJson<{ id?: string }>(sourceRes);
            if (!shouldGenerate) {
              finishSourceAdd(taskId, source);
              return;
            }
            if (typeof source.id !== "string") {
              throw new Error("The image could not be saved as a source.");
            }
            updateTask(taskId, {
              phase: "generating",
              progress: 40,
              sourceId: source.id,
            });
            const genRes = await fetchWithDeadline("/api/generate", {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ source_id: source.id, ...payload }),
            });
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(genRes),
            );
            return;
          }

          if (!input.file) {
            throw new Error("Choose a file to upload.");
          }

          // Speech is transcribed inside the request that stores the file.
          const fileKind = detectSourceFileKind(input.file.name, input.file.type);
          const sourceTimeoutMs =
            fileKind === "video" || fileKind === "audio"
              ? TRANSCRIPTION_TIMEOUT_MS
              : undefined;

          const isPdf =
            input.file.type === "application/pdf" ||
            input.file.name.toLowerCase().endsWith(".pdf");
          // Multipart through Vercel fails around ~4.5 MB with plain-text 413.
          // Large documents (and all V2 PDFs) upload via resumable TUS instead.
          const useResumable =
            (PDF_EXTRACTION_V2 && isPdf) ||
            input.file.size > DIRECT_UPLOAD_MAX_BYTES;

          if (useResumable) {
            updateTask(taskId, {
              phase: "uploading",
              progress: 4,
              title: input.file.name,
            });
            const session = await accountSession();
            if (!session?.user.id || !session.access_token) {
              throw new Error("Sign in again before uploading this file.");
            }
            const isPdfV2 = PDF_EXTRACTION_V2 && isPdf;
            const enqueueBody = {
              project_id: activeProjectId,
              filename: input.file.name,
              file_size: input.file.size,
              mime_type: input.file.type || "application/pdf",
              extract_images: input.extractImages !== false,
              generate: shouldGenerate,
              settings: payload.settings,
              chunk_indices: payload.chunk_indices,
            };
            const startQueuedExtraction = (
              queued: EnqueueSourceExtractionResponse,
            ) => {
              updateTask(taskId, {
                extractionJobId: queued.extraction_job.id,
                sourceId: queued.source.id,
                phase: "extracting",
                progress: 18,
              });
              startExtractionPolling(taskId, queued.extraction_job.id);
            };

            // A PDF this person added before is already stored: the server
            // copies that file instead of taking a fresh upload, and the
            // worker reuses its finished extraction. Anything unexpected
            // falls back to the normal upload.
            if (isPdfV2) {
              const signal = accountController.current.signal;
              const sha256 = await fileSha256(input.file, signal).catch(
                (error: unknown) => {
                  if (signal.aborted) throw error;
                  return null;
                },
              );
              if (sha256) {
                const copyResponse = await fetchWithDeadline(
                  "/api/sources/file/enqueue",
                  {
                    method: "POST",
                    credentials: "include",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      ...enqueueBody,
                      copy_from_sha256: sha256,
                    }),
                  },
                ).catch((error: unknown) => {
                  if (signal.aborted) throw error;
                  return null;
                });
                // Over the plan's upload size: say so now, not after a long upload.
                if (copyResponse?.ok || copyResponse?.status === 402) {
                  startQueuedExtraction(
                    await readJson<EnqueueSourceExtractionResponse>(
                      copyResponse,
                    ),
                  );
                  return;
                }
              }
            }

            const storagePath = `${session.user.id}/${activeProjectId}/${Date.now()}-${safeStorageName(input.file.name)}`;
            await resumableUpload(
              input.file,
              storagePath,
              async () => (await accountSession()).access_token,
              (fraction) => {
                updateTask(taskId, {
                  phase: "uploading",
                  progress: 4 + Math.round(fraction * 14),
                });
              },
              SOURCE_FILES_BUCKET,
              accountController.current.signal,
            );

            if (isPdfV2) {
              updateTask(taskId, { phase: "extracting", progress: 18 });
              const enqueueResponse = await fetchWithDeadline(
                "/api/sources/file/enqueue",
                {
                  method: "POST",
                  credentials: "include",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    ...enqueueBody,
                    storage_path: storagePath,
                  }),
                },
              );
              startQueuedExtraction(
                await readJson<EnqueueSourceExtractionResponse>(
                  enqueueResponse,
                ),
              );
              return;
            }

            updateTask(taskId, {
              phase: shouldGenerate ? "generating" : "uploading",
              progress: 35,
            });
            const sourceRes = await fetchWithDeadline(
              "/api/sources/file/from-storage",
              {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  project_id: activeProjectId,
                  storage_path: storagePath,
                  filename: input.file.name,
                  mime_type: input.file.type || "application/octet-stream",
                  extract_images: input.extractImages !== false,
                  generate: shouldGenerate,
                  settings: payload.settings,
                  chunk_indices: payload.chunk_indices,
                }),
              },
              sourceTimeoutMs,
            );
            if (!shouldGenerate) {
              finishSourceAdd(
                taskId,
                await readJson<{ id?: string }>(sourceRes),
              );
              return;
            }
            handleGenerationResponse(
              taskId,
              await readJson<GenerateResponse>(sourceRes),
            );
            return;
          }

          updateTask(taskId, {
            phase: "uploading",
            progress: 20,
            title: input.file.name,
          });
          const form = new FormData();
          form.append("project_id", activeProjectId!);
          form.append("file", input.file, input.file.name);
          form.append("generate", shouldGenerate ? "true" : "false");
          form.append("settings", JSON.stringify(payload.settings));
          if (payload.chunk_indices?.length) {
            form.append("chunk_indices", JSON.stringify(payload.chunk_indices));
          }
          if (input.previewRawText) {
            form.append("raw_text", input.previewRawText);
          }
          if (input.extractImages === false) {
            form.append("extract_images", "false");
          }
          updateTask(taskId, {
            phase: shouldGenerate ? "generating" : "uploading",
            progress: 35,
          });
          const sourceRes = await fetchWithDeadline(
            "/api/sources/file",
            { method: "POST", credentials: "include", body: form },
            sourceTimeoutMs,
          );
          if (!shouldGenerate) {
            finishSourceAdd(taskId, await readJson<{ id?: string }>(sourceRes));
            return;
          }
          handleGenerationResponse(
            taskId,
            await readJson<GenerateResponse>(sourceRes),
          );
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error:
              error instanceof Error ? error.message : "Something went wrong",
          });
        }
      })();

      return taskId;
    },
    [
      appendTask,
      accountSession,
      fetchWithDeadline,
      finishSourceAdd,
      handleGenerationResponse,
      startExtractionPolling,
      updateTask,
    ],
  );

  /**
   * Poll one generation job to completion, mapping its 0–100 progress into the
   * given task-progress range. Resolves with the number of cards created.
   */
  /**
   * Make cards from several sources as one task. The server runs the sources
   * one after another and starts each next one itself, so the run carries on
   * after this page closes; the task follows it job by job.
   */
  const startMultiSourceGeneration = useCallback(
    (input: StartMultiSourceGenerationInput) => {
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: input.deckName.trim() || "Generating cards",
        deckName: input.deckName.trim() || undefined,
        phase: "generating",
        status: "running",
        progress: 4,
        projectId: input.projectId,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const res = await fetchWithDeadline("/api/generate/sources", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              project_id: input.projectId,
              source_ids: input.sources.map((source) => source.id),
              settings: input.settings,
            }),
          });
          const data = await readJson<GenerateResponse>(res);
          if (data.job.status === "failed") throw new Error(data.job.error ?? "Generation failed");
          // Stop or dismiss pressed while the run was being created.
          if (stoppedRuns.current.has(taskId) || dismissedRuns.current.has(taskId)) {
            await fetchWithDeadline(`/api/jobs/${data.job.id}/cancel`, {
              method: "POST",
              credentials: "include",
            }).catch(() => undefined);
            updateTask(taskId, { status: "ready", phase: "generating", progress: 100, cardsAdded: 0, stopped: true, error: null });
            return;
          }
          updateTask(taskId, { jobId: data.job.id, jobIds: [data.job.id] });
          startPolling(taskId, data.job.id);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Generation failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, fetchWithDeadline, startPolling, updateTask],
  );

  const continueGeneration = useCallback(
    (from: ContinueGenerationInput, onNotStarted?: () => void): string | null => {
      const fromTaskId = from.id;
      const continueJobId = from.continueJobId;
      if (!continueJobId) return null;
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: from.title,
        deckName: from.deckName,
        phase: "generating",
        status: "running",
        progress: 12,
        projectId: from.projectId,
        createdAt: Date.now(),
      });
      // One continuation per run: the offer goes as soon as it is taken.
      updateTask(fromTaskId, { continueJobId: undefined });
      void (async () => {
        try {
          const res = await fetchWithDeadline("/api/generate", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ continue_job_id: continueJobId }),
          });
          // 409: the server has nothing left for this run (it was continued
          // elsewhere), unless the run is only still winding down after a stop.
          const refusal =
            res.status === 409
              ? ((await res.clone().json().catch(() => null)) as { code?: string } | null)
              : null;
          const gone = res.status === 409 && refusal?.code !== "RUN_STILL_ENDING";
          try {
            handleGenerationResponse(taskId, await readJson<GenerateResponse>(res));
          } catch (error) {
            // The run did not start (the usage limit, say), so it can still be continued.
            if (!gone) {
              updateTask(fromTaskId, { continueJobId });
              onNotStarted?.();
            }
            throw error;
          }
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Generation failed",
          });
        }
      })();
      return taskId;
    },
    [appendTask, fetchWithDeadline, handleGenerationResponse, updateTask],
  );

  const followGenerationRun = useCallback(
    (input: FollowGenerationRunInput) => {
      const following = tasksRef.current.find(
        (task) => task.jobId === input.jobId || task.jobIds?.includes(input.jobId) || (input.taskId && task.id === input.taskId),
      );
      if (following) return following.id;
      const taskId = input.taskId ?? createTaskId();
      const task: BackgroundTask = {
        id: taskId,
        kind: "generation",
        title: input.title?.trim() || input.deckName?.trim() || "Generating cards",
        deckName: input.deckName?.trim() || undefined,
        phase: "generating",
        status: "running",
        progress: 8,
        projectId: input.projectId,
        jobId: input.jobId,
        jobIds: [input.jobId],
        cardsAdded: input.cardsAdded,
        createdAt: Date.now(),
      };
      tasksRef.current = [task, ...tasksRef.current];
      appendTask(task);
      startPolling(taskId, input.jobId);
      return taskId;
    },
    [appendTask, startPolling],
  );

  const startAnkiPolling = useCallback(
    (taskId: string, jobId: string) => {
      stopPolling(taskId);
      const gone = jobGoneTracker();
      const interval = setInterval(async () => {
        try {
          const job = await fetchAnkiImportJob(jobId, pollRequest);
          gone.ok();
          if (job.status === "ready") {
            stopPolling(taskId);
            analytics.capture("deck_imported", {
              source: "anki",
              card_count: job.result?.cardsImported,
            });
            updateTask(taskId, {
              status: "ready",
              phase: "importing",
              progress: 100,
              ankiResult: job.result ?? undefined,
              error: null,
            });
            return;
          }
          if (job.status === "failed") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: job.error ?? "Import failed",
            });
            return;
          }
          // Map server progress (0-100) into the post-upload 55-99 band.
          const clamped = Math.max(0, Math.min(100, job.progress ?? 0));
          const display = 55 + Math.round((clamped / 100) * 44);
          const stage = ankiImportStage(job.status, job.phase);
          updateTask(taskId, (task) => ({
            phase: "importing",
            importPhase: stage,
            progress: Math.max(56, display),
            // Waiting its turn says nothing about how long the import will take.
            eta: stage === "queued" ? undefined : nextEta(task, percentEta("importing", clamped, Date.now())),
          }));
        } catch (error) {
          if (!gone.failed(error)) return;
          stopPolling(taskId);
          updateTask(taskId, { status: "failed", error: JOB_GONE_MESSAGE });
        }
      }, 1500);
      pollTimers.current.set(taskId, interval);
    },
    [stopPolling, updateTask, pollRequest],
  );

  const startAnkiExportPolling = useCallback(
    (taskId: string, jobId: string) => {
      stopPolling(taskId);
      const gone = jobGoneTracker();
      const tick = async () => {
        try {
          const job = await fetchAnkiExportJob(jobId, pollRequest);
          gone.ok();
          if (job.status === "ready") {
            stopPolling(taskId);
            let download: Awaited<ReturnType<typeof fetchAnkiExportDownload>>;
            try {
              download = await fetchAnkiExportDownload(jobId, fetchWithDeadline);
            } catch (error) {
              // Polling has stopped, so the catch below could never fail the task.
              updateTask(taskId, {
                status: "failed",
                error:
                  error instanceof Error && error.message
                    ? `Could not download the export: ${error.message}`
                    : "Could not download the export. Export the deck again.",
              });
              return;
            }
            triggerBrowserDownload(download.url, download.filename);
            updateTask(taskId, {
              status: "ready",
              progress: 100,
              exportDownloadUrl: download.url,
              exportFilename: download.filename,
              exportSize: download.size ?? undefined,
              exportCarriesProgress: Boolean(job.result && (job.result.scheduledExported > 0 || job.result.reviewLogsExported > 0)),
              error: null,
            });
            return;
          }
          if (job.status === "failed" || job.status === "expired") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: job.error ?? "Export failed",
            });
            return;
          }
          updateTask(taskId, (task) => ({
            phase: "exporting",
            exportPhase: job.phase ?? undefined,
            progress: Math.max(6, Math.min(99, job.progress ?? 0)),
            eta: nextEta(task, percentEta("exporting", job.progress ?? 0, Date.now())),
          }));
        } catch (error) {
          if (!gone.failed(error)) return;
          stopPolling(taskId);
          updateTask(taskId, { status: "failed", error: JOB_GONE_MESSAGE });
        }
      };
      const interval = startSerialPolling(tick, 1500);
      pollTimers.current.set(taskId, interval);
    },
    [stopPolling, updateTask, pollRequest, fetchWithDeadline],
  );

  const startAnkiExport = useCallback(
    (projectId: string, title: string, opts?: { jobId?: string; includeProgress?: boolean }) => {
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "anki-export",
        title,
        phase: "exporting",
        status: "running",
        progress: 4,
        projectId,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const res = await fetchWithDeadline("/api/export/enqueue", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              project_id: projectId,
              job_id: opts?.jobId,
              include_progress: opts?.includeProgress,
            }),
          });
          const { jobId, filename } = await readJson<EnqueueAnkiExportResponse>(res);
          updateTask(taskId, { jobId, exportFilename: filename, progress: 6 });
          startAnkiExportPolling(taskId, jobId);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Export failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, updateTask, startAnkiExportPolling, fetchWithDeadline],
  );

  const startAnkiImport = useCallback(
    (file: File, opts?: { deckName?: string; scheduling?: boolean }) => {
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "anki-import",
        title: file.name,
        phase: "importing",
        status: "running",
        progress: 12,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const deckName = opts?.deckName?.trim() || undefined;
          const scheduling = opts?.scheduling !== false;

          // Small packages go straight through the request body and import inline.
          if (file.size <= DIRECT_UPLOAD_MAX_BYTES) {
            updateTask(taskId, { phase: "importing", progress: 25 });
            const form = new FormData();
            form.append("file", file, file.name);
            if (deckName) form.append("deck_name", deckName);
            if (!scheduling) form.append("scheduling", "false");

            const res = await fetchWithDeadline("/api/import/anki", {
              method: "POST",
              credentials: "include",
              body: form,
            });
            const imported = await readJson<AnkiImportResult>(res);
            analytics.capture("deck_imported", {
              source: "anki",
              card_count: imported.cardsImported,
            });
            updateTask(taskId, {
              status: "ready",
              progress: 100,
              ankiResult: imported,
              error: null,
            });
            return;
          }

          // Large packages: resumable upload to storage, then an async durable
          // job the client polls (worker handles multi-GB; small ones run inline).
          updateTask(taskId, { phase: "uploading", progress: 6 });
          const prepareRes = await fetchWithDeadline(
            "/api/import/anki/prepare",
            {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ filename: file.name }),
            },
          );
          const { storagePath, slimUploads } = await readJson<{
            storagePath: string;
            slimUploads?: boolean;
          }>(prepareRes);

          // A large package first drops the images the server already has
          // (an earlier import of this deck, or the shared pool), so only
          // what is new uploads. Anything unexpected: upload it whole.
          let upload = file;
          if (slimUploads && file.size >= SLIM_UPLOAD_MIN_BYTES) {
            const signal = accountController.current.signal;
            try {
              const { buildSlimPackage, canBuildSlimPackage } = await import(
                "@/lib/import/apkg-slim/slim-package"
              );
              if (canBuildSlimPackage()) {
                updateTask(taskId, { phase: "checking", progress: 1 });
                let lastShown = 0;
                const slim = await buildSlimPackage(file, {
                  signal,
                  fetchKnown: async (keys) => {
                    const res = await fetchWithDeadline(
                      "/api/import/anki/media/known",
                      {
                        method: "POST",
                        credentials: "include",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ keys }),
                      },
                    );
                    return (await readJson<{ known: string[] }>(res)).known;
                  },
                  onProgress: (done, total) => {
                    const progress = 1 + Math.round((done / total) * 5);
                    if (progress === lastShown) return;
                    lastShown = progress;
                    updateTask(taskId, { phase: "checking", progress });
                  },
                });
                if (slim) {
                  upload = slim.file;
                  analytics.capture("anki_import_slim_upload", {
                    original_mb: Math.round(slim.stats.originalBytes / 1e6),
                    slim_mb: Math.round(slim.stats.slimBytes / 1e6),
                    media_entries: slim.stats.mediaEntries,
                    already_stored: slim.stats.alreadyStored,
                    check_seconds: Math.round(slim.stats.checkMs / 1000),
                  });
                }
              }
            } catch (error) {
              if (signal.aborted) throw error;
              console.warn("[anki-import] uploading the whole package", error);
            }
          }
          updateTask(taskId, { phase: "uploading", progress: 6 });

          await resumableUpload(
            upload,
            storagePath,
            async () => (await accountSession()).access_token,
            (fraction) => {
              updateTask(taskId, (task) => ({
                phase: "uploading",
                progress: Math.min(54, 6 + Math.round(fraction * 48)),
                // The upload at its own pace, then the server's work on a package this size.
                eta: nextEta(task, percentEta("uploading", fraction * 100, Date.now(), usualAnkiImportMs(file.size))),
              }));
            },
            ANKG_IMPORTS_BUCKET,
            accountController.current.signal,
          );

          updateTask(taskId, { phase: "importing", progress: 55 });
          const enqueueRes = await fetchWithDeadline(
            "/api/import/anki/enqueue",
            {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                storage_path: storagePath,
                filename: file.name,
                // The original size, even when a slim package was sent: it
                // decides whether the worker takes the job, and a slim
                // AnKing (a few MB) is still 28,000 cards of work.
                file_size: file.size,
                deck_name: deckName,
                scheduling,
              }),
            },
          );
          const { jobId } =
            await readJson<EnqueueAnkiImportResponse>(enqueueRes);
          updateTask(taskId, { jobId, phase: "importing", progress: 56 });
          startAnkiPolling(taskId, jobId);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: formatApkgUploadError(error),
          });
        }
      })();

      return taskId;
    },
    [
      appendTask,
      updateTask,
      startAnkiPolling,
      fetchWithDeadline,
      accountSession,
    ],
  );

  useEffect(() => {
    active.current = true;
    accountController.current = new AbortController();
    const timers = pollTimers.current;
    return () => {
      active.current = false;
      accountController.current.abort();
      timers.forEach((timer) => clearInterval(timer));
      timers.clear();
    };
  }, []);

  // Runs the server is still doing carry on across a reload, a closed tab or
  // window, or the desktop app being quit: they're saved here and picked up
  // again when the app opens.
  const resumedRef = useRef(false);
  useEffect(() => {
    if (!userId || resumedRef.current) return;
    resumedRef.current = true;
    const saved = readSavedTasks(userId);
    if (saved.length === 0) return;
    const now = Date.now();
    const restored: BackgroundTask[] = [];
    for (const task of saved) {
      if (tasksRef.current.some((current) => current.id === task.id)) continue;
      if (task.status !== "running") {
        // Finished a moment ago: shown as it ended, for a page that opens now.
        if (now - task.createdAt < SAVED_RUNNING_MS) restored.push({ ...task });
        continue;
      }
      restored.push({ ...task });
    }
    if (restored.length === 0) return;
    tasksRef.current = [...restored, ...tasksRef.current];
    setTasks((prev) => [...restored.filter((task) => !prev.some((p) => p.id === task.id)), ...prev]);
    // Seen as already finished, so they don't announce themselves again.
    for (const task of restored) seenStatuses.current.set(task.id, task.status);
    for (const task of restored) {
      if (task.status !== "running") continue;
      if (task.jobId) {
        startPolling(task.id, task.jobId, { start: 0, end: 100 }, {
          cardsBefore: task.runCardsBefore ?? 0,
          jobsBefore: task.runJobsBefore ?? 0,
        });
      } else if (task.extractionJobId) {
        startExtractionPolling(task.id, task.extractionJobId);
      }
    }
  }, [startExtractionPolling, startPolling, userId]);

  useEffect(() => {
    if (!userId || !resumedRef.current) return;
    try {
      window.localStorage.setItem(`${SAVED_TASKS_KEY}:${userId}`, JSON.stringify(savedBackgroundTasks(tasks)));
    } catch {
      // Storage full or blocked: runs just aren't picked up after a reload.
    }
  }, [tasks, userId]);

  const [inlineProjectId, setInlineProjectId] = useState<string | null>(null);

  const value = useMemo(
    () => ({
      tasks,
      activeCount: tasks.filter((task) => task.status === "running").length,
      inlineProjectId,
      setInlineProjectId,
      dismissTask,
      getTaskForProject,
      startDeckGeneration,
      startMultiSourceGeneration,
      stopGeneration,
      continueGeneration,
      followGenerationRun,
      startAnkiImport,
      startAnkiExport,
    }),
    [
      tasks,
      inlineProjectId,
      dismissTask,
      getTaskForProject,
      startDeckGeneration,
      startMultiSourceGeneration,
      stopGeneration,
      continueGeneration,
      followGenerationRun,
      startAnkiImport,
      startAnkiExport,
    ],
  );

  return (
    <BackgroundTasksContext.Provider value={value}>
      {children}
    </BackgroundTasksContext.Provider>
  );
}

export function useBackgroundTasks() {
  const ctx = useContext(BackgroundTasksContext);
  if (!ctx) {
    throw new Error("useBackgroundTasks requires BackgroundTasksProvider");
  }
  return ctx;
}
