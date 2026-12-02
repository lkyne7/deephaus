"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import {
  CONTROLLER_SETTINGS_STORAGE_KEY,
  DEFAULT_CONTROLLER_BINDINGS,
  STANDARD_GAMEPAD_BUTTONS,
  parseControllerSettings,
  serializeControllerSettings,
  type ControllerAction,
  type ControllerButton,
  type ControllerSettings,
} from "@deephaus/shared";
import { STUDY_ACTION_SHORTCUTS } from "@/components/study-review-chrome";

/**
 * Game controllers (web and desktop). The Gamepad API is polled once a frame
 * while anything listens and a pad is connected; each new press becomes a
 * button event. In a study session the bridge turns those into the session's
 * own keyboard shortcuts, so every reviewer, the finish page and Look over
 * answer a controller exactly as they answer the keys.
 */

// ---- Settings, kept per device ------------------------------------------

const settingsListeners = new Set<() => void>();
let cachedSettings: ControllerSettings | null = null;

function readSettings(): ControllerSettings {
  if (cachedSettings) return cachedSettings;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(CONTROLLER_SETTINGS_STORAGE_KEY);
  } catch {
    // Storage blocked: the defaults apply.
  }
  cachedSettings = parseControllerSettings(raw);
  return cachedSettings;
}

const SERVER_SETTINGS = parseControllerSettings(null);

export function getControllerSettings(): ControllerSettings {
  return typeof window === "undefined" ? SERVER_SETTINGS : readSettings();
}

export function setControllerSettings(settings: ControllerSettings): void {
  cachedSettings = settings;
  try {
    window.localStorage.setItem(CONTROLLER_SETTINGS_STORAGE_KEY, serializeControllerSettings(settings));
  } catch {
    // Kept for this tab only.
  }
  for (const listener of settingsListeners) listener();
}

export function resetControllerSettings(): void {
  setControllerSettings({ enabled: true, bindings: { ...DEFAULT_CONTROLLER_BINDINGS } });
}

function subscribeSettings(listener: () => void): () => void {
  settingsListeners.add(listener);
  // Another tab changed them.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== CONTROLLER_SETTINGS_STORAGE_KEY) return;
    cachedSettings = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    settingsListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useControllerSettings(): ControllerSettings {
  return useSyncExternalStore(subscribeSettings, getControllerSettings, () => SERVER_SETTINGS);
}

// ---- Polling --------------------------------------------------------------

export type ControllerPress = { button: ControllerButton; pad: string };
type PressListener = (press: ControllerPress) => void;

/** Analog triggers and sticks count as pressed past these. */
const TRIGGER_THRESHOLD = 0.5;
const STICK_THRESHOLD = 0.6;

const pressListeners = new Set<PressListener>();
const padListeners = new Set<() => void>();
/** Per pad index, the buttons held on the last frame. */
const held = new Map<number, Set<ControllerButton>>();
let frame: number | null = null;
let connectedNames: string[] = [];

function getPads(): Gamepad[] {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return [];
  try {
    return Array.from(navigator.getGamepads()).filter((pad): pad is Gamepad => Boolean(pad && pad.connected));
  } catch {
    // Blocked by a permissions policy.
    return [];
  }
}

/** Buttons down on `pad` right now, the left stick standing in for the D-pad. */
export function pressedButtons(pad: Pick<Gamepad, "buttons" | "axes">): Set<ControllerButton> {
  const down = new Set<ControllerButton>();
  pad.buttons.forEach((state, index) => {
    const button = STANDARD_GAMEPAD_BUTTONS[index];
    if (!button) return;
    const analog = button === "l2" || button === "r2";
    if (analog ? state.pressed || state.value > TRIGGER_THRESHOLD : state.pressed) down.add(button);
  });
  const [x = 0, y = 0] = pad.axes;
  if (x <= -STICK_THRESHOLD) down.add("dpadLeft");
  if (x >= STICK_THRESHOLD) down.add("dpadRight");
  if (y <= -STICK_THRESHOLD) down.add("dpadUp");
  if (y >= STICK_THRESHOLD) down.add("dpadDown");
  return down;
}

function sameNames(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

function poll() {
  frame = null;
  const pads = getPads();
  const names = pads.map((pad) => pad.id);
  if (!sameNames(names, connectedNames)) {
    connectedNames = names;
    for (const listener of padListeners) listener();
  }
  const seen = new Set<number>();
  for (const pad of pads) {
    seen.add(pad.index);
    const down = pressedButtons(pad);
    const before = held.get(pad.index);
    held.set(pad.index, down);
    // A pad's first frame only records what is held: a button held while it
    // connects, or while the page was hidden, is not a new press.
    if (!before) continue;
    for (const button of down) {
      if (before.has(button)) continue;
      for (const listener of pressListeners) listener({ button, pad: pad.id });
    }
  }
  for (const index of held.keys()) if (!seen.has(index)) held.delete(index);
  schedule();
}

function schedule() {
  if (frame !== null || typeof window === "undefined") return;
  if (pressListeners.size === 0 && padListeners.size === 0) return;
  // Chrome lists a pad only after its first press, and fires no event for
  // pads already connected, so the loop keeps going while anyone listens.
  // requestAnimationFrame pauses in background tabs, which also keeps a
  // controller from grading cards in a tab nobody is looking at.
  frame = window.requestAnimationFrame(poll);
}

function stopIfIdle() {
  if (pressListeners.size > 0 || padListeners.size > 0) return;
  if (frame !== null) window.cancelAnimationFrame(frame);
  frame = null;
  held.clear();
}

function onVisibility() {
  // Coming back, the held state is stale: start each pad fresh.
  if (document.visibilityState === "visible") held.clear();
}

let visibilityBound = false;
function bindVisibility() {
  if (visibilityBound || typeof document === "undefined") return;
  visibilityBound = true;
  document.addEventListener("visibilitychange", onVisibility);
}

export function subscribeControllerPresses(listener: PressListener): () => void {
  bindVisibility();
  pressListeners.add(listener);
  schedule();
  return () => {
    pressListeners.delete(listener);
    stopIfIdle();
  };
}

function subscribePads(listener: () => void): () => void {
  bindVisibility();
  padListeners.add(listener);
  const onChange = () => schedule();
  window.addEventListener("gamepadconnected", onChange);
  window.addEventListener("gamepaddisconnected", onChange);
  schedule();
  return () => {
    padListeners.delete(listener);
    window.removeEventListener("gamepadconnected", onChange);
    window.removeEventListener("gamepaddisconnected", onChange);
    stopIfIdle();
  };
}

const NO_PADS: string[] = [];

/** Names of the connected controllers. Browsers list one only after a button is pressed on it. */
export function useConnectedControllers(): string[] {
  return useSyncExternalStore(
    subscribePads,
    () => connectedNames,
    () => NO_PADS,
  );
}

export function controllerSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.getGamepads === "function";
}

// ---- Study bridge ---------------------------------------------------------

/** The keyboard shortcut each action stands for in a study session. */
export const CONTROLLER_ACTION_KEYS: Record<ControllerAction, string> = {
  revealOrGood: " ",
  again: "1",
  hard: "2",
  good: "3",
  easy: "4",
  undo: STUDY_ACTION_SHORTCUTS.undo,
  redo: STUDY_ACTION_SHORTCUTS.redo,
  explain: STUDY_ACTION_SHORTCUTS.explain.toLowerCase(),
  edit: STUDY_ACTION_SHORTCUTS.edit.toLowerCase(),
  suspend: STUDY_ACTION_SHORTCUTS.suspend,
  textSmaller: STUDY_ACTION_SHORTCUTS.zoomOut,
  textLarger: STUDY_ACTION_SHORTCUTS.zoomIn,
  close: "Escape",
};

/**
 * Sends the action's key from the page body, so a focused button doesn't
 * answer for itself and the study handlers see an ordinary shortcut. The edit
 * panel's fields keep their keys to themselves, as they do from a keyboard.
 */
export function dispatchControllerAction(action: ControllerAction): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.closest('[data-study-keys="ignore"]')) return false;
  const key = CONTROLLER_ACTION_KEYS[action];
  const event = new KeyboardEvent("keydown", {
    key,
    code: key === " " ? "Space" : undefined,
    bubbles: true,
    cancelable: true,
  });
  document.body.dispatchEvent(event);
  return true;
}

/** While mounted, controller buttons drive the study session through its shortcuts. */
export function useStudyControllerBridge(): void {
  const settings = useControllerSettings();
  useEffect(() => {
    if (!settings.enabled || !controllerSupported()) return;
    return subscribeControllerPresses(({ button }) => {
      const action = settings.bindings[button];
      if (action) dispatchControllerAction(action);
    });
  }, [settings]);
}

/** The next button pressed on any controller, for rebinding. */
export function useNextControllerPress(active: boolean, onPress: (button: ControllerButton) => void): void {
  const [handler] = useState(() => ({ current: onPress }));
  handler.current = onPress;
  useEffect(() => {
    if (!active || !controllerSupported()) return;
    return subscribeControllerPresses(({ button }) => handler.current(button));
  }, [active, handler]);
}
