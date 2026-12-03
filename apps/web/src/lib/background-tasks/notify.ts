import { USAGE_LIMIT_REACHED_TEXT } from "@deephaus/shared";
import type { BackgroundTask, BackgroundTaskStatus } from "@/lib/background-tasks/context";
import { shortTaskError } from "@/lib/background-tasks/task-error";
import { isAiCreditsExhaustedMessage } from "@/lib/credits/exhausted-message";

/**
 * Browser notifications for background work that finishes while the tab is
 * out of sight. Nothing here asks for permission on its own: the running
 * generation card offers "Notify me when it's done", and only a person who
 * said yes there is ever notified.
 */

/** An add-source task this slow has likely been left to run in the background. */
export const SLOW_SOURCE_TASK_MS = 20_000;
/** Longest error quoted in a notification body. */
const MAX_ERROR_CHARS = 120;

export type TaskNotification = {
  title: string;
  body: string;
  /** The task id: a repeat for the same task replaces the first. */
  tag: string;
  /** Where a click should land, when the task belongs to a deck. */
  url: string | null;
};

export type NotifyEnvironment = {
  /** `document.hidden`: the tab is in the background or the window is minimised. */
  hidden: boolean;
  /** `Notification.permission`, or null where the browser has no Notification API. */
  permission: string | null;
  now: number;
};

/**
 * Decide whether a task's change of status deserves a notification, and what
 * it says. Only a generation, or an add-source task that ran for more than 20
 * seconds, going from running to ready or failed, in a hidden tab, for a
 * person who has allowed notifications.
 */
export function taskFinishNotification(
  previousStatus: BackgroundTaskStatus,
  task: BackgroundTask,
  env: NotifyEnvironment,
): TaskNotification | null {
  if (previousStatus !== "running") return null;
  if (task.status !== "ready" && task.status !== "failed") return null;
  if (!env.hidden || env.permission !== "granted") return null;
  if (task.kind === "source") {
    if (env.now - task.createdAt <= SLOW_SOURCE_TASK_MS) return null;
  } else if (task.kind !== "generation") {
    return null;
  }

  let body: string;
  if (task.status === "failed") {
    body = isAiCreditsExhaustedMessage(task.error)
      ? USAGE_LIMIT_REACHED_TEXT
      : `Couldn't finish: ${shortTaskError(task.error?.trim() || "Something went wrong", MAX_ERROR_CHARS)}`;
  } else if (task.kind === "source") {
    body = "Source added";
  } else {
    const count = task.cardsAdded ?? 0;
    body = count > 0 ? `${count} card${count === 1 ? "" : "s"} ready` : "Cards ready";
  }

  return {
    title: task.deckName?.trim() || task.title.trim() || "Dekki",
    body,
    tag: task.id,
    url: task.projectId ? `/create?deck=${encodeURIComponent(task.projectId)}` : null,
  };
}

/** `Notification.permission`, or null on the server and in browsers without the API. */
export function notificationPermission(): NotificationPermission | null {
  try {
    if (typeof window === "undefined" || typeof Notification === "undefined") return null;
    return Notification.permission;
  } catch {
    return null;
  }
}

/** Ask the browser for permission. Resolves with the answer, or null where it can't be asked. */
export async function requestNotificationPermission(): Promise<NotificationPermission | null> {
  if (notificationPermission() === null) return null;
  try {
    return await new Promise<NotificationPermission>((resolve) => {
      // Older Safari takes a callback and returns nothing; everything else returns a promise.
      const asked = Notification.requestPermission(resolve) as Promise<NotificationPermission> | undefined;
      asked?.then(resolve, () => resolve(Notification.permission));
    });
  } catch {
    return notificationPermission();
  }
}

type Navigate = (url: string) => void;
let navigate: Navigate | null = null;

/**
 * Let a notification click move within the app without a page load, which
 * would drop any other work still running in this tab. Set by the app shell;
 * without it a click falls back to a normal navigation.
 */
export function setTaskNotificationNavigator(next: Navigate | null): void {
  navigate = next;
}

function openFromNotification(url: string | null) {
  try {
    window.focus();
    if (!url) return;
    const here = `${window.location.pathname}${window.location.search}`;
    if (here === url) return;
    if (navigate) navigate(url);
    else window.location.assign(url);
  } catch {
    // A click that can't navigate still brought the window forward.
  }
}

/** Show a notification. Safe to call anywhere: it does nothing where it can't work, and never throws. */
export function showTaskNotification(notification: TaskNotification): void {
  if (notificationPermission() !== "granted") return;
  const options = { body: notification.body, tag: notification.tag, icon: "/icon-192.png" };
  try {
    const shown = new Notification(notification.title, options);
    shown.onclick = () => {
      shown.close();
      openFromNotification(notification.url);
    };
  } catch {
    // Chrome on Android and installed iOS apps only show notifications through
    // the service worker, whose click handler opens `data.path`.
    try {
      const path = notification.url ?? `${window.location.pathname}${window.location.search}`;
      void navigator.serviceWorker?.ready
        .then((registration) =>
          registration.showNotification(notification.title, { ...options, data: { id: null, path } }),
        )
        .catch(() => undefined);
    } catch {
      // No way to notify in this browser.
    }
  }
}

/** Notify about a task whose status just changed, if that is called for. Never throws. */
export function notifyTaskFinished(previousStatus: BackgroundTaskStatus, task: BackgroundTask): void {
  try {
    if (typeof document === "undefined") return;
    const notification = taskFinishNotification(previousStatus, task, {
      hidden: document.hidden,
      permission: notificationPermission(),
      now: Date.now(),
    });
    if (notification) showTaskNotification(notification);
  } catch {
    // A notification is a courtesy; it must never break the task list.
  }
}
