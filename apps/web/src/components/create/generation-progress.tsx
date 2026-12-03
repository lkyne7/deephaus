"use client";

import { AnimatePresence, m, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import {
  estimateTaskEtaMs,
  formatTaskEta,
  taskPhaseLabel,
  type BackgroundTask,
} from "@/lib/background-tasks/context";
import { motionTokens, motionTransition } from "@/lib/motion";

/** "42s", "1m 05s": how long the run has been going, like Claude's timers. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}m ${String(sec).padStart(2, "0")}s`;
}

/** What the run is doing, in words: reading, then writing once cards arrive. */
export function generationPhaseText(task: BackgroundTask): string {
  if (task.kind === "generation" && task.phase === "generating") {
    return (task.cardsAdded ?? 0) > 0 ? "Writing cards" : "Planning cards";
  }
  return taskPhaseLabel(task).replace(/…$/, "");
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

/**
 * A running generation in the Create conversation, after Claude's research and
 * artifact cards: a shuffling deck mark, the phase in shimmering text, a quiet
 * timer, a thin bar, and the newest cards fading in as they are saved.
 */
export function GenerationProgress({
  task,
  title,
  previews = [],
  onStop,
}: {
  task: BackgroundTask;
  /** What it is generating from, e.g. the source or topic. */
  title: string;
  /** Fronts of the newest cards this run saved, newest first. */
  previews?: string[];
  onStop?: () => void;
}) {
  const reducedMotion = useReducedMotion() ?? false;
  const now = useNow(true);
  const started = task.createdAt;
  const eta = estimateTaskEtaMs(task);
  const progress = Math.min(100, Math.max(0, task.progress));
  const count = task.cardsAdded ?? 0;
  const indeterminate = progress <= 0;
  const fade = motionTransition(motionTokens.duration.base, motionTokens.ease, reducedMotion);
  const [stopping, setStopping] = useState(false);

  return (
    <div className="dhc-gen" role="status" aria-live="polite" aria-label={`${generationPhaseText(task)}: ${title}`}>
      <div className="dhc-gen__head">
        <span className="dhc-gen__mark" aria-hidden>
          <span />
          <span />
          <span />
        </span>
        <div className="dhc-gen__titles">
          <span className="dhc-gen__phase dh-shimmer-text">{generationPhaseText(task)}</span>
          <span className="dhc-gen__sub" title={title}>
            {title}
          </span>
        </div>
        <span className="dhc-gen__time">{formatElapsed(now - started)}</span>
      </div>

      <div
        className={`dhc-gen__bar${indeterminate ? " is-indeterminate" : ""}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={indeterminate ? undefined : Math.round(progress)}
        aria-label="Generation progress"
      >
        <span style={indeterminate ? undefined : { width: `${Math.max(3, progress)}%` }} />
      </div>

      <div className="dhc-gen__foot">
        <span className="dhc-gen__stats">
          {count > 0 ? (
            <>
              <m.span
                key={count}
                className="dhc-gen__count"
                initial={reducedMotion ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={fade}
              >
                {count}
              </m.span>{" "}
              {count === 1 ? "card" : "cards"} so far
            </>
          ) : task.kind === "generation" ? (
            "New cards show up here as they're written"
          ) : null}
          {eta != null ? <span className="dhc-gen__eta"> · {formatTaskEta(eta)}</span> : null}
        </span>
        {onStop ? (
          <button
            type="button"
            className="dhc-gen__stop"
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              onStop();
            }}
          >
            <i className="ri-stop-fill" aria-hidden />
            {stopping ? "Stopping…" : "Stop"}
          </button>
        ) : null}
      </div>

      {previews.length > 0 ? (
        <ul className="dhc-gen__cards" aria-label="Newest cards">
          <AnimatePresence initial={false}>
            {previews.slice(0, 3).map((text) => (
              <m.li
                key={text}
                layout={!reducedMotion}
                initial={reducedMotion ? false : { opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={fade}
              >
                <i className="ri-sparkling-2-line" aria-hidden />
                <span>{text}</span>
              </m.li>
            ))}
          </AnimatePresence>
        </ul>
      ) : null}
    </div>
  );
}
