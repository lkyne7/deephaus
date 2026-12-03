import { readJson } from "@/lib/background-tasks/api";
import { markPowerSyncServerWrite } from "@/lib/offline/db";

/** Client helper for DELETE /api/sources/:id. */
export async function deleteSourceApi(sourceId: string): Promise<void> {
  const res = await fetch(`/api/sources/${sourceId}`, {
    method: "DELETE",
    credentials: "include",
  });
  // The replica is behind this change until its next checkpoint.
  if (res.ok) markPowerSyncServerWrite();
  await readJson<{ ok?: boolean; error?: string }>(res);
}
