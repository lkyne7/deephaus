import { NativeModule, requireOptionalNativeModule } from "expo";
import type { ControllerButton } from "@deephaus/shared";

export type ControllerButtonEvent = { button: ControllerButton; controller: string };

type Events = {
  onButton: (event: ControllerButtonEvent) => void;
  onControllersChanged: (event: { controllers: string[] }) => void;
};

declare class DekkiGameControllerModule extends NativeModule<Events> {
  getControllers(): string[];
}

/**
 * Apple's GameController framework (ios/DekkiGameControllerModule.swift).
 * Null on Android and on a native build from before the module existed, so
 * the app runs there without controller support.
 */
export const GameController = requireOptionalNativeModule<DekkiGameControllerModule>("DekkiGameController");
