import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  CONTROLLER_ACTIONS,
  CONTROLLER_ACTION_LABELS,
  CONTROLLER_BUTTON_LABELS,
  bindControllerButton,
  controllerButtonsFor,
  type ControllerAction,
  type ControllerBindings,
} from "@deephaus/shared";
import { Button } from "@/components/ui/button";
import { haptics } from "@/lib/haptics";
import {
  resetControllerSettings,
  setControllerSettings,
  useConnectedControllers,
  useControllerPresses,
  useControllerSettings,
} from "@/lib/study/controller";
import { radius, type ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

export const CONTROLLER_FOOTNOTE =
  "Show answers, grade cards, undo and open Hint or Explain from an Xbox, PlayStation, Switch or MFi controller paired in Bluetooth settings.";

/** Which button does what. Tap an action, then press the button to use for it. */
export function ControllerPanel() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const settings = useControllerSettings();
  const pads = useConnectedControllers();
  const [capturing, setCapturing] = useState<ControllerAction | null>(null);

  const save = (bindings: ControllerBindings) => setControllerSettings({ ...settings, bindings });

  useControllerPresses(capturing !== null, (button) => {
    if (!capturing) return;
    haptics.selection();
    save(bindControllerButton(settings.bindings, button, capturing));
    setCapturing(null);
  });

  const clear = (action: ControllerAction) => {
    let bindings = settings.bindings;
    for (const button of controllerButtonsFor(bindings, action)) {
      bindings = bindControllerButton(bindings, button, null);
    }
    save(bindings);
    setCapturing(null);
  };

  return (
    <>
      <Text style={styles.status} accessibilityLiveRegion="polite">
        {pads.length > 0
          ? `Connected: ${pads.join(", ")}`
          : "No controller connected. Pair one in Settings > Bluetooth, then come back."}
      </Text>
      <View style={styles.list}>
        {CONTROLLER_ACTIONS.map((action, index) => {
          const buttons = controllerButtonsFor(settings.bindings, action);
          const listening = capturing === action;
          return (
            <Pressable
              key={action}
              accessibilityRole="button"
              accessibilityLabel={`${CONTROLLER_ACTION_LABELS[action]}: ${
                buttons.map((button) => CONTROLLER_BUTTON_LABELS[button]).join(", ") || "not set"
              }`}
              accessibilityHint="Then press a controller button to use for it"
              onPress={() => setCapturing(listening ? null : action)}
              style={({ pressed }) => [
                styles.row,
                index > 0 && styles.rowDivider,
                (pressed || listening) && styles.rowActive,
              ]}
            >
              <View style={styles.rowMain}>
                <Text style={styles.action}>{CONTROLLER_ACTION_LABELS[action]}</Text>
                <Text style={[styles.buttons, listening && styles.listening]} numberOfLines={2}>
                  {listening
                    ? "Press a button on your controller…"
                    : buttons.map((button) => CONTROLLER_BUTTON_LABELS[button]).join(", ") || "Not set"}
                </Text>
              </View>
              {listening && buttons.length > 0 ? (
                <Button variant="tertiary" size="sm" label="Clear" onPress={() => clear(action)} />
              ) : null}
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.hint}>
        Each button does one thing; assigning it takes it from anything else. The left stick works as
        the D-pad, and buttons are named by position, so on a Switch controller A / Cross is the
        bottom button. Kept on this device.
      </Text>
      <Button
        variant="secondary"
        size="md"
        label="Reset to defaults"
        onPress={() => {
          setCapturing(null);
          resetControllerSettings();
        }}
      />
    </>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    status: { fontSize: 14, lineHeight: 20, color: colors.fgSecondary },
    list: {
      overflow: "hidden",
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: radius.xl,
      backgroundColor: colors.bgSurface,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: 14,
      paddingVertical: 11,
    },
    rowDivider: { borderTopWidth: 1, borderTopColor: colors.line },
    rowActive: { backgroundColor: colors.bgHover },
    rowMain: { flex: 1, gap: 2 },
    action: { fontSize: 15, lineHeight: 20, fontWeight: "500", color: colors.fgPrimary },
    buttons: { fontSize: 13, lineHeight: 18, color: colors.fgTertiary },
    listening: { color: colors.accentInk },
    hint: { fontSize: 12, lineHeight: 17, color: colors.fgTertiary },
  });
}
