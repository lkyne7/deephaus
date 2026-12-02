// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CONTROLLER_SETTINGS_STORAGE_KEY,
  DEFAULT_CONTROLLER_BINDINGS,
  STANDARD_GAMEPAD_BUTTONS,
  parseControllerSettings,
  type ControllerButton,
} from "@deephaus/shared";
import { useStudyShortcuts } from "@/components/study/use-study-session-controls";
import {
  pressedButtons,
  resetControllerSettings,
  setControllerSettings,
  useStudyControllerBridge,
} from "@/lib/study/controller";

type Props = Parameters<typeof useStudyShortcuts>[0];

function Harness(props: Props) {
  useStudyControllerBridge();
  useStudyShortcuts(props);
  return null;
}

let container: HTMLDivElement;
let root: Root;
let frames: FrameRequestCallback[] = [];
let pad: { id: string; index: number; connected: boolean; buttons: GamepadButton[]; axes: number[] } | null;

function padWith(down: ControllerButton[], axes: number[] = [0, 0, 0, 0]) {
  return {
    id: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)",
    index: 0,
    connected: true,
    buttons: STANDARD_GAMEPAD_BUTTONS.map((button) => {
      const pressed = down.includes(button);
      return { pressed, touched: pressed, value: pressed ? 1 : 0 } as GamepadButton;
    }),
    axes,
  };
}

/** Runs the queued animation frames once, with the pad holding `down`. */
function frame(down: ControllerButton[]) {
  pad = padWith(down);
  const queued = frames;
  frames = [];
  act(() => queued.forEach((callback) => callback(0)));
}

/** A full press: down on one frame, up on the next. */
function press(button: ControllerButton) {
  frame([button]);
  frame([]);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  frames = [];
  pad = null;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
  Object.defineProperty(navigator, "getGamepads", {
    configurable: true,
    value: () => [pad],
  });
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
  });
  resetControllerSettings();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(overrides: Partial<Props>) {
  const props: Props = {
    panelMode: null,
    setPanelMode: vi.fn(),
    revealed: false,
    onReveal: vi.fn(),
    onGrade: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onSuspend: vi.fn(),
    textScaleIndex: 2,
    onTextScaleChange: vi.fn(),
    ...overrides,
  };
  act(() => root.render(<Harness {...props} />));
  // The pad's first frame only records what is held.
  frame([]);
  return props;
}

it("shows the answer with South, then grades Good with it", () => {
  const front = render({ revealed: false });
  press("south");
  expect(front.onReveal).toHaveBeenCalledTimes(1);
  expect(front.onGrade).not.toHaveBeenCalled();

  const back = render({ revealed: true });
  press("south");
  expect(back.onGrade).toHaveBeenCalledWith("good");
});

it("grades with the face buttons only once the answer shows", () => {
  const front = render({ revealed: false });
  press("west");
  expect(front.onGrade).not.toHaveBeenCalled();

  const back = render({ revealed: true });
  press("west");
  press("north");
  press("east");
  expect(back.onGrade).toHaveBeenNthCalledWith(1, "again");
  expect(back.onGrade).toHaveBeenNthCalledWith(2, "hard");
  expect(back.onGrade).toHaveBeenNthCalledWith(3, "easy");
});

it("runs one action per press, however long the button is held", () => {
  const props = render({ revealed: true });
  frame(["west"]);
  frame(["west"]);
  frame(["west"]);
  frame([]);
  expect(props.onGrade).toHaveBeenCalledTimes(1);
});

it("ignores a button already held when the pad first shows up", () => {
  const props = { ...render({ revealed: true }) };
  act(() => root.unmount());
  root = createRoot(container);
  pad = padWith(["west"]);
  act(() => root.render(<Harness {...props} />));
  frame(["west"]);
  frame([]);
  expect(props.onGrade).not.toHaveBeenCalled();
});

it("undoes and redoes with the bumpers and the D-pad, and opens Explain", () => {
  const props = render({ revealed: true });
  press("l1");
  press("dpadLeft");
  press("r1");
  press("dpadUp");
  expect(props.onUndo).toHaveBeenCalledTimes(2);
  expect(props.onRedo).toHaveBeenCalledTimes(1);
  expect(props.setPanelMode).toHaveBeenCalledWith("explain");
});

it("follows rebinding and turning the controller off", () => {
  const props = render({ revealed: true });
  act(() =>
    setControllerSettings({ enabled: true, bindings: { ...DEFAULT_CONTROLLER_BINDINGS, west: "easy" } }),
  );
  frame([]);
  press("west");
  expect(props.onGrade).toHaveBeenLastCalledWith("easy");

  act(() => setControllerSettings({ enabled: false, bindings: DEFAULT_CONTROLLER_BINDINGS }));
  frame([]);
  press("west");
  expect(props.onGrade).toHaveBeenCalledTimes(1);
  expect(JSON.parse(window.localStorage.getItem(CONTROLLER_SETTINGS_STORAGE_KEY)!).enabled).toBe(false);
});

it("leaves the edit panel's fields alone", () => {
  const props = render({ revealed: true });
  const panel = document.createElement("div");
  panel.dataset.studyKeys = "ignore";
  const field = document.createElement("textarea");
  panel.appendChild(field);
  document.body.appendChild(panel);
  field.focus();
  press("west");
  expect(props.onGrade).not.toHaveBeenCalled();
  panel.remove();
});

it("reads triggers past half way and the left stick as the D-pad", () => {
  const triggers = padWith([]);
  triggers.buttons[6] = { pressed: false, touched: true, value: 0.7 } as GamepadButton;
  expect(pressedButtons(triggers).has("l2")).toBe(true);
  expect([...pressedButtons(padWith([], [-0.9, 0.8]))].sort()).toEqual(["dpadDown", "dpadLeft"]);
  expect(pressedButtons(padWith([], [0.3, -0.3])).size).toBe(0);
});

it("drops unknown buttons and actions from stored settings", () => {
  const parsed = parseControllerSettings(
    JSON.stringify({ enabled: true, bindings: { south: "good", turbo: "good", east: "launch" } }),
  );
  expect(parsed.bindings).toEqual({ south: "good" });
  expect(parseControllerSettings("{not json").bindings).toEqual(DEFAULT_CONTROLLER_BINDINGS);
});
