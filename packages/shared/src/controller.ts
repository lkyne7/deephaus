/**
 * Game controller support for study sessions, shared by web, desktop and phone.
 *
 * Buttons are named by position, not label, so one map fits Xbox, PlayStation
 * and Nintendo pads: `south` is A on Xbox, Cross on PlayStation and B on
 * Nintendo. Each button runs at most one action; an action may have several
 * buttons. Bindings are kept per device, like Anki's.
 */

export const CONTROLLER_BUTTONS = [
  "south",
  "east",
  "west",
  "north",
  "l1",
  "r1",
  "l2",
  "r2",
  "select",
  "start",
  "l3",
  "r3",
  "dpadUp",
  "dpadDown",
  "dpadLeft",
  "dpadRight",
] as const;

export type ControllerButton = (typeof CONTROLLER_BUTTONS)[number];

export const CONTROLLER_BUTTON_LABELS: Record<ControllerButton, string> = {
  south: "A / Cross",
  east: "B / Circle",
  west: "X / Square",
  north: "Y / Triangle",
  l1: "LB / L1",
  r1: "RB / R1",
  l2: "LT / L2",
  r2: "RT / R2",
  select: "View / Share",
  start: "Menu / Options",
  l3: "Left stick press",
  r3: "Right stick press",
  dpadUp: "D-pad up",
  dpadDown: "D-pad down",
  dpadLeft: "D-pad left",
  dpadRight: "D-pad right",
};

export const CONTROLLER_ACTIONS = [
  "revealOrGood",
  "again",
  "hard",
  "good",
  "easy",
  "undo",
  "redo",
  "explain",
  "edit",
  "suspend",
  "textSmaller",
  "textLarger",
  "close",
] as const;

export type ControllerAction = (typeof CONTROLLER_ACTIONS)[number];

export const CONTROLLER_ACTION_LABELS: Record<ControllerAction, string> = {
  revealOrGood: "Show answer, then Good",
  again: "Again",
  hard: "Hard",
  good: "Good",
  easy: "Easy",
  undo: "Undo",
  redo: "Redo",
  explain: "Hint / Explain",
  edit: "Edit card",
  suspend: "Suspend card",
  textSmaller: "Smaller text",
  textLarger: "Larger text",
  close: "Close panel",
};

/** Button → action. A button left out does nothing. */
export type ControllerBindings = Partial<Record<ControllerButton, ControllerAction>>;

/**
 * Face buttons follow the grade row left to right around the diamond: West
 * Again, North Hard, South Good, East Easy. South also shows the answer, as
 * Space does on a keyboard.
 */
export const DEFAULT_CONTROLLER_BINDINGS: Readonly<ControllerBindings> = Object.freeze({
  south: "revealOrGood",
  west: "again",
  north: "hard",
  east: "easy",
  l1: "undo",
  r1: "redo",
  dpadLeft: "undo",
  dpadRight: "redo",
  dpadUp: "explain",
  l2: "textSmaller",
  r2: "textLarger",
  select: "close",
});

export type ControllerSettings = {
  enabled: boolean;
  bindings: ControllerBindings;
};

export const DEFAULT_CONTROLLER_SETTINGS: Readonly<ControllerSettings> = Object.freeze({
  enabled: true,
  bindings: DEFAULT_CONTROLLER_BINDINGS,
});

export const CONTROLLER_SETTINGS_STORAGE_KEY = "dekki.controller.v1";

function isButton(value: unknown): value is ControllerButton {
  return typeof value === "string" && (CONTROLLER_BUTTONS as readonly string[]).includes(value);
}

function isAction(value: unknown): value is ControllerAction {
  return typeof value === "string" && (CONTROLLER_ACTIONS as readonly string[]).includes(value);
}

/** Reads stored settings, dropping anything unknown. Bad or missing input gives the defaults. */
export function parseControllerSettings(raw: string | null | undefined): ControllerSettings {
  if (!raw) return { ...DEFAULT_CONTROLLER_SETTINGS, bindings: { ...DEFAULT_CONTROLLER_BINDINGS } };
  try {
    const parsed = JSON.parse(raw) as { enabled?: unknown; bindings?: unknown };
    const bindings: ControllerBindings = {};
    if (parsed.bindings && typeof parsed.bindings === "object") {
      for (const [button, action] of Object.entries(parsed.bindings as Record<string, unknown>)) {
        if (isButton(button) && isAction(action)) bindings[button] = action;
      }
    } else {
      Object.assign(bindings, DEFAULT_CONTROLLER_BINDINGS);
    }
    return { enabled: parsed.enabled !== false, bindings };
  } catch {
    return { ...DEFAULT_CONTROLLER_SETTINGS, bindings: { ...DEFAULT_CONTROLLER_BINDINGS } };
  }
}

export function serializeControllerSettings(settings: ControllerSettings): string {
  return JSON.stringify({ enabled: settings.enabled, bindings: settings.bindings });
}

/** Binds `button` to `action`, or clears it with null. */
export function bindControllerButton(
  bindings: ControllerBindings,
  button: ControllerButton,
  action: ControllerAction | null,
): ControllerBindings {
  const next = { ...bindings };
  if (action) next[button] = action;
  else delete next[button];
  return next;
}

/** Buttons bound to `action`, in display order. */
export function controllerButtonsFor(bindings: ControllerBindings, action: ControllerAction): ControllerButton[] {
  return CONTROLLER_BUTTONS.filter((button) => bindings[button] === action);
}

/**
 * The W3C "standard" gamepad layout, index → button. Browsers and Electron
 * report most pads this way; index 16 (the home button) is left to the OS.
 */
export const STANDARD_GAMEPAD_BUTTONS: readonly ControllerButton[] = [
  "south",
  "east",
  "west",
  "north",
  "l1",
  "r1",
  "l2",
  "r2",
  "select",
  "start",
  "l3",
  "r3",
  "dpadUp",
  "dpadDown",
  "dpadLeft",
  "dpadRight",
];
