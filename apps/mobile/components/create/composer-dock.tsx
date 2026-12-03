import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { Keyboard, Platform, StyleSheet, View } from "react-native";
import Animated, {
  useAnimatedKeyboard,
  useAnimatedStyle,
  useDerivedValue,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardScreen } from "@/components/ui/keyboard-screen";

/**
 * A page with the composer docked at its foot, as Home and Create are: on iOS
 * a plain view, since the composer rides the keyboard itself; elsewhere the
 * keyboard-avoiding screen (Android resizes anyway).
 */
export function KeyboardContainer({ children }: { children: ReactNode }) {
  if (Platform.OS === "ios") return <View style={{ flex: 1 }}>{children}</View>;
  return <KeyboardScreen>{children}</KeyboardScreen>;
}

function useKeyboardOpen() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      () => setOpen(true),
    );
    const hide = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide",
      () => setOpen(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

/**
 * As in Claude's app, the composer rides on top of the keyboard frame by frame
 * through its whole motion (and back down with an interactive dismissal), and
 * the page slides up with it as one piece. The keyboard's height comes from
 * Reanimated on the UI thread, so nothing is laid out again while it moves.
 * Home and Create share this, so the composer sits in exactly the same place
 * on both and a message sent from Home doesn't move it.
 */
export function useComposerLift() {
  const insets = useSafeAreaInsets();
  const keyboardOpen = useKeyboardOpen();
  const keyboard = useAnimatedKeyboard();
  const bottomInset = insets.bottom;
  const lift = useDerivedValue(() =>
    Platform.OS === "ios" ? Math.max(0, keyboard.height.value - bottomInset) : 0,
  );
  const pageShift = useDerivedValue(() => -lift.value);
  const liftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: -lift.value }] }));
  // Room under the composer for the home indicator. On iOS it stays put and
  // the composer rides up on the keyboard from there. Android resizes the
  // window itself.
  const bottomRoom = Platform.OS === "ios" || !keyboardOpen ? insets.bottom : 0;
  // For a page that should stay under its title bar (Create's messages), the
  // room the keyboard takes, to shrink the page by rather than slide it.
  const roomStyle = useAnimatedStyle(() => ({ paddingBottom: lift.value }));
  return { liftStyle, roomStyle, pageShift, bottomRoom };
}

/** The strip at the page's foot that holds the composer and its notices. */
export function ComposerDock({
  bottomRoom,
  liftStyle,
  children,
}: {
  bottomRoom: number;
  liftStyle: ComponentProps<typeof Animated.View>["style"];
  children: ReactNode;
}) {
  return (
    <Animated.View style={[styles.dock, { paddingBottom: bottomRoom + 8 }, liftStyle]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  dock: { gap: 8, paddingHorizontal: 12 },
});
