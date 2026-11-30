import { isAuthRetryableFetchError } from "@supabase/supabase-js";

type SignOutAuth = {
  signOut(options?: {
    scope?: "global" | "local" | "others";
  }): Promise<{ error: Error | null }>;
};

/**
 * Sign out on the server, or on this device alone when the server can't be
 * reached. Offline, auth-js returns the network error even for
 * `scope: "local"` (it still calls /logout first) and keeps the stored
 * session, so the user could neither sign out nor discard unsynced changes.
 * Removing the stored session first gives auth-js nothing to revoke: the local
 * sign-out then clears its state and emits SIGNED_OUT without a request. The
 * server session simply lapses when its refresh token expires.
 */
export async function signOutOrForgetSession(
  auth: SignOutAuth,
  removeStoredSession: () => Promise<void>,
): Promise<{ error: Error | null; offline: boolean }> {
  const { error } = await auth.signOut();
  if (!error) return { error: null, offline: false };
  if (!isAuthRetryableFetchError(error)) return { error, offline: false };
  await removeStoredSession();
  const local = await auth.signOut({ scope: "local" });
  return { error: local.error, offline: true };
}
