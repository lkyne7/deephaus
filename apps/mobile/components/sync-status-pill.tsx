import { useQuery } from "@powersync/react";
import { useEffect, useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/ui/icon";
import { useSyncHealth } from "@/hooks/use-sync-health";
import { offlineEnabled } from "@/lib/powersync";
import { syncPill } from "@/lib/sync-status";
import { radius } from "@/lib/theme";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/**
 * Connectivity + pending-uploads indicator for offline-first mode. Hidden when
 * everything is synced (the happy path) and when PowerSync isn't configured.
 */
export function SyncStatusPill() {
  if (!offlineEnabled) return null;
  return <SyncStatusPillInner />;
}

function SyncStatusPillInner() {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { status, online, connected, uploadFailed } = useSyncHealth();
  const { data: pendingRows } = useQuery<{ count: number }>(
    "SELECT COUNT(*) AS count FROM ps_crud",
  );
  const pending = Number(pendingRows?.[0]?.count ?? 0);

  useEffect(() => {
    if (__DEV__ && status.uploadError) {
      console.warn("[powersync] upload failed", status.uploadError);
    }
  }, [status.uploadError]);

  // Offline comes before any upload error: a write made with no connection
  // has not failed, it is waiting.
  const pill = syncPill({ online, connected, uploadFailed, pending });
  if (!pill) return null;

  return (
    <View style={styles.pill}>
      <Icon name={pill.icon} size={13} color={colors.fgTertiary} />
      <Text style={styles.label}>{pill.label}</Text>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    pill: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingHorizontal: 10,
      height: 28,
      borderRadius: radius.pill,
      backgroundColor: colors.bgSunken,
    },
    label: {
      fontSize: 12,
      fontWeight: "500",
      color: colors.fgTertiary,
    },
  });
}
