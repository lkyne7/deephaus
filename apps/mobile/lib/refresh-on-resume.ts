/**
 * Decides when a screen reloads for reasons other than the user arriving on
 * it: the app came back to the foreground, the study day rolled over, or new
 * data synced in. Kept apart from React so the rules can be tested.
 */

/** Wait this long after new data syncs in, so a burst of changes is one reload. */
export const SYNC_RELOAD_DELAY_MS = 4_000;
/** Least time between reloads caused by sync, however often data arrives. */
export const SYNC_RELOAD_GAP_MS = 15_000;

export type ResumeRefresher = {
  /** Reload at once: the app came to the foreground or the study day changed. */
  now: () => void;
  /** Reload soon: new data synced in. Many calls make one reload. */
  soon: () => void;
  dispose: () => void;
};

export function createResumeRefresher(options: {
  load: () => unknown;
  /** Only the screen on show reloads; the others reload when they are next shown. */
  isFocused: () => boolean;
  now?: () => number;
  delayMs?: number;
  gapMs?: number;
}): ResumeRefresher {
  const clock = options.now ?? Date.now;
  const delayMs = options.delayMs ?? SYNC_RELOAD_DELAY_MS;
  const gapMs = options.gapMs ?? SYNC_RELOAD_GAP_MS;
  let running = false;
  // Something changed while a load was running, so its result may be stale.
  let again = false;
  let finishedAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  async function run() {
    if (disposed || !options.isFocused()) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      await options.load();
    } catch {
      // The screen's own loader reports failures; a missed refresh is not one.
    } finally {
      running = false;
      finishedAt = clock();
      if (again) {
        again = false;
        soon();
      }
    }
  }

  function soon() {
    // One reload is already on its way; it will pick this change up too. A
    // screen not on show reloads when it is next shown, so it sets no timer.
    if (disposed || timer || !options.isFocused()) return;
    const wait = Math.max(delayMs, finishedAt + gapMs - clock());
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, wait);
  }

  return {
    now: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      void run();
    },
    soon,
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
