import { describe, expect, it } from "vitest";
import {
  advanceEtaTrack,
  estimateEtaMs,
  etaLeftMs,
  extractionEta,
  formatTaskEta,
  generationEta,
  percentEta,
  settleFinishAt,
  updateTaskEta,
  usualAnkiImportMs,
  usualGenerationMs,
  type EtaTrack,
} from "../../packages/shared/src/task-eta";

/**
 * A real run: 294 sections of a textbook written on hosted staging on
 * 2026-12-09 (1,996 cards), as a client polling the job saw it. Seconds since
 * the client began watching, and the job's percentage. It ended at 770 s.
 */
const BOOK_RUN: [number, number][] = [[0,31],[11,32],[21,32],[32,33],[42,34],[52,35],[63,36],[73,37],[83,38],[94,38],[104,39],[114,40],[126,41],[136,42],[146,42],[157,43],[178,44],[188,44],[198,46],[209,46],[219,47],[230,48],[240,49],[250,50],[261,51],[271,52],[281,52],[292,54],[302,54],[312,55],[323,56],[343,57],[354,58],[364,59],[375,59],[385,60],[395,61],[406,62],[416,63],[426,63],[437,64],[447,65],[457,66],[468,67],[478,68],[488,69],[499,69],[509,70],[519,71],[530,72],[540,72],[551,74],[561,75],[572,75],[582,76],[592,77],[603,78],[614,79],[624,80],[634,81],[645,81],[655,82],[665,83],[686,84],[696,85],[707,86],[717,86],[728,88],[738,88],[748,89],[759,90]];
const BOOK_RUN_END = 770;
const BOOK_SECTIONS = 294;

function percentAt(second: number): number {
  let percent = BOOK_RUN[0][1];
  for (const [at, value] of BOOK_RUN) if (at <= second) percent = value;
  return percent;
}

/** The estimate the apps made before: elapsed time over the whole bar, from zero. */
function formerEstimate(second: number, percent: number): number | null {
  if (percent < 12 || second < 2.5) return null;
  return Math.min(Math.max((second * (100 - percent)) / percent, 1), 30 * 60);
}

function meanError(errors: number[]): number {
  return errors.reduce((sum, value) => sum + value, 0) / errors.length;
}

/** Polls the run once a second, as the apps do; the mean error of what was shown, as a share of the truth. */
function replay(counted: boolean): { error: number; shown: number } {
  let track: EtaTrack | undefined;
  const errors: number[] = [];
  // The last 20 seconds are left out: a few seconds either way is a large share of nothing.
  for (let second = 0; second < BOOK_RUN_END - 20; second += 1) {
    const percent = percentAt(second);
    const eta = generationEta(
      counted
        ? { progress: percent, sections_total: BOOK_SECTIONS, sections_done: Math.round(((percent - 30) / 60) * BOOK_SECTIONS) }
        : { progress: percent },
      second * 1000,
    )!;
    track = updateTaskEta(track, eta.reading, eta.model);
    const left = etaLeftMs(track, second * 1000);
    if (left != null) errors.push(Math.abs(left / 1000 - (BOOK_RUN_END - second)) / (BOOK_RUN_END - second));
  }
  return { error: meanError(errors), shown: errors.length };
}

describe("time left on a real 13-minute card run", () => {
  it("was far off the way it used to be worked out", () => {
    const errors: number[] = [];
    for (let second = 0; second < BOOK_RUN_END - 20; second += 1) {
      const estimate = formerEstimate(second, percentAt(second));
      if (estimate != null) errors.push(Math.abs(estimate - (BOOK_RUN_END - second)) / (BOOK_RUN_END - second));
    }
    expect(meanError(errors)).toBeGreaterThan(0.5);
    // Eleven seconds in it said 23 seconds were left, of 759.
    expect(formerEstimate(11, 32)).toBeLessThan(30);
  });

  it("stays within about a tenth of the truth from the server's section counts", () => {
    const { error, shown } = replay(true);
    expect(error).toBeLessThan(0.12);
    // And there is an estimate from the first second.
    expect(shown).toBe(BOOK_RUN_END - 20);
  });

  it("does as well from the percentage alone, once two points have moved", () => {
    const { error, shown } = replay(false);
    expect(error).toBeLessThan(0.12);
    expect(shown).toBeGreaterThan(BOOK_RUN_END - 20 - 60);
  });
});

describe("a card run's estimate", () => {
  it("says about a quarter of a minute for one section, and counts down", () => {
    const eta = generationEta({ progress: 30, sections_total: 1, sections_done: 0 }, 0, 0)!;
    let track = updateTaskEta(undefined, eta.reading, eta.model);
    expect(etaLeftMs(track, 0)).toBeCloseTo(usualGenerationMs(1), -2);
    expect(usualGenerationMs(1)).toBeGreaterThan(14_000);
    expect(usualGenerationMs(1)).toBeLessThan(18_000);
    let before = etaLeftMs(track, 0)!;
    for (let second = 1; second <= 10; second += 1) {
      const next = generationEta({ progress: 30, sections_total: 1, sections_done: 0 }, second * 1000, 0)!;
      track = updateTaskEta(track, next.reading, next.model);
      const left = etaLeftMs(track, second * 1000)!;
      expect(left).toBeLessThan(before);
      before = left;
    }
  });

  it("does not hit zero and sit there when one section runs long", () => {
    let track: EtaTrack | undefined;
    for (let second = 0; second <= 40; second += 1) {
      const eta = generationEta({ progress: 30, sections_total: 1, sections_done: 0 }, second * 1000, 0)!;
      track = updateTaskEta(track, eta.reading, eta.model);
    }
    // 40 seconds into a run that usually takes 16: a while yet, not "0s".
    expect(etaLeftMs(track, 40_000)).toBeGreaterThan(5_000);
    expect(etaLeftMs(track, 40_000)).toBeLessThan(15_000);
  });

  it("knows eight sections are written at once, so eight take barely longer than one", () => {
    expect(usualGenerationMs(8) - usualGenerationMs(1)).toBeLessThan(6_000);
    // A real eight-section run on 2026-12-09: 21 seconds, the first section landing at 15.
    let track: EtaTrack | undefined;
    const doneAt = (second: number) => (second >= 20 ? 5 : second >= 18 ? 2 : second >= 15 ? 1 : 0);
    for (let second = 1; second <= 20; second += 1) {
      const eta = generationEta({ progress: 30, sections_total: 8, sections_done: doneAt(second) }, second * 1000, 0)!;
      track = updateTaskEta(track, eta.reading, eta.model);
      const left = etaLeftMs(track, second * 1000)! / 1000;
      expect(Math.abs(left - (21 - second))).toBeLessThan(6);
    }
  });

  it("does not take the first wave's burst for the pace of a long run", () => {
    // Eight sections land within three seconds of each other; 392 are still to come.
    let track: EtaTrack | undefined;
    for (let second = 0; second <= 21; second += 1) {
      const done = Math.max(0, Math.min(8, (second - 17) * 2));
      const eta = generationEta({ progress: 30, sections_total: 400, sections_done: done }, second * 1000, 0)!;
      track = updateTaskEta(track, eta.reading, eta.model);
    }
    expect(etaLeftMs(track, 21_000)! / 60_000).toBeGreaterThan(12);
  });

  it("estimates a book before any section is written", () => {
    const eta = generationEta({ progress: 30, sections_total: 400, sections_done: 0 }, 0, 0)!;
    const left = estimateEtaMs(advanceEtaTrack(undefined, eta.reading), 0, eta.model)!;
    // The four staging runs of 380 to 400 sections took 13 to 14 minutes.
    expect(left / 60_000).toBeGreaterThan(12);
    expect(left / 60_000).toBeLessThan(16);
  });

  it("goes by the pace it sees once sections land, not by the usual pace", () => {
    // Twice as slow as usual: 100 of 400 sections after 424 seconds.
    let track: EtaTrack | undefined;
    for (let second = 0; second <= 424; second += 2) {
      const done = Math.max(0, Math.floor((second - 14) / 4.1));
      const eta = generationEta({ progress: 30, sections_total: 400, sections_done: done }, second * 1000, 0)!;
      track = updateTaskEta(track, eta.reading, eta.model);
    }
    const left = etaLeftMs(track, 424_000)! / 1000;
    expect(left).toBeGreaterThan(300 * 4.1 * 0.9);
    expect(left).toBeLessThan(300 * 4.1 * 1.1 + 10);
  });

  it("measures a run it joins late from when the server started it", () => {
    // Joined 200 seconds in with 90 of 300 sections written.
    const eta = generationEta({ progress: 48, sections_total: 300, sections_done: 90 }, 1_000_000, 800_000)!;
    const track = updateTaskEta(undefined, eta.reading, eta.model);
    const left = etaLeftMs(track, 1_000_000)! / 1000;
    // About 2.2 s a section after the first wave of eight; 210 are left.
    expect(left).toBeGreaterThan(400);
    expect(left).toBeLessThan(480);
  });

  it("adds the sources still waiting behind this one", () => {
    const alone = generationEta({ progress: 30, sections_total: 20, sections_done: 0 }, 0, 0)!;
    const withTwoMore = generationEta({ progress: 30, sections_total: 20, sections_done: 0, queued: 2 }, 0, 0)!;
    expect((withTwoMore.model.tailMs ?? 0) - (alone.model.tailMs ?? 0)).toBeCloseTo(2 * usualGenerationMs(20), -2);
  });

  it("gives nothing before writing starts when the server sends no section counts", () => {
    expect(generationEta({ progress: 10 }, 0)).toBeNull();
    const eta = generationEta({ progress: 30 }, 0)!;
    expect(etaLeftMs(updateTaskEta(undefined, eta.reading, eta.model), 0)).toBeNull();
  });
});

describe("reading a PDF", () => {
  it("has no estimate until the pages are counted", () => {
    expect(extractionEta({ progress: 2, pages_total: null, thenGenerates: true }, 0)).toBeNull();
  });

  it("covers the card run that follows, when one does", () => {
    const only = extractionEta({ progress: 8, pages_total: 500, thenGenerates: false }, 0)!;
    const withCards = extractionEta({ progress: 8, pages_total: 500, thenGenerates: true }, 0)!;
    const reading = etaLeftMs(updateTaskEta(undefined, only.reading, only.model), 0)! / 60_000;
    const both = etaLeftMs(updateTaskEta(undefined, withCards.reading, withCards.model), 0)! / 60_000;
    // About seven minutes to read 500 pages, and about fourteen more to write from them.
    expect(reading).toBeGreaterThan(5);
    expect(reading).toBeLessThan(9);
    expect(both - reading).toBeGreaterThan(12);
    expect(both - reading).toBeLessThan(16);
  });
});

describe("imports, exports and uploads", () => {
  it("wait for two points of movement, then go by the pace", () => {
    let track = updateTaskEta(undefined, percentEta("exporting", 6, 0).reading, percentEta("exporting", 6, 0).model);
    expect(etaLeftMs(track, 0)).toBeNull();
    for (let second = 1; second <= 30; second += 1) {
      const eta = percentEta("exporting", 6 + second, second * 1000);
      track = updateTaskEta(track, eta.reading, eta.model);
    }
    // 36% after 30 s at a point a second: 64 s to go.
    const left = etaLeftMs(track, 30_000)! / 1000;
    expect(left).toBeGreaterThan(58);
    expect(left).toBeLessThan(70);
  });

  it("add the server's work to an Anki upload", () => {
    // A 5.7 GB package took the staging importer about 20 minutes.
    expect(usualAnkiImportMs(5_757_000_000) / 60_000).toBeGreaterThan(18);
    expect(usualAnkiImportMs(5_757_000_000) / 60_000).toBeLessThan(23);
    expect(percentEta("uploading", 50, 0, 60_000).model.tailMs).toBe(60_000);
  });

  it("start over when the work changes kind", () => {
    const upload = percentEta("uploading", 80, 10_000);
    const track = updateTaskEta(undefined, upload.reading, upload.model);
    const importing = percentEta("importing", 5, 20_000);
    const next = updateTaskEta(track, importing.reading, importing.model)!;
    expect(next.stage).toBe("importing");
    expect(next.samples).toHaveLength(1);
    expect(next.finishAt).toBeUndefined();
  });
});

describe("what is shown", () => {
  it("moves part of the way to a new estimate", () => {
    expect(settleFinishAt(undefined, 60_000, 1_000)).toBe(61_000);
    const eased = settleFinishAt(61_000, 120_000, 2_000)!;
    expect(eased).toBeGreaterThan(61_000);
    expect(eased).toBeLessThan(122_000);
    expect(settleFinishAt(61_000, null, 2_000)).toBeUndefined();
  });

  it("is rounded to what an estimate can bear", () => {
    expect(formatTaskEta(2_000)).toBe("Almost done");
    expect(formatTaskEta(12_400)).toBe("~10s left");
    expect(formatTaskEta(33_000)).toBe("~35s left");
    expect(formatTaskEta(58_000)).toBe("~1 min left");
    expect(formatTaskEta(74_000)).toBe("~1 min left");
    expect(formatTaskEta(89_000)).toBe("~1 min 30s left");
    expect(formatTaskEta(125_000)).toBe("~2 min left");
    expect(formatTaskEta(150_000)).toBe("~2 min 30s left");
    expect(formatTaskEta(170_000)).toBe("~3 min left");
    expect(formatTaskEta(260_000)).toBe("~4 min left");
    expect(formatTaskEta(45 * 60_000)).toBe("~45 min left");
    expect(formatTaskEta(62 * 60_000)).toBe("~1 h left");
    expect(formatTaskEta(83 * 60_000)).toBe("~1 h 25 min left");
  });

  it("keeps a couple of minutes of readings and no more", () => {
    let track: EtaTrack | undefined;
    for (let second = 0; second < 600; second += 1) {
      track = advanceEtaTrack(track, { stage: "writing", done: second, total: 1000, at: second * 1000 });
    }
    expect(track!.samples.length).toBeLessThanOrEqual(13);
    expect(track!.samples[0]).toEqual({ at: 0, done: 0 });
    expect(track!.samples[track!.samples.length - 1].done).toBe(599);
  });
});
