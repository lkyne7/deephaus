import { posthog } from "@/lib/posthog";
import { ankiExportReadyLabel, startSerialPolling } from "@deephaus/shared";
import type { AnkiImportResponse } from "@deephaus/api-client";
import * as Sharing from "expo-sharing";
import * as Linking from "expo-linking";
import type { GenerationJob, GenerationSettings } from "@deephaus/shared";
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
import { markPowerSyncServerWrite } from "@/lib/powersync";
import { useAuth } from "@/lib/auth-context";
import { API_BASE_URL } from "@/lib/config";
import { supabase } from "@/lib/config";
import {
  useTaskLiveActivities,
  type TaskLiveActivityState,
} from "@/lib/live-activities/use-task-live-activities";
import { resumableUpload, safeStorageName } from "@/lib/resumable-upload";
import { checkJobStall, createStallTracker } from "@/lib/background-job-stall";

const DIRECT_UPLOAD_MAX_BYTES = 4 * 1024 * 1024;
/** Videos are transcribed in one request that takes at most 25 MB (see the web's lib/video/limits.ts). */
const MAX_VIDEO_UPLOAD_BYTES = 25 * 1024 * 1024;
const VIDEO_FILE_RE = /\.(mp4|webm|mov|m4v|mpeg|mpg|mkv)$/i;
const SOURCE_FILES_BUCKET = "pdfs";
const TASKS_STORAGE_KEY = "@deephaus/background-tasks";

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
  createdAt: number;
  progressStartedAt?: number;
};

export type GenerationTaskMeta = { deckName?: string };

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
    (taskId: string, patch: Partial<BackgroundTask>) => {
      if (patch.status === "failed") posthog.capture("background_job_failed");
      if (!active.current) return;
      setTasks((prev) =>
        prev.map((task) => (task.id === taskId ? { ...task, ...patch } : task)),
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

  const startPolling = useCallback(
    (taskId: string, jobId: string) => {
      if (!active.current) return;
      stopPolling(taskId);
      const startedAt = Date.now();
      let consecutiveFailures = 0;
      const tick = async () => {
        try {
          if (Date.now() - startedAt > 30 * 60_000) {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error:
                "Generation timed out. Refresh the deck to check for completed cards.",
            });
            return;
          }
          const job = (await api.getJob(jobId)) as GenerationJob & {
            card_count?: number;
          };
          consecutiveFailures = 0;
          if (job.status === "ready") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "ready",
              phase: "generating",
              progress: 100,
              jobId: job.id,
              cardsAdded: job.card_count ?? 0,
              error: null,
            });
            return;
          }
          if (job.status === "failed") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: job.error ?? "Generation failed",
            });
            return;
          }
          const progress = Math.min(99, Math.max(0, job.progress ?? 0));
          const phase: BackgroundTaskPhase =
            job.status === "extracting" || job.status === "uploaded"
              ? "extracting"
              : job.status === "chunking"
                ? "chunking"
                : "generating";
          setTasks((prev) =>
            prev.map((task) => {
              if (task.id !== taskId) return task;
              return {
                ...task,
                phase,
                progress,
                jobId: job.id,
                progressStartedAt:
                  task.progressStartedAt ??
                  (progress >= 10 ? Date.now() : undefined),
              };
            }),
          );
        } catch {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 8) {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error:
                "Lost contact with the generation job. Check your connection and try again.",
            });
          }
        }
      };
      const interval = startSerialPolling(tick, 1000);
      pollTimers.current.set(taskId, interval);
    },
    [stopPolling, updateTask],
  );

  const startExtractionPolling = useCallback(
    (taskId: string, extractionJobId: string) => {
      if (!active.current) return;
      stopPolling(taskId);
      let consecutiveFailures = 0;
      const tick = async () => {
        try {
          const job = await api.getSourceExtractionJob(extractionJobId);
          consecutiveFailures = 0;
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
              });
              startPolling(taskId, job.generation_job_id);
            } else {
              updateTask(taskId, {
                status: "ready",
                phase: "extracting",
                progress: 100,
              });
            }
            return;
          }
          updateTask(taskId, {
            phase: "extracting",
            progress:
              18 + Math.round(Math.min(100, Math.max(0, job.progress)) * 0.27),
          });
        } catch {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 8) {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error:
                "Lost contact with PDF extraction. Check your connection and try again.",
            });
          }
        }
      };
      const interval = startSerialPolling(tick, 1_000);
      pollTimers.current.set(taskId, interval);
    },
    [startPolling, stopPolling, updateTask],
  );

  const startAnkiPolling = useCallback(
    (taskId: string, jobId: string) => {
      if (!active.current) return;
      stopPolling(taskId);
      let consecutiveFailures = 0;
      const stall = createStallTracker();
      const tick = async () => {
        try {
          const job = await api.getAnkiImportJob(jobId);
          consecutiveFailures = 0;
          const stalled =
            job.status === "pending" || job.status === "processing"
              ? checkJobStall(stall, "import", job)
              : null;
          if (stalled) {
            stopPolling(taskId);
            updateTask(taskId, { status: "failed", error: stalled });
            return;
          }
          if (job.status === "ready") {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "ready",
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
          updateTask(taskId, {
            phase: "importing",
            progress:
              55 + Math.round(Math.min(100, Math.max(0, job.progress)) * 0.44),
          });
        } catch {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 8) {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error:
                "Lost contact with the import job. Check your connection and try again.",
            });
          }
        }
      };
      const interval = startSerialPolling(tick, 1_500);
      pollTimers.current.set(taskId, interval);
    },
    [stopPolling, updateTask],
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
            const storagePath = `${session.user.id}/${projectId}/${Date.now()}-${safeStorageName(filename)}`;
            await resumableUpload({
              userId: userId ?? undefined,
              signal: accountController.current.signal,
              uri,
              size,
              storagePath,
              bucketName: SOURCE_FILES_BUCKET,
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
      const taskId = createTaskId();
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

  const startAnkiExportPolling = useCallback(
    (taskId: string, jobId: string) => {
      stopPolling(taskId);
      let consecutiveFailures = 0;
      const stall = createStallTracker();
      const tick = async () => {
        try {
          const job = await api.getAnkiExportJob(jobId);
          consecutiveFailures = 0;
          const stalled =
            job.status === "pending" || job.status === "processing"
              ? checkJobStall(stall, "export", job)
              : null;
          if (stalled) {
            stopPolling(taskId);
            updateTask(taskId, { status: "failed", error: stalled });
            return;
          }
          if (job.status === "ready") {
            stopPolling(taskId);
            // Polling has stopped, so nothing retries a failed download: fail
            // the task (which also ends its Live Activity) instead of leaving
            // it stuck at "Downloading".
            let download: Awaited<ReturnType<typeof api.getAnkiExportDownload>>;
            let result: Awaited<ReturnType<LegacyFileSystem.DownloadResumable["downloadAsync"]>>;
            try {
              download = await api.getAnkiExportDownload(jobId);
              const target = `${LegacyFileSystem.cacheDirectory}${download.filename}`;
              updateTask(taskId, { phase: "downloading", progress: 90, exportSize: download.size ?? undefined });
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
              return;
            }
            updateTask(taskId, {
              status: "ready",
              progress: 100,
              exportLocalUri: result.uri,
              exportFilename: download.filename,
              exportCarriesProgress: Boolean(job.result && (job.result.scheduledExported > 0 || job.result.reviewLogsExported > 0)),
              error: null,
            });
            if (await Sharing.isAvailableAsync()) {
              await Sharing.shareAsync(result.uri, {
                mimeType: "application/octet-stream",
                dialogTitle: "Export Anki deck",
              });
            }
            return;
          }
          if (job.status === "failed" || job.status === "expired") {
            stopPolling(taskId);
            updateTask(taskId, { status: "failed", error: job.error ?? "Export failed" });
            return;
          }
          updateTask(taskId, {
            phase: "exporting",
            exportPhase: job.phase ?? undefined,
            progress: Math.max(6, Math.min(89, Math.round((job.progress ?? 0) * 0.85))),
          });
        } catch (error) {
          consecutiveFailures += 1;
          if (consecutiveFailures >= 8) {
            stopPolling(taskId);
            updateTask(taskId, {
              status: "failed",
              error: error instanceof Error && /Download failed/.test(error.message)
                ? "Could not download the export. Check your connection and try again."
                : "Lost contact with the export job. Check your connection and try again.",
            });
          }
        }
      };
      const interval = startSerialPolling(tick, 1_500);
      pollTimers.current.set(taskId, interval);
    },
    [api, stopPolling, updateTask],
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
            const prepared = await api.prepareAnkiImport(filename);
            await resumableUpload({
              userId: userId ?? undefined,
              signal: accountController.current.signal,
              uri,
              size,
              storagePath: prepared.storagePath,
              bucketName: prepared.bucket,
              contentType: opts?.mimeType ?? "application/octet-stream",
              onProgress: (fraction) =>
                updateTask(taskId, {
                  phase: "uploading",
                  progress: Math.min(54, 6 + Math.round(fraction * 48)),
                }),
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

  useEffect(() => {
    for (const task of tasks) {
      if (
        !restoredTaskIdsRef.current.has(task.id) ||
        task.status !== "running" ||
        resumedTasksRef.current.has(task.id)
      ) {
        continue;
      }
      resumedTasksRef.current.add(task.id);
      if (task.extractionJobId) {
        startExtractionPolling(task.id, task.extractionJobId);
      } else if (task.kind === "anki-import" && task.jobId) {
        startAnkiPolling(task.id, task.jobId);
      } else if (task.kind === "anki-export" && task.jobId) {
        startAnkiExportPolling(task.id, task.jobId);
      } else if (task.kind === "generation" && task.jobId) {
        startPolling(task.id, task.jobId);
      } else {
        updateTask(task.id, {
          status: "failed",
          error: interruptedTaskMessage(task),
        });
      }
    }
  }, [
    startAnkiPolling,
    startAnkiExportPolling,
    startExtractionPolling,
    startPolling,
    tasks,
    updateTask,
  ]);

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
      getTaskForProject,
      recentRuns,
      markRunSeen,
      dismissRunNotice,
      startGenerationFromText,
      startGenerationFromFile,
      startGenerationFromYoutube,
      startGenerationFromWebsite,
      startGenerationFromTopic,
      startAnkiImport,
      startAnkiExport,
    }),
    [
      tasks,
      dismissTask,
      getTaskForProject,
      recentRuns,
      markRunSeen,
      dismissRunNotice,
      startGenerationFromText,
      startGenerationFromFile,
      startGenerationFromYoutube,
      startGenerationFromWebsite,
      startGenerationFromTopic,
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

export function estimateTaskEtaMs(task: BackgroundTask): number | null {
  if (task.status !== "running") return null;
  const progress = Math.min(Math.max(task.progress, 0), 99.5);
  if (progress < 12) return null;
  const started = task.progressStartedAt ?? task.createdAt;
  const elapsed = Date.now() - started;
  if (elapsed < 2500) return null;
  const remaining = (elapsed * (100 - progress)) / progress;
  return Math.min(Math.max(remaining, 1000), 30 * 60 * 1000);
}

export function formatTaskEta(ms: number): string {
  const sec = Math.max(1, Math.ceil(ms / 1000));
  if (sec < 60) return `~${sec}s left`;
  const min = Math.ceil(sec / 60);
  return min === 1 ? "~1 min left" : `~${min} min left`;
}
