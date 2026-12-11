import { posthog } from "@/lib/posthog";
import {
  ankiExportReadyLabel,
  etaLeftMs,
  extractionEta,
  generationEta,
  nextInGenerationRun,
  percentEta,
  startSerialPolling,
  updateTaskEta,
  usualAnkiImportMs,
} from "@deephaus/shared";
import type {
  AnkiExportJobResponse,
  AnkiImportJobResponse,
  AnkiImportResponse,
  SourceExtractionJobResponse,
} from "@deephaus/api-client";
import * as Sharing from "expo-sharing";
import * as Linking from "expo-linking";
import type { EtaModel, EtaReading, EtaTrack, GenerationJob, GenerationSettings } from "@deephaus/shared";
import AsyncStorage from "@react-native-async-storage/async-storage";
// The resumable download task with progress callbacks lives in the legacy API.
import * as LegacyFileSystem from "expo-file-system/legacy";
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
import { createDeepHausClient } from "@deephaus/api-client";
import { interruptedTaskMessage } from "@/lib/interrupted-task";
import { deckWorkedOn } from "@/lib/deck-activity";
import { markPowerSyncServerWrite } from "@/lib/powersync";
import { useAuth } from "@/lib/auth-context";
import { API_BASE_URL } from "@/lib/config";
import { supabase } from "@/lib/config";
import {
  useTaskLiveActivities,
  type TaskLiveActivityState,
} from "@/lib/live-activities/use-task-live-activities";
import {
  resumableUpload,
  resumableUploadTarget,
  safeStorageName,
} from "@/lib/resumable-upload";
import { checkJobStall, createStallTracker } from "@/lib/background-job-stall";
import {
  GENERATION_TIMEOUT_MESSAGE,
  GENERATION_TIMEOUT_MS,
  checkExtractionStall,
  createJobPollState,
  decideJobPoll,
  isJobGone,
  jobSignature,
  refusedGenerationMessage,
  shouldPollNow,
} from "@/lib/job-polling";

const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
/** Videos are transcribed in one request that takes at most 25 MB (see the web's lib/video/limits.ts). */
const MAX_VIDEO_UPLOAD_BYTES = 25 * 1024 * 1024;
const VIDEO_FILE_RE = /\.(mp4|webm|mov|m4v|mpeg|mpg|mkv)$/i;
const SOURCE_FILES_BUCKET = "pdfs";
const TASKS_STORAGE_KEY = "@deephaus/background-tasks";
/** A task the phone stopped waiting on is not looked at again once it is this old. */
const OPEN_JOB_MAX_AGE_MS = 24 * 60 * 60_000;

export type BackgroundTaskKind = "generation" | "anki-import" | "anki-export";
export type BackgroundTaskPhase =
  | "uploading"
  | "generating"
  | "importing"
  | "chunking"
  | "extracting"
  | "exporting"
  | "downloading";
export type BackgroundTaskStatus = "running" | "ready" | "failed";

export type BackgroundTask = {
  id: string;
  kind: BackgroundTaskKind;
  title: string;
  phase: BackgroundTaskPhase;
  status: BackgroundTaskStatus;
  progress: number;
  projectId?: string;
  jobId?: string;
  extractionJobId?: string;
  cardsAdded?: number;
  error?: string | null;
  ankiResult?: AnkiImportResponse;
  /** Server-side phase of an export job: loading, media, packaging, uploading. */
  exportPhase?: string;
  exportFilename?: string;
  exportSize?: number;
  /** The finished export carries schedules or review history. */
  exportCarriesProgress?: boolean;
  /** Local file of a finished export, ready to share again. */
  exportLocalUri?: string;
  /** Deck a generation task adds to, named in the finished banner. */
  deckName?: string;
  /** The person stopped this run; the cards it had made stay. */
  stopped?: boolean;
  /** A run over several sources: cards made, and jobs finished, before the current job. */
  runCardsBefore?: number;
  runJobsBefore?: number;
  /** A note on a finished run, such as sources that didn't start. */
  note?: string;
  /**
   * The job of a run that ended with sections unwritten (stopped, at the usage
   * limit, cut off): a new run can continue it over just those sections.
   */
  continueJobId?: string;
  /**
   * On a failed task: the phone stopped waiting, but the server job had not ended.
   * It is still looked at now and then, so the row can put itself right if the job
   * finishes after all.
   */
  serverJobOpen?: boolean;
  createdAt: number;
  progressStartedAt?: number;
  /** The measured pace of the work in hand, and when it should end (time-left estimate). */
  eta?: EtaTrack;
};

/** What every server job has in common, as far as polling it goes. */
type PolledJob = { status: string; phase?: string | null; progress?: number | null };

type JobPoller<Job extends PolledJob> = {
  intervalMs: number;
  fetchJob: () => Promise<Job>;
  /** Handles a job that has ended, well or badly, and returns true. False while it is still going. */
  finish: (job: Job) => boolean | Promise<boolean>;
  /** Puts a job that is still going on its row. */
  show: (job: Job) => void;
  /** Anything beyond status, phase and progress that shows the job is moving. */
  detail?: (job: Job) => string | number | null;
  /** Why to stop waiting on a job that is still going, or null. */
  stalled?: (job: Job) => string | null;
  timeoutMs?: number;
  timeoutMessage?: string;
};

type PollOptions = {
  /** The task already failed here with its job still open: only look in now and then. */
  gaveUp?: boolean;
  /** Where a run over several sources has got to (the server starts each next source itself). */
  run?: { cardsBefore: number; jobsBefore: number };
};

/** A card run started elsewhere (by the Create assistant on the server) for this phone to follow. */
export type FollowGenerationRunInput = {
  projectId: string;
  deckName?: string;
  jobId: string;
  title?: string;
  /** Reuse this task (a saved conversation's row) instead of adding one. */
  taskId?: string;
  cardsAdded?: number;
};

export type GenerationTaskMeta = { deckName?: string };

/** A run to carry on: a live task, or one restored from a saved conversation. */
export type ContinueGenerationInput = {
  id: string;
  title: string;
  continueJobId?: string;
  projectId?: string;
  deckName?: string;
};

/** The latest finished generation run for a deck, shown on its Cards tab. */
export type RecentGenerationRun = {
  taskId: string;
  jobId: string;
  cardsAdded: number;
  sourceLabel: string;
  finishedAt: number;
  /** "New" badges clear once the deck screen is left or another run starts. */
  badgesSeen: boolean;
  /** The "cards added" notice stays until dismissed or another run starts. */
  noticeDismissed: boolean;
};

type BackgroundTasksContextValue = {
  tasks: BackgroundTask[];
  activeCount: number;
  dismissTask: (taskId: string) => void;
  /**
   * Call before sending a failed task's work again. Asks the server once whether the
   * task's job is in fact still going or finished; if so the row shows that again and
   * this resolves true, and nothing should be sent a second time.
   */
  recheckTask: (taskId: string) => Promise<boolean>;
  getTaskForProject: (projectId: string) => BackgroundTask | undefined;
  recentRuns: Record<string, RecentGenerationRun>;
  markRunSeen: (projectId: string) => void;
  dismissRunNotice: (projectId: string) => void;
  startGenerationFromText: (
    projectId: string,
    text: string,
    settings?: Partial<GenerationSettings>,
    meta?: GenerationTaskMeta,
  ) => string;
  startGenerationFromFile: (
    projectId: string,
    uri: string,
    filename: string,
    type: "pdf" | "any",
    settings?: Partial<GenerationSettings>,
    fileSize?: number,
    mimeType?: string,
    meta?: GenerationTaskMeta,
  ) => string;
  startGenerationFromYoutube: (
    projectId: string,
    url: string,
    settings?: Partial<GenerationSettings>,
    meta?: GenerationTaskMeta,
  ) => string;
  startGenerationFromWebsite: (
    projectId: string,
    url: string,
    settings?: Partial<GenerationSettings>,
    meta?: GenerationTaskMeta,
  ) => string;
  startGenerationFromTopic: (
    projectId: string,
    topic: string,
    settings?: Partial<GenerationSettings>,
    meta?: GenerationTaskMeta,
  ) => string;
  /**
   * Makes cards from a source already in the deck, or just some of its
   * sections (chunk indices), as Create's outline checklist does.
   */
  startGenerationFromSource: (
    projectId: string,
    sourceId: string,
    title: string,
    settings?: Partial<GenerationSettings>,
    meta?: GenerationTaskMeta & { chunkIndices?: number[] },
  ) => string;
  /** Stops a running generation; the cards it already made stay. */
  stopGeneration: (taskId: string) => Promise<void>;
  /**
   * Carries on a run that ended with sections unwritten, over just those
   * sections; returns the new task, or null when there is nothing to continue.
   * `onNotStarted` runs when the new run could not start and the old one can
   * still be continued (the usage limit is still reached, say).
   */
  continueGeneration: (from: ContinueGenerationInput, onNotStarted?: () => void) => string | null;
  /**
   * Follows a card run the server started (the Create assistant's), or picks
   * one back up by its job; returns the task id. Calling it again for the same
   * job or task reuses that row.
   */
  followGenerationRun: (input: FollowGenerationRunInput) => string;
  startAnkiImport: (
    uri: string,
    filename: string,
    opts?: {
      deckName?: string;
      scheduling?: boolean;
      fileSize?: number;
      mimeType?: string;
    },
  ) => string;  /** Package a deck as .apkg in the background, download it and open the share sheet. */
  startAnkiExport: (
    projectId: string,
    title: string,
    opts?: { jobId?: string; includeProgress?: boolean },
  ) => string;
};

const BackgroundTasksContext =
  createContext<BackgroundTasksContextValue | null>(null);

function createTaskId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function isTerminal(status: BackgroundTaskStatus) {
  return status === "ready" || status === "failed";
}

/** Where a tap on the task's Live Activity lands; mirrors the banner's openTask. */
function taskDeepLink(task: BackgroundTask): string {
  if (task.kind === "generation" && task.projectId) {
    return Linking.createURL(`/decks/${task.projectId}`);
  }
  if (task.kind === "anki-import") return Linking.createURL("/home/import");
  return Linking.createURL("/home");
}

function toLiveActivityState(task: BackgroundTask): TaskLiveActivityState {
  return {
    id: task.id,
    kind: task.kind,
    title: task.title,
    sourceLabel: generationSourceLabel(task),
    deckName: task.deckName,
    phaseLabel: taskPhaseLabel(task),
    progress: task.progress,
    status: task.status,
    createdAt: task.createdAt,
    progressStartedAt: task.progressStartedAt,
    etaMs: estimateTaskEtaMs(task),
    cardsAdded: task.cardsAdded,
    error: task.error,
    url: taskDeepLink(task),
  };
}

export function BackgroundTasksProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return (
    <AccountBackgroundTasks
      key={user?.id ?? "signed-out"}
      userId={user?.id ?? null}
    >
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
  const storageKey = `${TASKS_STORAGE_KEY}:${userId ?? "signed-out"}`;
  const api = useMemo(
    () =>
      createDeepHausClient({
        baseUrl: API_BASE_URL,
        onMutationSuccess: markPowerSyncServerWrite,
        getAccessToken: async () => {
          if (!active.current || !userId)
            throw new Error(
              "The account changed. Open this task from the original account.",
            );
          const {
            data: { session },
          } = await supabase.auth.getSession();
          if (!active.current || session?.user.id !== userId)
            throw new Error("The account changed.");
          return session.access_token;
        },
      }),
    [userId],
  );
  const [tasks, setTasks] = useState<BackgroundTask[]>([]);
  const tasksRef = useRef(tasks);
  tasksRef.current = tasks;
  // Dynamic Island / Lock Screen progress for running tasks (iOS only).
  const liveActivityTasks = useMemo(() => tasks.map(toLiveActivityState), [tasks]);
  useTaskLiveActivities(liveActivityTasks);
  const [recentRuns, setRecentRuns] = useState<
    Record<string, RecentGenerationRun>
  >({});
  const [recentRunsLoaded, setRecentRunsLoaded] = useState(false);
  const recentRunsKey = `${storageKey}:recent-runs`;
  const pollTimers = useRef<Map<string, ReturnType<typeof setInterval>>>(
    new Map(),
  );
  const storageLoadedRef = useRef(false);
  /** Runs over a topic: one piece, so a stopped one leaves nothing to continue. */
  const topicRuns = useRef(new Set<string>());
  const resumedTasksRef = useRef<Set<string>>(new Set());
  const restoredTaskIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    void AsyncStorage.getItem(storageKey)
      .then((stored) => {
        if (stored && active.current && userId) {
          const restored = JSON.parse(stored) as BackgroundTask[];
          restoredTaskIdsRef.current = new Set(restored.map((task) => task.id));
          setTasks(restored);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        storageLoadedRef.current = true;
      });
  }, []);

  const updateTask = useCallback(
    (taskId: string, change: Partial<BackgroundTask> | ((task: BackgroundTask) => Partial<BackgroundTask>)) => {
      if (typeof change !== "function" && change.status === "failed") posthog.capture("background_job_failed");
      if (!active.current) return;
      setTasks((prev) =>
        prev.map((task) =>
          task.id === taskId ? { ...task, ...(typeof change === "function" ? change(task) : change) } : task,
        ),
      );
    },
    [],
  );

  const appendTask = useCallback((task: BackgroundTask) => {
    if (!active.current || !userId) return;
    setTasks((prev) => [task, ...prev]);
    // A new run retires the previous run's badges and notice for that deck.
    const projectId = task.kind === "generation" ? task.projectId : undefined;
    if (projectId) {
      setRecentRuns((prev) =>
        prev[projectId]
          ? {
              ...prev,
              [projectId]: {
                ...prev[projectId],
                badgesSeen: true,
                noticeDismissed: true,
              },
            }
          : prev,
      );
    }
  }, []);

  const markRunSeen = useCallback((projectId: string) => {
    setRecentRuns((prev) =>
      prev[projectId] && !prev[projectId].badgesSeen
        ? { ...prev, [projectId]: { ...prev[projectId], badgesSeen: true } }
        : prev,
    );
  }, []);

  const dismissRunNotice = useCallback((projectId: string) => {
    setRecentRuns((prev) =>
      prev[projectId] && !prev[projectId].noticeDismissed
        ? { ...prev, [projectId]: { ...prev[projectId], noticeDismissed: true } }
        : prev,
    );
  }, []);

  const stopPolling = useCallback((taskId: string) => {
    const timer = pollTimers.current.get(taskId);
    if (timer) {
      clearInterval(timer);
      pollTimers.current.delete(taskId);
    }
  }, []);

  // One poller per task. lib/job-polling.ts decides what each answer leads to: a
  // dropped connection or a token that can't be renewed keeps it going, and only the
  // server saying the job is gone, or the job running far too long, fails the task.
  const runJobPoller = useCallback(
    <Job extends PolledJob>(
      taskId: string,
      poller: JobPoller<Job>,
      options: PollOptions = {},
    ) => {
      if (!active.current) return;
      stopPolling(taskId);
      const state = createJobPollState(Date.now(), options);
      let interval: ReturnType<typeof setInterval> | undefined;
      // True once this task's polling was stopped, or handed to another job, while
      // a request was out.
      const stale = () => pollTimers.current.get(taskId) !== interval;
      const tick = async () => {
        if (!shouldPollNow(state)) return;
        let job: Job;
        try {
          job = await poller.fetchJob();
        } catch (error) {
          if (stale()) return;
          const decision = decideJobPoll(state, { kind: "error", error });
          if (decision.action === "fail") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: decision.error,
              serverJobOpen: undefined,
            });
          }
          return;
        }
        if (stale()) return;
        if (await poller.finish(job)) {
          updateTask(taskId, { serverJobOpen: undefined });
          return;
        }
        const decision = decideJobPoll(
          state,
          {
            kind: "running",
            signature: jobSignature({ ...job, detail: poller.detail?.(job) }),
            stalled: poller.stalled?.(job),
          },
          { timeoutMs: poller.timeoutMs, timeoutMessage: poller.timeoutMessage },
        );
        if (decision.action === "keep-polling") return;
        if (decision.action === "stop") {
          stopPolling(taskId);
          updateTask(taskId, { serverJobOpen: undefined });
          return;
        }
        if (decision.action === "fail") {
          // The job is still open on the server, so polling goes on at a slow pace:
          // if it finishes after all, the row says so instead of inviting a second send.
          if (!decision.jobOpen) stopPolling(taskId);
          updateTask(taskId, {
            status: "failed",
            error: decision.error,
            serverJobOpen: decision.jobOpen || undefined,
          });
          return;
        }
        if (decision.action === "revive") {
          updateTask(taskId, {
            status: "running",
            error: null,
            serverJobOpen: undefined,
          });
        }
        poller.show(job);
      };
      interval = startSerialPolling(tick, poller.intervalMs);
      pollTimers.current.set(taskId, interval);
    },
    [stopPolling, updateTask],
  );

  const startPollingRef = useRef<(taskId: string, jobId: string, options?: PollOptions) => void>(() => {});
  const startPolling = useCallback(
    (taskId: string, jobId: string, options?: PollOptions) => {
      const run = options?.run ?? { cardsBefore: 0, jobsBefore: 0 };
      // When this job finished: the next source of its run may take a moment to start.
      let readySince: number | null = null;
      runJobPoller<GenerationJob & { card_count?: number }>(
        taskId,
        {
          intervalMs: 1000,
          timeoutMs: GENERATION_TIMEOUT_MS,
          timeoutMessage: GENERATION_TIMEOUT_MESSAGE,
          fetchJob: async () =>
            (await api.getJob(jobId)) as GenerationJob & { card_count?: number },
          detail: (job) => job.card_count ?? null,
          finish: (job) => {
            const cards = run.cardsBefore + (job.card_count ?? 0);
            if (job.status === "ready") {
              readySince ??= Date.now();
              const step = nextInGenerationRun(job, Date.now() - readySince);
              // Still "going" to the poller, so the row keeps its progress while the next source starts.
              if (step.kind === "wait") return false;
              if (step.kind === "next") {
                const next = { cardsBefore: cards, jobsBefore: run.jobsBefore + 1 };
                stopPolling(taskId);
                updateTask(taskId, {
                  jobId: step.jobId,
                  cardsAdded: cards,
                  runCardsBefore: next.cardsBefore,
                  runJobsBefore: next.jobsBefore,
                });
                startPollingRef.current(taskId, step.jobId, { run: next });
                return true;
              }
              stopPolling(taskId);
              updateTask(taskId, {
                status: "ready",
                phase: "generating",
                progress: 100,
                jobId: job.id,
                cardsAdded: cards,
                error: null,
                ...(job.cancel_requested_at ? { stopped: true } : {}),
                // What the run left out (sections it could not read, or the usage
                // limit came before), and sources that didn't start.
                note: [job.error?.trim(), step.note].filter(Boolean).join(" ") || undefined,
                continueJobId: job.unfinished_chunks?.length ? job.id : undefined,
              });
              return true;
            }
            if (job.status === "failed") {
              stopPolling(taskId);
              updateTask(taskId, {
                status: "failed",
                cardsAdded: cards,
                error: job.error ?? "Generation failed",
                continueJobId: job.unfinished_chunks?.length ? job.id : undefined,
              });
              return true;
            }
            return false;
          },
          show: (job) => {
            const jobProgress = Math.min(99, Math.max(0, job.progress ?? 0));
            // A run over several sources moves through its sources in equal parts.
            const total = run.jobsBefore + 1 + (job.queued_source_ids?.length ?? 0);
            const progress = Math.min(99, ((run.jobsBefore + jobProgress / 100) / total) * 100);
            const phase: BackgroundTaskPhase =
              job.status === "extracting" || job.status === "uploaded"
                ? "extracting"
                : job.status === "chunking"
                  ? "chunking"
                  : "generating";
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
                  phase,
                  progress,
                  jobId: job.id,
                  cardsAdded: run.cardsBefore + (job.card_count ?? 0) || task.cardsAdded,
                  progressStartedAt:
                    task.progressStartedAt ??
                    (progress >= 10 ? now : undefined),
                  eta: nextEta(task, reading),
                };
              }),
            );
          },
        },
        options,
      );
    },
    [api, runJobPoller, stopPolling, updateTask],
  );
  startPollingRef.current = startPolling;

  const startExtractionPolling = useCallback(
    (taskId: string, extractionJobId: string, options?: PollOptions) => {
      // Extraction runs on its own worker. With that worker down the job would sit
      // here for good, and its deck's composer would stay blocked.
      const stall = createStallTracker();
      runJobPoller<SourceExtractionJobResponse>(
        taskId,
        {
          intervalMs: 1_000,
          fetchJob: () => api.getSourceExtractionJob(extractionJobId),
          // The worker's heartbeat touches updated_at, so a job being worked on
          // always reads as moving.
          detail: (job) => `${job.pages_completed}:${job.updated_at ?? ""}`,
          stalled: (job) => checkExtractionStall(stall, job),
          finish: (job) => {
            if (job.status === "failed") {
              stopPolling(taskId);
              updateTask(taskId, {
                status: "failed",
                error: job.error ?? "PDF extraction failed",
              });
              return true;
            }
            if (job.status !== "ready") return false;
            stopPolling(taskId);
            if (job.generation_job_id) {
              updateTask(taskId, {
                status: "running",
                error: null,
                phase: "generating",
                progress: 45,
                jobId: job.generation_job_id,
              });
              startPolling(taskId, job.generation_job_id);
              return true;
            }
            // Read, but with no card run. Either none was asked for, or it was
            // refused: the usage limit was reached, or too many runs were going.
            const refused = refusedGenerationMessage(job);
            updateTask(
              taskId,
              refused
                ? { status: "failed", error: refused }
                : {
                    status: "ready",
                    phase: "extracting",
                    progress: 100,
                    error: null,
                  },
            );
            return true;
          },
          show: (job) =>
            updateTask(taskId, (task) => ({
              phase: "extracting",
              progress:
                18 + Math.round(Math.min(100, Math.max(0, job.progress)) * 0.27),
              eta: nextEta(
                task,
                extractionEta(
                  { progress: job.progress, pages_total: job.pages_total, thenGenerates: task.kind === "generation" },
                  Date.now(),
                ),
              ),
            })),
        },
        options,
      );
    },
    [api, runJobPoller, startPolling, stopPolling, updateTask],
  );

  const startAnkiPolling = useCallback(
    (taskId: string, jobId: string, options?: PollOptions) => {
      const stall = createStallTracker();
      runJobPoller<AnkiImportJobResponse>(
        taskId,
        {
          intervalMs: 1_500,
          fetchJob: () => api.getAnkiImportJob(jobId),
          stalled: (job) => checkJobStall(stall, "import", job),
          finish: (job) => {
            if (job.status === "ready") {
              stopPolling(taskId);
              updateTask(taskId, {
                status: "ready",
                progress: 100,
                ankiResult: job.result ?? undefined,
                error: null,
              });
              return true;
            }
            if (job.status === "failed") {
              stopPolling(taskId);
              updateTask(taskId, {
                status: "failed",
                error: job.error ?? "Import failed",
              });
              return true;
            }
            return false;
          },
          show: (job) =>
            updateTask(taskId, (task) => ({
              phase: "importing",
              progress:
                55 + Math.round(Math.min(100, Math.max(0, job.progress)) * 0.44),
              // Waiting its turn says nothing about how long the import will take.
              eta: job.status === "pending" ? undefined : nextEta(task, percentEta("importing", job.progress, Date.now())),
            })),
        },
        options,
      );
    },
    [api, runJobPoller, stopPolling, updateTask],
  );

  const handleGenerationJob = useCallback(
    (taskId: string, job: GenerationJob) => {
      if (job.status === "ready") {
        updateTask(taskId, {
          status: "ready",
          phase: "generating",
          progress: 100,
          jobId: job.id,
          error: null,
        });
        return;
      }
      if (job.status === "failed") {
        updateTask(taskId, {
          status: "failed",
          error: job.error ?? "Generation failed",
        });
        return;
      }
      updateTask(taskId, {
        phase: "generating",
        progress: Math.min(99, Math.max(8, job.progress ?? 8)),
        jobId: job.id,
        progressStartedAt: Date.now(),
      });
      startPolling(taskId, job.id);
    },
    [startPolling, updateTask],
  );

  const dismissTask = useCallback(
    (taskId: string) => {
      stopPolling(taskId);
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

  const startGenerationFromText = useCallback(
    (
      projectId: string,
      text: string,
      settings?: Partial<GenerationSettings>,
      meta?: GenerationTaskMeta,
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: "Generating cards",
        phase: "generating",
        status: "running",
        progress: 8,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const result = await api.generateFromText(projectId, text, settings);
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Generation failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const startGenerationFromFile = useCallback(
    (
      projectId: string,
      uri: string,
      filename: string,
      type: "pdf" | "any",
      settings?: Partial<GenerationSettings>,
      fileSize?: number,
      mimeType?: string,
      meta?: GenerationTaskMeta,
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: filename,
        phase: "uploading",
        status: "running",
        progress: 10,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const info =
            fileSize == null ? await LegacyFileSystem.getInfoAsync(uri) : null;
          const size =
            fileSize ??
            (info?.exists && typeof info.size === "number" ? info.size : 0);
          if (size <= 0) throw new Error("Could not read the selected file.");
          const contentType =
            mimeType ??
            (type === "pdf" ? "application/pdf" : "application/octet-stream");
          // Refuse an oversized video before uploading it rather than after.
          if (
            (VIDEO_FILE_RE.test(filename) || contentType.startsWith("video/")) &&
            size > MAX_VIDEO_UPLOAD_BYTES
          ) {
            throw new Error(
              "Videos must be under 25 MB. Trim or compress it, or use a YouTube link.",
            );
          }
          const useResumable = type === "pdf" || size > DIRECT_UPLOAD_MAX_BYTES;

          if (useResumable) {
            const {
              data: { session },
            } = await supabase.auth.getSession();
            if (!active.current || session?.user.id !== userId) {
              throw new Error("Sign in again before uploading this file.");
            }
            const ownerId = session.user.id;
            // The same file sent to this deck again, after an upload that didn't
            // finish, keeps its path so the upload carries on where it stopped.
            const target = await resumableUploadTarget({
              userId: ownerId,
              scope: projectId,
              uri,
              filename,
              size,
              fresh: () => ({
                bucket: SOURCE_FILES_BUCKET,
                storagePath: `${ownerId}/${projectId}/${Date.now()}-${safeStorageName(filename)}`,
              }),
            });
            const storagePath = target.storagePath;
            await resumableUpload({
              userId: userId ?? undefined,
              signal: accountController.current.signal,
              uri,
              size,
              storagePath,
              bucketName: target.bucket,
              resumeKey: target.resumeKey,
              contentType,
              onProgress: (fraction) =>
                updateTask(taskId, {
                  phase: "uploading",
                  progress: 4 + Math.round(fraction * 14),
                }),
            });

            if (type === "pdf") {
              const queued = await api.enqueueStoredPdfSource({
                project_id: projectId,
                storage_path: storagePath,
                filename,
                file_size: size,
                mime_type: contentType,
                generate: true,
                settings,
              });
              updateTask(taskId, {
                extractionJobId: queued.extraction_job.id,
                phase: "extracting",
                progress: 18,
              });
              startExtractionPolling(taskId, queued.extraction_job.id);
              return;
            }

            updateTask(taskId, { progress: 35, phase: "generating" });
            const stored = await api.generateFromStoredFile({
              project_id: projectId,
              storage_path: storagePath,
              filename,
              mime_type: contentType,
              generate: true,
              settings,
            });
            handleGenerationJob(taskId, stored.job);
            return;
          }

          const response = await fetch(uri);
          const blob = await response.blob();
          updateTask(taskId, { progress: 25, phase: "generating" });
          const result = await api.uploadAndGenerateFileSource(
            projectId,
            blob,
            filename,
            settings,
          );
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Upload failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, startExtractionPolling, updateTask],
  );

  const startGenerationFromYoutube = useCallback(
    (
      projectId: string,
      url: string,
      settings?: Partial<GenerationSettings>,
      meta?: GenerationTaskMeta,
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: "YouTube import",
        phase: "uploading",
        status: "running",
        progress: 15,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const result = await api.addYoutubeSource(projectId, url, settings);
          updateTask(taskId, { phase: "generating", progress: 30 });
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error:
              error instanceof Error ? error.message : "YouTube import failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const startGenerationFromWebsite = useCallback(
    (
      projectId: string,
      url: string,
      settings?: Partial<GenerationSettings>,
      meta?: GenerationTaskMeta,
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: "Website import",
        phase: "uploading",
        status: "running",
        progress: 15,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const result = await api.addWebsiteSource(projectId, url, settings);
          updateTask(taskId, { phase: "generating", progress: 30 });
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error:
              error instanceof Error ? error.message : "Website import failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const startGenerationFromTopic = useCallback(
    (
      projectId: string,
      topic: string,
      settings?: Partial<GenerationSettings>,
      meta?: GenerationTaskMeta,
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      topicRuns.current.add(taskId);
      appendTask({
        id: taskId,
        kind: "generation",
        title: `Topic: ${topic}`,
        phase: "generating",
        status: "running",
        progress: 8,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const result = await api.generateFromTopic(
            projectId,
            topic,
            settings,
          );
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error:
              error instanceof Error
                ? error.message
                : "Topic generation failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const startGenerationFromSource = useCallback(
    (
      projectId: string,
      sourceId: string,
      title: string,
      settings?: Partial<GenerationSettings>,
      meta?: GenerationTaskMeta & { chunkIndices?: number[] },
    ) => {
      deckWorkedOn(projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title,
        phase: "generating",
        status: "running",
        progress: 8,
        projectId,
        deckName: meta?.deckName,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const result = await api.startGeneration(sourceId, settings, { chunkIndices: meta?.chunkIndices });
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Generation failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const stopGeneration = useCallback(
    async (taskId: string) => {
      const current = tasksRef.current.find((task) => task.id === taskId);
      const jobId = current?.jobId;
      if (!jobId) return;
      // Stopping the current job also stops the sources still queued after it.
      const result = await api.cancelJob(jobId);
      stopPolling(taskId);
      updateTask(taskId, {
        status: "ready",
        phase: "generating",
        progress: 100,
        cardsAdded:
          result?.card_count != null
            ? (current?.runCardsBefore ?? 0) + result.card_count
            : (current?.cardsAdded ?? 0),
        stopped: true,
        // The sections it had not reached can be written later.
        continueJobId: result?.nothing_left || topicRuns.current.has(taskId) ? undefined : jobId,
        error: null,
      });
    },
    [stopPolling, updateTask],
  );

  const continueGeneration = useCallback(
    (from: ContinueGenerationInput, onNotStarted?: () => void) => {
      const continueJobId = from.continueJobId;
      if (!continueJobId) return null;
      deckWorkedOn(from.projectId);
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "generation",
        title: from.title,
        phase: "generating",
        status: "running",
        progress: 8,
        projectId: from.projectId,
        deckName: from.deckName,
        createdAt: Date.now(),
      });
      // One continuation per run: the offer goes as soon as it is taken.
      updateTask(from.id, { continueJobId: undefined });
      void (async () => {
        try {
          const result = await api.continueGeneration(continueJobId);
          handleGenerationJob(taskId, result.job);
        } catch (error) {
          // 409: the server has nothing left for this run (it was continued
          // elsewhere), unless the run is only still winding down after a stop.
          const refused = error as { status?: number; code?: string | null };
          const gone = refused?.status === 409 && refused?.code !== "RUN_STILL_ENDING";
          // Anything else (the usage limit, no connection) leaves it to try again.
          if (!gone) {
            updateTask(from.id, { continueJobId });
            onNotStarted?.();
          }
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Generation failed",
          });
        }
      })();
      return taskId;
    },
    [appendTask, handleGenerationJob, updateTask],
  );

  const followGenerationRun = useCallback(
    (input: FollowGenerationRunInput) => {
      const existing = tasksRef.current.find(
        (task) => task.kind === "generation" && (task.id === input.taskId || task.jobId === input.jobId),
      );
      if (existing) {
        // Already followed here (this screen opened twice, or a reply replayed): leave it be.
        if (existing.status === "running" && pollTimers.current.has(existing.id)) return existing.id;
        if (existing.status !== "running" && existing.jobId === input.jobId) return existing.id;
      }
      const taskId = existing?.id ?? input.taskId ?? createTaskId();
      const task: BackgroundTask = {
        id: taskId,
        kind: "generation",
        title: input.title ?? existing?.title ?? "Making cards",
        phase: "generating",
        status: "running",
        progress: existing?.progress ?? 8,
        projectId: input.projectId,
        deckName: input.deckName ?? existing?.deckName,
        jobId: input.jobId,
        cardsAdded: input.cardsAdded ?? existing?.cardsAdded,
        runCardsBefore: existing?.runCardsBefore,
        runJobsBefore: existing?.runJobsBefore,
        createdAt: existing?.createdAt ?? Date.now(),
      };
      if (existing) {
        setTasks((prev) => prev.map((row) => (row.id === taskId ? task : row)));
      } else {
        appendTask(task);
      }
      // Restored tasks are picked up by the resume effect; this one is followed now.
      resumedTasksRef.current.add(taskId);
      startPolling(taskId, input.jobId, {
        run: { cardsBefore: task.runCardsBefore ?? 0, jobsBefore: task.runJobsBefore ?? 0 },
      });
      return taskId;
    },
    [appendTask, startPolling],
  );

  const startAnkiExportPolling = useCallback(
    (taskId: string, jobId: string, options?: PollOptions) => {
      const stall = createStallTracker();
      runJobPoller<AnkiExportJobResponse>(
        taskId,
        {
          intervalMs: 1_500,
          fetchJob: () => api.getAnkiExportJob(jobId),
          stalled: (job) => checkJobStall(stall, "export", job),
          finish: async (job) => {
            if (job.status === "failed" || job.status === "expired") {
              stopPolling(taskId);
              updateTask(taskId, { status: "failed", error: job.error ?? "Export failed" });
              return true;
            }
            if (job.status !== "ready") return false;
            stopPolling(taskId);
            // Polling has stopped, so nothing retries a failed download: fail
            // the task (which also ends its Live Activity) instead of leaving
            // it stuck at "Downloading".
            let download: Awaited<ReturnType<typeof api.getAnkiExportDownload>>;
            let result: Awaited<ReturnType<LegacyFileSystem.DownloadResumable["downloadAsync"]>>;
            try {
              download = await api.getAnkiExportDownload(jobId);
              const target = `${LegacyFileSystem.cacheDirectory}${download.filename}`;
              updateTask(taskId, { status: "running", error: null, phase: "downloading", progress: 90, exportSize: download.size ?? undefined });
              const task = LegacyFileSystem.createDownloadResumable(download.url, target, {}, (p) => {
                if (p.totalBytesExpectedToWrite > 0) {
                  updateTask(taskId, {
                    phase: "downloading",
                    progress: 90 + Math.round((p.totalBytesWritten / p.totalBytesExpectedToWrite) * 9),
                  });
                }
              });
              result = await task.downloadAsync();
              if (!result || result.status < 200 || result.status >= 300) {
                throw new Error("Download failed");
              }
            } catch {
              updateTask(taskId, {
                status: "failed",
                error: "Could not download the export. Check your connection and try again.",
              });
              return true;
            }
            updateTask(taskId, {
              status: "ready",
              progress: 100,
              exportLocalUri: result.uri,
              exportFilename: download.filename,
              exportCarriesProgress: Boolean(job.result && (job.result.scheduledExported > 0 || job.result.reviewLogsExported > 0)),
              error: null,
            });
            // The download can outlast the session: no share sheet once this
            // account has signed out.
            if (!active.current) return true;
            try {
              if (await Sharing.isAvailableAsync()) {
                await Sharing.shareAsync(result.uri, {
                  mimeType: "application/octet-stream",
                  dialogTitle: "Export Anki deck",
                });
              }
            } catch {
              // The file is saved; "Export ready" opens the share sheet again.
            }
            return true;
          },
          show: (job) =>
            updateTask(taskId, (task) => ({
              phase: "exporting",
              exportPhase: job.phase ?? undefined,
              progress: Math.max(6, Math.min(89, Math.round((job.progress ?? 0) * 0.85))),
              eta: nextEta(task, percentEta("exporting", job.progress ?? 0, Date.now())),
            })),
        },
        options,
      );
    },
    [api, runJobPoller, stopPolling, updateTask],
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
          const queued = await api.enqueueAnkiExport({
            project_id: projectId,
            job_id: opts?.jobId,
            include_progress: opts?.includeProgress,
          });
          updateTask(taskId, { jobId: queued.jobId, exportFilename: queued.filename, progress: 6, progressStartedAt: Date.now() });
          startAnkiExportPolling(taskId, queued.jobId);
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Export failed",
          });
        }
      })();
      return taskId;
    },
    [api, appendTask, startAnkiExportPolling, updateTask],
  );

  const startAnkiImport = useCallback(
    (
      uri: string,
      filename: string,
      opts?: {
        deckName?: string;
        scheduling?: boolean;
        fileSize?: number;
        mimeType?: string;
      },
    ) => {
      const taskId = createTaskId();
      appendTask({
        id: taskId,
        kind: "anki-import",
        title: filename,
        phase: "importing",
        status: "running",
        progress: 12,
        createdAt: Date.now(),
      });

      void (async () => {
        try {
          const info =
            opts?.fileSize == null ? await LegacyFileSystem.getInfoAsync(uri) : null;
          const size =
            opts?.fileSize ??
            (info?.exists && typeof info.size === "number" ? info.size : 0);
          if (size <= 0)
            throw new Error("Could not read the selected package.");

          if (size > DIRECT_UPLOAD_MAX_BYTES) {
            updateTask(taskId, { phase: "uploading", progress: 6 });
            // The same package sent again after an upload that didn't finish keeps
            // the path it was given, so the upload carries on where it stopped.
            const prepared = await resumableUploadTarget({
              userId: userId ?? "signed-out",
              scope: "anki-import",
              uri,
              filename,
              size,
              fresh: async () => {
                const reserved = await api.prepareAnkiImport(filename);
                return { bucket: reserved.bucket, storagePath: reserved.storagePath };
              },
            });
            await resumableUpload({
              userId: userId ?? undefined,
              signal: accountController.current.signal,
              uri,
              size,
              storagePath: prepared.storagePath,
              bucketName: prepared.bucket,
              resumeKey: prepared.resumeKey,
              contentType: opts?.mimeType ?? "application/octet-stream",
              onProgress: (fraction) =>
                updateTask(taskId, (task) => ({
                  phase: "uploading",
                  progress: Math.min(54, 6 + Math.round(fraction * 48)),
                  // The upload at its own pace, then the server's work on a package this size.
                  eta: nextEta(task, percentEta("uploading", fraction * 100, Date.now(), usualAnkiImportMs(size))),
                })),
            });
            const queued = await api.enqueueAnkiImport({
              storage_path: prepared.storagePath,
              filename,
              file_size: size,
              deck_name: opts?.deckName?.trim() || undefined,
              scheduling: opts?.scheduling !== false,
            });
            updateTask(taskId, {
              jobId: queued.jobId,
              phase: "importing",
              progress: 56,
            });
            startAnkiPolling(taskId, queued.jobId);
            return;
          }

          const response = await fetch(uri);
          const blob = await response.blob();
          updateTask(taskId, { progress: 30 });
          const imported = await api.importAnki(blob, filename, opts);
          updateTask(taskId, {
            status: "ready",
            progress: 100,
            ankiResult: imported,
            error: null,
          });
        } catch (error) {
          updateTask(taskId, {
            status: "failed",
            error: error instanceof Error ? error.message : "Import failed",
          });
        }
      })();

      return taskId;
    },
    [appendTask, startAnkiPolling, updateTask],
  );

  useEffect(() => {
    if (!storageLoadedRef.current) return;
    if (!userId || !active.current) return;
    void AsyncStorage.setItem(storageKey, JSON.stringify(tasks)).catch(
      () => undefined,
    );
  }, [tasks]);

  useEffect(() => {
    void AsyncStorage.getItem(recentRunsKey)
      .then((stored) => {
        if (stored && active.current && userId) {
          // Merge under anything recorded while storage was loading.
          const restored = JSON.parse(stored) as Record<string, RecentGenerationRun>;
          setRecentRuns((prev) => ({ ...restored, ...prev }));
        }
      })
      .catch(() => undefined)
      .finally(() => setRecentRunsLoaded(true));
  }, []);

  useEffect(() => {
    if (!recentRunsLoaded || !userId || !active.current) return;
    void AsyncStorage.setItem(recentRunsKey, JSON.stringify(recentRuns)).catch(
      () => undefined,
    );
  }, [recentRuns, recentRunsLoaded]);

  // Record each finished generation as its deck's latest run. Keyed by task so a
  // run is recorded once, and an older task restored from storage never
  // replaces a newer run.
  useEffect(() => {
    if (!recentRunsLoaded) return;
    const finished = tasks.filter(
      (task) =>
        task.kind === "generation" &&
        task.status === "ready" &&
        task.projectId &&
        task.jobId,
    );
    if (finished.length === 0) return;
    setRecentRuns((prev) => {
      let next = prev;
      for (const task of finished) {
        const projectId = task.projectId!;
        const existing = next[projectId];
        if (existing?.taskId === task.id) continue;
        if (existing && existing.finishedAt > task.createdAt) continue;
        next = {
          ...next,
          [projectId]: {
            taskId: task.id,
            jobId: task.jobId!,
            cardsAdded: task.cardsAdded ?? 0,
            sourceLabel: generationSourceLabel(task),
            finishedAt: Date.now(),
            badgesSeen: false,
            noticeDismissed: false,
          },
        };
      }
      return next;
    });
  }, [tasks, recentRunsLoaded]);

  // The server job behind a task, if it has one: whether it is still worth waiting
  // for, and how to poll it.
  const jobForTask = useCallback(
    (task: BackgroundTask) => {
      // A generation's own job comes first: once it has one, the reading before it is over.
      if (task.kind === "generation" && task.jobId) {
        const jobId = task.jobId;
        return {
          alive: async () => (await api.getJob(jobId)).status !== "failed",
          poll: (options?: PollOptions) =>
            startPolling(task.id, jobId, {
              ...options,
              run: { cardsBefore: task.runCardsBefore ?? 0, jobsBefore: task.runJobsBefore ?? 0 },
            }),
        };
      }
      if (task.extractionJobId) {
        const jobId = task.extractionJobId;
        return {
          alive: async () => {
            const job = await api.getSourceExtractionJob(jobId);
            if (job.status === "failed") return false;
            return job.status !== "ready" || refusedGenerationMessage(job) == null;
          },
          poll: (options?: PollOptions) =>
            startExtractionPolling(task.id, jobId, options),
        };
      }
      if (task.kind === "anki-import" && task.jobId) {
        const jobId = task.jobId;
        return {
          alive: async () => (await api.getAnkiImportJob(jobId)).status !== "failed",
          poll: (options?: PollOptions) => startAnkiPolling(task.id, jobId, options),
        };
      }
      if (task.kind === "anki-export" && task.jobId) {
        const jobId = task.jobId;
        return {
          alive: async () => {
            const { status } = await api.getAnkiExportJob(jobId);
            return status !== "failed" && status !== "expired";
          },
          poll: (options?: PollOptions) =>
            startAnkiExportPolling(task.id, jobId, options),
        };
      }
      return null;
    },
    [
      api,
      startAnkiExportPolling,
      startAnkiPolling,
      startExtractionPolling,
      startPolling,
    ],
  );

  const recheckTask = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((item) => item.id === taskId);
      if (!task || task.status !== "failed") return false;
      const job = jobForTask(task);
      if (!job) return false;
      try {
        if (!(await job.alive())) return false;
      } catch (error) {
        // No answer either way. A job that was open when the phone stopped waiting
        // is taken to be open still; anything else is free to be sent again.
        if (!task.serverJobOpen || isJobGone(error)) return false;
      }
      if (!active.current) return false;
      updateTask(taskId, {
        status: "running",
        error: null,
        serverJobOpen: undefined,
      });
      job.poll();
      return true;
    },
    [jobForTask, updateTask],
  );

  useEffect(() => {
    for (const task of tasks) {
      if (
        !restoredTaskIdsRef.current.has(task.id) ||
        resumedTasksRef.current.has(task.id)
      ) {
        continue;
      }
      // A task the phone stopped waiting on is still looked at now and then, for a day.
      const watching =
        task.status === "failed" &&
        task.serverJobOpen === true &&
        Date.now() - task.createdAt < OPEN_JOB_MAX_AGE_MS;
      if (task.status !== "running" && !watching) continue;
      resumedTasksRef.current.add(task.id);
      const job = jobForTask(task);
      if (job) {
        job.poll({ gaveUp: watching });
      } else if (!watching) {
        updateTask(task.id, {
          status: "failed",
          error: interruptedTaskMessage(task),
        });
      }
    }
  }, [jobForTask, tasks, updateTask]);

  useEffect(() => {
    active.current = true;
    accountController.current = new AbortController();
    return () => {
      active.current = false;
      accountController.current.abort();
      pollTimers.current.forEach((timer) => clearInterval(timer));
      pollTimers.current.clear();
    };
  }, []);

  const value = useMemo(
    () => ({
      tasks,
      activeCount: tasks.filter((task) => task.status === "running").length,
      dismissTask,
      recheckTask,
      getTaskForProject,
      recentRuns,
      markRunSeen,
      dismissRunNotice,
      startGenerationFromText,
      startGenerationFromFile,
      startGenerationFromYoutube,
      startGenerationFromWebsite,
      startGenerationFromTopic,
      startGenerationFromSource,
      stopGeneration,
      continueGeneration,
      followGenerationRun,
      startAnkiImport,
      startAnkiExport,
    }),
    [
      tasks,
      dismissTask,
      recheckTask,
      getTaskForProject,
      recentRuns,
      markRunSeen,
      dismissRunNotice,
      startGenerationFromText,
      startGenerationFromFile,
      startGenerationFromYoutube,
      startGenerationFromWebsite,
      startGenerationFromTopic,
      startGenerationFromSource,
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

export function taskPhaseLabel(task: BackgroundTask) {
  if (task.status === "ready") {
    if (task.kind === "anki-import") return "Import complete";
    if (task.kind === "anki-export") return ankiExportReadyLabel(task.exportCarriesProgress === true);
    const count = task.cardsAdded ?? 0;
    return count > 0
      ? `${count} card${count === 1 ? "" : "s"} added`
      : "Cards added";
  }
  if (task.status === "failed") {
    return task.error ?? "Failed";
  }
  if (task.phase === "downloading") return "Downloading export…";
  if (task.phase === "exporting") {
    if (task.exportPhase === "media") return "Packaging images…";
    if (task.exportPhase === "packaging") return "Packaging deck…";
    if (task.exportPhase === "uploading") return "Finishing export…";
    return "Preparing export…";
  }
  if (task.phase === "uploading") return "Uploading…";
  if (task.phase === "importing") return "Importing…";
  if (task.phase === "extracting") return "Extracting content…";
  if (task.phase === "chunking") return "Preparing source…";
  return "Generating cards…";
}

/** Where a generation run's cards came from, e.g. "notes.pdf" or "a YouTube video". */
export function generationSourceLabel(task: BackgroundTask): string {
  if (task.title === "Generating cards") return "pasted text";
  if (task.title === "YouTube import") return "a YouTube video";
  if (task.title === "Website import") return "a website";
  if (task.title.startsWith("Topic: ")) return `“${task.title.slice(7)}”`;
  return task.title;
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
