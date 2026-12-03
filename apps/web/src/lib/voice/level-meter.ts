/**
 * Watches how loud the microphone is while a voice prompt records, so the
 * button can show that sound is coming in and a dead input (muted, the wrong
 * device, or blocked by the operating system) is caught before upload.
 */

/**
 * Loudest moment, as RMS, below which a recording counts as silent: about
 * -66 dBFS. A quiet voice or an ordinary room is well above it; a muted or
 * disconnected input sits at or near zero.
 */
export const SILENT_PEAK_RMS = 0.0005;

/** Readings a verdict needs (one every 100 ms), so a cut-short meter never calls a clip silent. */
const MIN_READINGS = 5;

/** Map RMS to 0–1 on a decibel scale: -60 dBFS and below is 0, -10 dBFS and above is 1. */
export function rmsToLevel(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.min(1, Math.max(0, (db + 60) / 50));
}

/**
 * Whether the whole recording was silent. Unknown (false) when the meter could
 * not run long enough to judge, so a recording is only held back on evidence.
 */
export function isSilentRecording(peakRms: number, readings: number): boolean {
  return readings >= MIN_READINGS && peakRms < SILENT_PEAK_RMS;
}

export type LevelMeter = {
  /** Loudest RMS seen so far. */
  peak(): number;
  /** Readings taken while audio was actually flowing. */
  readings(): number;
  stop(): void;
};

/**
 * Start metering `stream`, calling `onLevel` with 0–1 about ten times a
 * second. Returns null where Web Audio is unavailable; recording carries on
 * without a meter.
 */
export function startLevelMeter(stream: MediaStream, onLevel: (level: number) => void): LevelMeter | null {
  const AudioContextCtor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextCtor) return null;
  let context: AudioContext;
  try {
    context = new AudioContextCtor();
  } catch {
    return null;
  }
  try {
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let peak = 0;
    let readings = 0;
    // The tap on the mic is the gesture that lets audio run, but a slow
    // permission prompt can outlast it; ask again in case it started suspended.
    void context.resume().catch(() => {});
    const timer = window.setInterval(() => {
      // A suspended context reads as zeros, which would look like silence.
      if (context.state !== "running") return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / samples.length);
      readings += 1;
      if (rms > peak) peak = rms;
      onLevel(rmsToLevel(rms));
    }, 100);
    return {
      peak: () => peak,
      readings: () => readings,
      stop: () => {
        window.clearInterval(timer);
        source.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    void context.close().catch(() => {});
    return null;
  }
}
