"use client";

import { useEffect, useRef, useState } from "react";
import { useInView, useReducedMotion } from "motion/react";
import "./memory-curve.css";

/**
 * What spaced repetition does, drawn: how much you remember of something over
 * a month or so. Left alone it fades away; reviewed just before it fades, it
 * comes back to full each time and fades more slowly after every review.
 *
 * An illustration, not data: memory fades along exp(-days / stability), and
 * each review here multiplies the stability. The review days match the
 * intervals the landing page shows elsewhere.
 *
 * The time axis is a square root, so the first days, where most of the
 * forgetting happens, get room. Lines are SVG; dots and labels are HTML laid
 * over it by percentage, so they keep their size at any width.
 */

const HORIZON = 40;
const REVIEWS = [1, 3, 7, 16, 35];
/** How slowly the memory fades after learning, then after each review, in days. */
const STABILITY = [1.5, 4, 10, 25, 60, 150];
const TICKS = ["Today", "Day 1", "Day 3", "Day 7", "Day 16", "Day 35"];

/** Across, 0 to 1. */
const across = (day: number) => Math.sqrt(day / HORIZON);
/** Down from the top, 0 to 1, for how much is remembered. */
const down = (remembered: number) => 1 - remembered;
const point = (day: number, remembered: number) =>
  `${(across(day) * 1000).toFixed(1)} ${(down(remembered) * 1000).toFixed(1)}`;

/** Points spaced evenly along the drawn axis, so the curves stay smooth where it is stretched. */
function days(from: number, to: number, count = 36) {
  const a = across(from);
  const b = across(to);
  return Array.from({ length: count + 1 }, (_, i) => {
    const u = a + ((b - a) * i) / count;
    return u * u * HORIZON;
  });
}

const FORGOTTEN = days(0, HORIZON, 120)
  .map((day, i) => `${i ? "L" : "M"}${point(day, Math.exp(-day / STABILITY[0]))}`)
  .join(" ");

const REVIEWED = (() => {
  const starts = [0, ...REVIEWS];
  const ends = [...REVIEWS, HORIZON];
  let path = `M${point(0, 1)}`;
  starts.forEach((start, i) => {
    for (const day of days(start, ends[i]).slice(1)) {
      path += ` L${point(day, Math.exp(-(day - start) / STABILITY[i]))}`;
    }
    // Reviewed: back to everything.
    if (i < REVIEWS.length) path += ` L${point(ends[i], 1)}`;
  });
  return path;
})();

export function MemoryCurve() {
  const reducedMotion = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.5 });
  // Drawn as it comes into view; until the page runs, it is shown whole.
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(true), []);
  const state = reducedMotion || !armed ? "still" : inView ? "drawing" : "waiting";

  return (
    <div
      ref={ref}
      className="lp-curve"
      data-state={state}
      role="img"
      aria-label="Chart: how much you remember over about a month. Left alone, a memory fades away within days. Reviewed on day 1, 3, 7, 16 and 35, it comes back to full each time and fades more slowly after every review."
    >
      <div className="lp-curve-plot" aria-hidden>
        <svg className="lp-curve-svg" viewBox="0 0 1000 1000" preserveAspectRatio="none">
          <line className="lp-curve-axis" x1="0" y1="1000" x2="1000" y2="1000" />
          <path className="lp-curve-forgotten" d={FORGOTTEN} />
        </svg>
        <svg className="lp-curve-svg lp-curve-wipe" viewBox="0 0 1000 1000" preserveAspectRatio="none">
          <path className="lp-curve-reviewed" d={REVIEWED} />
        </svg>
        {[0, ...REVIEWS].map((day) => (
          <span
            key={day}
            className="lp-curve-dot"
            style={{ left: `${across(day) * 100}%`, ["--at" as string]: across(day) }}
          />
        ))}
        <span className="lp-curve-tag lp-curve-tag--kept" style={{ left: `${across(24) * 100}%` }}>
          With reviews
        </span>
        <span className="lp-curve-tag lp-curve-tag--lost" style={{ left: `${across(9) * 100}%` }}>
          Without reviews
        </span>
      </div>
      <div className="lp-curve-ticks" aria-hidden>
        {[0, ...REVIEWS].map((day, i) => (
          <span key={day} className="lp-curve-tick" style={{ left: `${across(day) * 100}%` }}>
            {TICKS[i]}
          </span>
        ))}
      </div>
    </div>
  );
}
