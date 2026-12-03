import { describe, expect, it } from "vitest";
import { SILENT_PEAK_RMS, isSilentRecording, rmsToLevel } from "../level-meter";

describe("rmsToLevel", () => {
  it("reads silence and the noise floor as zero", () => {
    expect(rmsToLevel(0)).toBe(0);
    expect(rmsToLevel(Number.NaN)).toBe(0);
    expect(rmsToLevel(0.001)).toBe(0); // -60 dBFS
  });

  it("rises on a decibel scale and tops out at one", () => {
    expect(rmsToLevel(0.01)).toBeCloseTo(0.4, 2); // -40 dBFS
    expect(rmsToLevel(0.1)).toBeCloseTo(0.8, 2); // -20 dBFS
    expect(rmsToLevel(1)).toBe(1);
  });
});

describe("isSilentRecording", () => {
  it("flags a recording whose loudest moment is a dead input", () => {
    expect(isSilentRecording(0, 30)).toBe(true);
    expect(isSilentRecording(SILENT_PEAK_RMS / 2, 30)).toBe(true);
  });

  it("lets quiet speech through", () => {
    // Speech peaking near -42 dBFS still transcribes; its RMS is far above the floor.
    expect(isSilentRecording(0.003, 30)).toBe(false);
  });

  it("does not judge on too few readings", () => {
    expect(isSilentRecording(0, 2)).toBe(false);
  });
});
