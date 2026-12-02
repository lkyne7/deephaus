import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  CONTROLLER_SETTINGS_STORAGE_KEY,
  DEFAULT_CONTROLLER_BINDINGS,
  parseControllerSettings,
  serializeControllerSettings,
  type ControllerAction,
  type ControllerButton,
  type ControllerSettings,
} from "@deephaus/shared";
import { GameController } from "@/modules/dekki-game-controller";

/** Game controller settings, kept on this device like the web's. */

let current: ControllerSettings = parseControllerSettings(null);
let hydrated = false;
const listeners = new Set<() => void>();

function publish(next: ControllerSettings) {
  current = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!hydrated) {
    hydrated = true;
    void AsyncStorage.getItem(CONTROLLER_SETTINGS_STORAGE_KEY)
      .then((stored) => {
        if (stored) publish(parseControllerSettings(stored));
      })
      .catch(() => undefined);
  }
  return () => {
    listeners.delete(listener);
  };
}

export function useControllerSettings(): ControllerSettings {
  return useSyncExternalStore(subscribe, () => current);
}

export function setControllerSettings(next: ControllerSettings) {
  publish(next);
  void AsyncStorage.setItem(CONTROLLER_SETTINGS_STORAGE_KEY, serializeControllerSettings(next)).catch(
    () => undefined,
  );
}

export function resetControllerSettings() {
  setControllerSettings({ enabled: true, bindings: { ...DEFAULT_CONTROLLER_BINDINGS } });
}

/** False on Android and on native builds from before controller support. */
export const controllerSupported = GameController != null;

/** Names of the connected controllers. */
export function useConnectedControllers(): string[] {
  const [names, setNames] = useState<string[]>(() => GameController?.getControllers() ?? []);
  useEffect(() => {
    if (!GameController) return;
    const subscription = GameController.addListener("onControllersChanged", ({ controllers }) =>
      setNames(controllers),
    );
    setNames(GameController.getControllers());
    return () => subscription.remove();
  }, []);
  return names;
}

/** Calls `onPress` for each new press while `active`. */
export function useControllerPresses(active: boolean, onPress: (button: ControllerButton) => void) {
  const handler = useRef(onPress);
  handler.current = onPress;
  useEffect(() => {
    if (!active || !GameController) return;
    const subscription = GameController.addListener("onButton", ({ button }) => handler.current(button));
    return () => subscription.remove();
  }, [active]);
}

/** While `active`, bound controller buttons run `onAction`. */
export function useControllerActions(active: boolean, onAction: (action: ControllerAction) => void) {
  const settings = useControllerSettings();
  useControllerPresses(active && settings.enabled, (button) => {
    const action = settings.bindings[button];
    if (action) onAction(action);
  });
}
