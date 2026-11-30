import { extractCardAudioUrls, localMediaUri } from "@deephaus/shared";
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from "expo-audio";
import { useEffect, useMemo, useRef } from "react";

type Options = {
  /** Changes when the learner moves to another card; stops playback and starts the question side. */
  cardKey: string | null;
  /** Fields shown before the answer is revealed (front, or cloze text). */
  questionFields: Array<string | null | undefined>;
  /** Fields shown on reveal (back and extra). */
  answerFields: Array<string | null | undefined>;
  revealed: boolean;
  enabled: boolean;
};

let audioModeReady: Promise<void> | null = null;
/** Clips should be audible with the ringer switch on silent, like any media app. */
function ensureAudioMode(): Promise<void> {
  if (!audioModeReady) {
    audioModeReady = setAudioModeAsync({ playsInSilentMode: true }).catch(() => undefined);
  }
  return audioModeReady;
}

/** How long a clip may take to load before it's skipped. */
export const CLIP_LOAD_TIMEOUT_MS = 10_000;
/** Slack past a clip's length before a stalled clip is skipped. */
const CLIP_END_GRACE_MS = 5_000;

/** Play a list of clips one after another; stops early when `stop()` is called. */
export class ClipQueue {
  private player: AudioPlayer | null = null;
  private stopped = false;
  /** Settles the clip playing now; a clip that never loads must not hold up the rest. */
  private finishCurrent: (() => void) | null = null;

  async play(urls: string[]): Promise<void> {
    await ensureAudioMode();
    for (const url of urls) {
      if (this.stopped) return;
      await new Promise<void>((resolve) => {
        let player: AudioPlayer | null = null;
        let subscription: { remove: () => void } | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          try {
            subscription?.remove();
            player?.remove();
          } catch {
            // Already released.
          }
          if (this.player === player) this.player = null;
          if (this.finishCurrent === finish) this.finishCurrent = null;
          resolve();
        };
        this.finishCurrent = finish;
        const wait = (ms: number) => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(finish, ms);
        };
        try {
          wait(CLIP_LOAD_TIMEOUT_MS);
          player = createAudioPlayer({ uri: localMediaUri(url) ?? url });
          this.player = player;
          let timedToLength = false;
          subscription = player.addListener("playbackStatusUpdate", (status) => {
            if (status.didJustFinish || /fail|error/i.test(status.playbackState ?? "")) {
              finish();
            } else if (!timedToLength && status.isLoaded && status.duration > 0) {
              // Loaded: allow the clip's length, not the load timeout.
              timedToLength = true;
              wait(status.duration * 1000 + CLIP_END_GRACE_MS);
            }
          });
          player.play();
        } catch {
          finish();
        }
      });
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.player) {
      try {
        this.player.pause();
      } catch {
        // Already released.
      }
    }
    // Releases the player and its listener, and lets play() return.
    this.finishCurrent?.();
  }
}

/**
 * Anki-style audio: when a card appears its question-side clips play; when the
 * answer is revealed its answer-side clips play. Nothing plays when disabled,
 * and a card change stops whatever is still playing.
 */
export function useAutoplayCardAudio({ cardKey, questionFields, answerFields, revealed, enabled }: Options): void {
  const questionUrls = useMemo(() => extractCardAudioUrls(...questionFields), [questionFields]);
  const answerUrls = useMemo(() => extractCardAudioUrls(...answerFields), [answerFields]);
  const queueRef = useRef<ClipQueue | null>(null);

  const start = (urls: string[]) => {
    queueRef.current?.stop();
    if (!enabled || !cardKey || urls.length === 0) return;
    const queue = new ClipQueue();
    queueRef.current = queue;
    void queue.play(urls);
  };

  // New card: play the question side.
  useEffect(() => {
    start(questionUrls);
    return () => queueRef.current?.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardKey, enabled]);

  // Reveal: play the answer side (once per card).
  useEffect(() => {
    if (revealed) start(answerUrls);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealed, cardKey]);
}
