"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  estimateTaskEtaMs,
  formatTaskEta,
  taskPhaseLabel,
  useBackgroundTasks,
  type BackgroundTask,
} from "@/lib/background-tasks/context";
import { isAiCreditsExhaustedMessage } from "@/lib/credits/exhausted-message";
import { useUsageLimitCopy } from "@/lib/credits/use-usage-limit";
import { useSettings } from "@/components/settings/settings-context";
import { useAutoDismiss } from "@/lib/use-auto-dismiss";
import { useSidebarRecentsVisible } from "@/lib/sidebar-recents-visibility";

function pickBannerTask(tasks: BackgroundTask[]) {
  const running = tasks.filter((task) => task.status === "running");
  if (running.length > 0) return running[0];
  const finished = tasks.filter((task) => task.status === "ready" || task.status === "failed");
  return finished[0] ?? null;
}

function taskHref(task: BackgroundTask) {
  if ((task.kind === "generation" || task.kind === "source") && task.projectId) {
    return `/create?deck=${task.projectId}`;
  }
  if (task.kind === "anki-import") {
    return "/create/import";
  }
  return null;
}

function isCreateWork(task: BackgroundTask) {
  return task.kind === "generation" || task.kind === "source";
}

export function BackgroundTasksBanner() {
  const { tasks, dismissTask, inlineProjectId } = useBackgroundTasks();
  const { openSettings } = useSettings();
  const usageLimit = useUsageLimitCopy();
  const recentsVisible = useSidebarRecentsVisible();
  // The Create page reports its open deck's progress in the conversation, and
  // an open sidebar shows every deck's generation on its Recents row.
  const shownElsewhere = useCallback(
    (candidate: BackgroundTask) =>
      isCreateWork(candidate) &&
      (recentsVisible || Boolean(inlineProjectId && candidate.projectId === inlineProjectId)),
    [inlineProjectId, recentsVisible],
  );

  // Cards that finished while one of those was open have been announced. The
  // notice must not turn up later, when a study session folds the sidebar away.
  const runningIds = useRef(new Set<string>());
  const [toAnnounce, setToAnnounce] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const finishedHere: string[] = [];
    for (const candidate of tasks) {
      if (candidate.status === "running") runningIds.current.add(candidate.id);
      else if (runningIds.current.delete(candidate.id) && !shownElsewhere(candidate)) finishedHere.push(candidate.id);
    }
    if (finishedHere.length) setToAnnounce((prev) => new Set([...prev, ...finishedHere]));
  }, [shownElsewhere, tasks]);

  const shown = tasks.filter(
    (candidate) =>
      !shownElsewhere(candidate) &&
      (!isCreateWork(candidate) || candidate.status !== "ready" || toAnnounce.has(candidate.id)),
  );
  const task = pickBannerTask(shown);
  const activeCount = shown.filter((candidate) => candidate.status === "running").length;
  const [, setNowTick] = useState(0);

  // Refresh ETA every second while a task is running.
  useEffect(() => {
    if (!task || task.status !== "running") return;
    const id = setInterval(() => setNowTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [task?.id, task?.status]);

  const href = useMemo(() => (task ? taskHref(task) : null), [task]);
  const etaMs = task ? estimateTaskEtaMs(task) : null;
  const progressPct = task ? Math.min(100, Math.max(task.progress, 0)) : 0;

  // Successes fade on their own; failures stay until the user dismisses them,
  // otherwise a missed 6-second toast makes an upload look like it vanished.
  // A finished export that carries progress stays up: it says how to keep
  // that progress when importing into Anki.
  useAutoDismiss(
    () => {
      if (task) dismissTask(task.id);
    },
    Boolean(task && task.status === "ready" && !(task.kind === "anki-export" && task.exportCarriesProgress)),
    task?.id,
  );

  if (!task) return null;

  const running = task.status === "running";
  const phase = taskPhaseLabel(task);

  return (
    <div className="dh-task-host" role="status" aria-live="polite">
      <div className="dh-task">
        {running ? (
          <span className="dh-spinner dh-task__spinner" aria-hidden />
        ) : (
          <i
            className={`dh-task__icon ${
              task.status === "ready"
                ? "ri-checkbox-circle-fill"
                : "ri-error-warning-fill dh-task__icon--failed"
            }`}
            aria-hidden
          />
        )}

        <span className="dh-task__copy">
          {running ? (
            <span className="dh-task__line" title={`${task.title} · ${phase}`}>
              {task.title} · {phase}
            </span>
          ) : (
            <>
              <span className="dh-task__line">{task.title}</span>
              <span className="dh-task__detail" title={phase}>
                {phase}
              </span>
            </>
          )}
        </span>

        {activeCount > 1 ? <span className="dh-pill">{activeCount} running</span> : null}
        {running && etaMs != null ? <span className="dh-task__eta">{formatTaskEta(etaMs)}</span> : null}

        {task.status === "failed" && isAiCreditsExhaustedMessage(task.error) ? (
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => openSettings("billing")}>
            {usageLimit.actionLabel}
          </button>
        ) : task.kind === "anki-export" && task.status === "ready" && task.exportDownloadUrl ? (
          <a href={task.exportDownloadUrl} download={task.exportFilename} className="btn btn-ghost btn-sm">
            Download
          </a>
        ) : href ? (
          <Link href={href} className="btn btn-ghost btn-sm">
            Open
          </Link>
        ) : null}

        {!running ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => dismissTask(task.id)}
            aria-label="Dismiss"
          >
            <i className="ri-close-line" aria-hidden />
          </button>
        ) : null}

        {running ? (
          <span
            className="dh-task__track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(progressPct)}
            aria-label="Generation progress"
          >
            <span className="dh-task__fill" style={{ width: `${Math.max(progressPct, 4)}%` }} />
          </span>
        ) : null}
      </div>
    </div>
  );
}
