import { useQuery } from "@powersync/react";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/ui/icon";
import { useSyncHealth } from "@/hooks/use-sync-health";
import { offlineEnabled } from "@/lib/powersync";
import { syncPill } from "@/lib/sync-status";
import { radius } from "@/lib/theme";
import type { ThemeColors } from "@/lib/theme";
import { useTheme } from "@/lib/theme-context";

/** How long the sync stream may take to connect before the pill says Offline. */
const CONNECT_GRACE_MS = 4_000;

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

  // The sync stream takes a moment to connect when the app opens or the
  // network comes back. With a network, that moment is not "Offline".
  const connecting = online && !connected;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    setWaited(false);
    if (!connecting) return;
    const timer = setTimeout(() => setWaited(true), CONNECT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [connecting]);

  // Offline comes before any upload error: a write made with no connection
  // has not failed, it is waiting.
  const pill = syncPill({
    online,
    connected: connected || (connecting && !waited),
    uploadFailed,
    pending,
  });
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
