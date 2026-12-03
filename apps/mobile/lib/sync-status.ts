/**
 * How sync is going, as the app should describe it. PowerSync tries to upload
 * every local write whether or not there is a connection, and keeps the last
 * upload error until an upload succeeds, so its error flag alone reads every
 * offline grade as a failure.
 */

/** No network, or the sync stream is down: writes wait, nothing has failed. */
export function isSyncOffline(input: { online: boolean; connected: boolean }): boolean {
  return !input.online || !input.connected;
}

/**
 * An upload that failed with a connection, which is the only kind worth
 * showing or reporting. `errorSeenOffline` is the error object that was current
 * while offline: it stays set for a moment after reconnecting, until the retry.
 */
export function uploadFailedOnline(input: {
  online: boolean;
  connected: boolean;
  uploadError: unknown;
  errorSeenOffline?: unknown;
}): boolean {
  if (!input.uploadError || isSyncOffline(input)) return false;
  return input.uploadError !== input.errorSeenOffline;
}

export type SyncPill = {
  label: string;
  icon: "warning" | "refresh" | "cloudOffline";
};

/** What Home's sync pill says; null when everything is synced. */
export function syncPill(input: {
  online: boolean;
  connected: boolean;
  uploadFailed: boolean;
  pending: number;
}): SyncPill | null {
  const { pending } = input;
  if (isSyncOffline(input)) {
    return {
      label: pending > 0 ? `Offline · ${pending} pending` : "Offline",
      icon: "cloudOffline",
    };
  }
  if (pending === 0) return null;
  if (input.uploadFailed) return { label: `Sync failed · ${pending} pending`, icon: "warning" };
  return { label: `Syncing ${pending}…`, icon: "refresh" };
}

/** How long an expired token may stay expired online before asking to sign in. */
export const REAUTH_GRACE_MS = 45_000;

/**
 * Whether to ask the user to sign in again. Never offline: a sign-in can't
 * work there, and an expired token renews by itself on reconnect. Online, a
 * session with no token needs it now; an expired one only once it has stayed
 * expired for the grace period, counted from the later of the expiry and the
 * reconnect, so the renewal gets its chance first.
 */
export function needsSignIn(input: {
  online: boolean;
  accessToken: string | null | undefined;
  expiresAtMs: number;
  onlineSinceMs: number;
  now: number;
}): boolean {
  if (!input.online) return false;
  if (!input.accessToken) return true;
  if (input.expiresAtMs > input.now) return false;
  return input.now - Math.max(input.expiresAtMs, input.onlineSinceMs) >= REAUTH_GRACE_MS;
}

/** When `needsSignIn` could next turn true, for a timer; null when it can't or already is. */
export function signInDueAt(input: {
  online: boolean;
  accessToken: string | null | undefined;
  expiresAtMs: number;
  onlineSinceMs: number;
  now: number;
}): number | null {
  if (!input.online || !input.accessToken) return null;
  const due = Math.max(input.expiresAtMs, input.onlineSinceMs) + REAUTH_GRACE_MS;
  return due > input.now ? due : null;
}
