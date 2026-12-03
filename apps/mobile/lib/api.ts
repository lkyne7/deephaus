import { createDeepHausClient } from "@deephaus/api-client";
import { loadStoredSession } from "./auth-session";
import { API_BASE_URL } from "./config";
import { markPowerSyncServerWrite } from "./powersync";

/** The signed-in session's access token while it's still valid, else null. */
export async function getAccessToken(): Promise<string | null> {
  const session = await loadStoredSession();
  return session && (session.expires_at ?? 0) * 1000 > Date.now() ? session.access_token : null;
}

export const api = createDeepHausClient({
  baseUrl: API_BASE_URL,
  getAccessToken,
  // Every successful server mutation (deck rename/delete, exam changes,
  // profile settings, ...) invalidates the local replica until the next sync
  // checkpoint; otherwise a follow-up local write could run on stale rows.
  onMutationSuccess: markPowerSyncServerWrite,
});
