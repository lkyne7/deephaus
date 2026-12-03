import { useEffect } from "react";
import { useQuery } from "@powersync/react";
import { useSyncHealth } from "@/hooks/use-sync-health";
import { posthog } from "@/lib/posthog";
export function SyncHealthReporter() {
  // Only an upload that failed with a connection: every offline grade sets
  // PowerSync's upload error, and that is not a failure worth reporting.
  const { uploadFailed } = useSyncHealth();
  const { data } = useQuery<{ count: number }>(
    "SELECT COUNT(*) count FROM ps_crud",
  );
  const pending = Number(data?.[0]?.count ?? 0);
  useEffect(() => {
    if (uploadFailed)
      posthog.capture("sync_upload_failed", { pending_count: pending });
  }, [uploadFailed, pending]);
  return null;
}
