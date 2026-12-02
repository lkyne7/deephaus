"use client";

import { useEffect, useState } from "react";
import {
  CONTROLLER_ACTIONS,
  CONTROLLER_ACTION_LABELS,
  CONTROLLER_BUTTONS,
  CONTROLLER_BUTTON_LABELS,
  bindControllerButton,
  controllerButtonsFor,
  type ControllerAction,
  type ControllerButton,
} from "@deephaus/shared";
import {
  controllerSupported,
  resetControllerSettings,
  setControllerSettings,
  useConnectedControllers,
  useControllerSettings,
  useNextControllerPress,
} from "@/lib/study/controller";

/** Game controller for study sessions: on/off and which button does what, kept on this device. */
export function ControllerSection() {
  const settings = useControllerSettings();
  const pads = useConnectedControllers();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [capturing, setCapturing] = useState<ControllerAction | null>(null);

  useEffect(() => setSupported(controllerSupported()), []);

  const assign = (button: ControllerButton, action: ControllerAction | null) => {
    setControllerSettings({ ...settings, bindings: bindControllerButton(settings.bindings, button, action) });
  };

  useNextControllerPress(capturing !== null, (button) => {
    if (!capturing) return;
    assign(button, capturing);
    setCapturing(null);
  });

  useEffect(() => {
    if (!capturing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCapturing(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [capturing]);

  return (
    <section className="dhs-sec">
      <h2>Game controller</h2>
      <div className="dhs-row">
        <div className="dhs-row__main">
          <div className="dhs-row__title">Study with a controller</div>
          <p className="dhs-muted">
            Show answers, grade cards, undo and open Explain from an Xbox, PlayStation, Switch or
            other Bluetooth or USB controller.
          </p>
        </div>
        <button
          type="button"
          className="dh-toggle"
          role="switch"
          aria-checked={settings.enabled}
          aria-label="Study with a controller"
          onClick={() => setControllerSettings({ ...settings, enabled: !settings.enabled })}
        />
      </div>

      {supported === false ? (
        <p className="dhs-help">This browser doesn&apos;t support game controllers.</p>
      ) : (
        <p className="dhs-help" role="status">
          {pads.length > 0
            ? `Connected: ${pads.map(shortPadName).join(", ")}`
            : "No controller found yet. Connect one and press any button on it."}
        </p>
      )}

      {settings.enabled ? (
        <>
          <div className="dhs-pad-map" aria-label="Controller buttons">
            {CONTROLLER_ACTIONS.map((action) => {
              const buttons = controllerButtonsFor(settings.bindings, action);
              const listening = capturing === action;
              return (
                <div className="dhs-row" key={action}>
                  <div className="dhs-row__main">
                    <div className="dhs-row__title">{CONTROLLER_ACTION_LABELS[action]}</div>
                  </div>
                  <div className="dhs-pad-buttons">
                    {buttons.length === 0 && !listening ? <span className="dhs-muted">Not set</span> : null}
                    {buttons.map((button) => (
                      <span className="dhs-pad-chip" key={button}>
                        {CONTROLLER_BUTTON_LABELS[button]}
                        <button
                          type="button"
                          aria-label={`Remove ${CONTROLLER_BUTTON_LABELS[button]} from ${CONTROLLER_ACTION_LABELS[action]}`}
                          onClick={() => assign(button, null)}
                        >
                          <i className="ri-close-line" aria-hidden />
                        </button>
                      </span>
                    ))}
                    {listening ? (
                      <>
                        <span className="dhs-pad-chip dhs-pad-chip--listening" aria-live="polite">
                          Press a button…
                        </span>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setCapturing(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={supported === false}
                          onClick={() => setCapturing(action)}
                          aria-label={`Assign a controller button to ${CONTROLLER_ACTION_LABELS[action]}`}
                          title="Then press the controller button to use for this"
                        >
                          Assign
                        </button>
                        <select
                          className="input dhs-select"
                          aria-label={`Choose a button for ${CONTROLLER_ACTION_LABELS[action]}`}
                          value=""
                          onChange={(event) => {
                            if (event.target.value) assign(event.target.value as ControllerButton, action);
                          }}
                        >
                          <option value="">Choose…</option>
                          {CONTROLLER_BUTTONS.filter((button) => settings.bindings[button] !== action).map((button) => {
                            const current = settings.bindings[button];
                            return (
                              <option key={button} value={button}>
                                {CONTROLLER_BUTTON_LABELS[button]}
                                {current ? ` (now ${CONTROLLER_ACTION_LABELS[current]})` : ""}
                              </option>
                            );
                          })}
                        </select>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <p className="dhs-help">
            Each button does one thing; assigning it here takes it from anything else. The left stick
            works as the D-pad. Buttons are named for Xbox and PlayStation by position, so on a Switch
            controller A / Cross is the bottom button. These settings are kept on this device.
          </p>
          <div className="dhs-form-foot">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => resetControllerSettings()}>
              Reset to defaults
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}

/** Browsers report e.g. "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)". */
function shortPadName(id: string): string {
  const name = id.replace(/\s*\((?:STANDARD GAMEPAD|Vendor:)[^)]*\)\s*$/i, "").replace(/^[0-9a-f]{4}-[0-9a-f]{4}-/i, "").trim();
  return name || "Controller";
}
