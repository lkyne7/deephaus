import { Pressable, Text } from "react-native";
import { router, usePathname } from "expo-router";
import { Icon } from "@/components/ui/icon";
import { useNeedsSignIn } from "@/hooks/use-needs-sign-in";
import { useTheme } from "@/lib/theme-context";

export function ReauthenticationNotice() {
  const { colors } = useTheme();
  const pathname = usePathname();
  // Not while offline or while an expired token is still renewing: signing in
  // can't work offline, and nothing needs it once the token renews.
  const needsSignIn = useNeedsSignIn();
  if (!needsSignIn || pathname.startsWith("/auth/")) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Sign in again to sync saved work"
      onPress={() => router.push("/auth/reauthenticate")}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 16,
        paddingVertical: 10,
        backgroundColor: colors.bgRail,
        borderBottomWidth: 1,
        borderBottomColor: colors.line,
      }}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={{
          flex: 1,
          fontSize: 13,
          lineHeight: 18,
          color: colors.fgSecondary,
        }}
      >
        Your library stays on this device. Sign in again to sync saved work.
      </Text>
      <Icon name="arrowRightSmall" size={16} color={colors.fgTertiary} />
    </Pressable>
  );
}
