"use client";
import { useEffect } from "react";
import { useQuery } from "@powersync/react";
import { analytics } from "@/lib/analytics/client";
import { useSyncHealth } from "@/lib/offline/use-sync-health";
export function SyncHealthReporter() {
  // Only an upload that failed with a connection: every change made offline
  // sets PowerSync's own error flag until it is back.
  const { uploadFailed } = useSyncHealth();
  const { data } = useQuery<{ count: number }>(
    "SELECT COUNT(*) count FROM ps_crud",
  );
  const pending = Number(data?.[0]?.count ?? 0);
  useEffect(() => {
    if (uploadFailed)
      analytics.capture("sync_upload_failed", { pending_count: pending });
  }, [uploadFailed, pending]);
  return null;
}
