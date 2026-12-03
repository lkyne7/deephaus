import { useStatus } from "@powersync/react";
import { isSyncOffline, uploadFailedOnline } from "@/lib/sync-status";
import { useOnline } from "@/lib/use-online";

// PowerSync keeps the error from an offline attempt until the next upload
// succeeds. Remember which error that was, so the moment after reconnecting is
// not a failure. Kept here rather than per component: SyncHealthReporter is
// always mounted and so sees every offline error, while Home's pill may only
// appear after the connection is back.
let errorSeenOffline: unknown;

/**
 * Sync as the app should describe it: offline when there is no network or no
 * sync stream, and an upload failure only when one happened with a connection.
 * Must render under the PowerSync provider (so only when `offlineEnabled`).
 */
export function useSyncHealth() {
  const status = useStatus();
  const online = useOnline();
  const connected = status.connected;
  const offline = isSyncOffline({ online, connected });
  if (offline && status.uploadError) errorSeenOffline = status.uploadError;
  const uploadFailed = uploadFailedOnline({
    online,
    connected,
    uploadError: status.uploadError,
    errorSeenOffline,
  });
  return { status, online, connected, offline, uploadFailed };
}
