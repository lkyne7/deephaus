"use client";
import { useStatus } from "@powersync/react";
import { useOnline } from "@/lib/offline/use-online";

// PowerSync tries to upload every local write whether or not there is a
// connection, and keeps the last upload error until an upload succeeds, so its
// error flag alone reads every offline grade as a failure. The error from an
// offline attempt is remembered here, so the moment after reconnecting is not
// taken for a failure either. Kept at module scope: the reporter is always
// mounted and sees every offline error, while Settings may open later.
let errorSeenOffline: unknown;

/**
 * Sync as the app should describe it: offline when there is no network or no
 * sync stream, and an upload failure only when one happened with a connection.
 * Must render under the PowerSync provider.
 */
export function useSyncHealth() {
  const status = useStatus();
  const online = useOnline();
  const offline = !online || !status.connected;
  const uploadError = status.dataFlowStatus.uploadError;
  if (offline && uploadError) errorSeenOffline = uploadError;
  const uploadFailed = !!uploadError && !offline && uploadError !== errorSeenOffline;
  return { status, online, offline, uploadFailed };
}
