import { expect, it } from "vitest";
import {
  REAUTH_GRACE_MS,
  needsSignIn,
  signInDueAt,
  syncPill,
  uploadFailedOnline,
} from "../lib/sync-status";

const failure = new Error("Network request failed");

it("reads an offline write as waiting, never as a failed sync", () => {
  // Airplane mode, one card graded: PowerSync has set its upload error.
  const offline = { online: false, connected: false };
  const uploadFailed = uploadFailedOnline({ ...offline, uploadError: failure });
  expect(uploadFailed).toBe(false);
  expect(syncPill({ ...offline, uploadFailed, pending: 1 })).toEqual({
    label: "Offline · 1 pending",
    icon: "cloudOffline",
  });
  expect(syncPill({ ...offline, uploadFailed, pending: 0 })).toEqual({ label: "Offline", icon: "cloudOffline" });
});

it("is offline when the network is up but the sync stream is not", () => {
  const input = { online: true, connected: false };
  expect(uploadFailedOnline({ ...input, uploadError: failure })).toBe(false);
  expect(syncPill({ ...input, uploadFailed: false, pending: 3 })?.label).toBe("Offline · 3 pending");
});

it("is offline as soon as the device is, before the stream notices", () => {
  const input = { online: false, connected: true };
  expect(uploadFailedOnline({ ...input, uploadError: failure })).toBe(false);
  expect(syncPill({ ...input, uploadFailed: false, pending: 2 })?.label).toBe("Offline · 2 pending");
});

it("keeps a real upload failure visible while online", () => {
  const online = { online: true, connected: true };
  const uploadFailed = uploadFailedOnline({ ...online, uploadError: new Error("permission denied") });
  expect(uploadFailed).toBe(true);
  expect(syncPill({ ...online, uploadFailed, pending: 4 })).toEqual({
    label: "Sync failed · 4 pending",
    icon: "warning",
  });
});

it("does not call the error left from offline a failure after reconnecting", () => {
  const online = { online: true, connected: true };
  // The same error object is still set until the retry goes through.
  expect(uploadFailedOnline({ ...online, uploadError: failure, errorSeenOffline: failure })).toBe(false);
  // A new failure once back online is a real one.
  expect(uploadFailedOnline({ ...online, uploadError: new Error("again"), errorSeenOffline: failure })).toBe(true);
});

it("shows syncing while uploads drain and nothing once they have", () => {
  const online = { online: true, connected: true, uploadFailed: false };
  expect(syncPill({ ...online, pending: 5 })).toEqual({ label: "Syncing 5…", icon: "refresh" });
  expect(syncPill({ ...online, pending: 0 })).toBeNull();
  // An old error with nothing left to upload is not worth a pill.
  expect(syncPill({ ...online, uploadFailed: true, pending: 0 })).toBeNull();
});

const now = 1_800_000_000_000;
const hourAgo = now - 3_600_000;

it("never asks to sign in while offline", () => {
  // Cold start offline with a token an hour old, or no token at all.
  expect(needsSignIn({ online: false, accessToken: "t", expiresAtMs: hourAgo, onlineSinceMs: hourAgo, now })).toBe(false);
  expect(needsSignIn({ online: false, accessToken: "", expiresAtMs: 0, onlineSinceMs: hourAgo, now })).toBe(false);
});

it("does not ask while the token is valid", () => {
  expect(needsSignIn({ online: true, accessToken: "t", expiresAtMs: now + 60_000, onlineSinceMs: hourAgo, now })).toBe(false);
});

it("gives an expired token the grace period after reconnecting", () => {
  const input = { online: true, accessToken: "t", expiresAtMs: hourAgo };
  // Back online 10 s ago: the token is renewing.
  expect(needsSignIn({ ...input, onlineSinceMs: now - 10_000, now })).toBe(false);
  expect(signInDueAt({ ...input, onlineSinceMs: now - 10_000, now })).toBe(now - 10_000 + REAUTH_GRACE_MS);
  // Still expired once the grace period has passed: it really needs signing in.
  expect(needsSignIn({ ...input, onlineSinceMs: now - REAUTH_GRACE_MS, now })).toBe(true);
  expect(signInDueAt({ ...input, onlineSinceMs: now - REAUTH_GRACE_MS, now })).toBeNull();
});

it("counts the grace period from the expiry when that came later", () => {
  const input = { online: true, accessToken: "t", onlineSinceMs: hourAgo };
  expect(needsSignIn({ ...input, expiresAtMs: now - 5_000, now })).toBe(false);
  expect(needsSignIn({ ...input, expiresAtMs: now - REAUTH_GRACE_MS - 1, now })).toBe(true);
});

it("asks at once online when the session has no token", () => {
  expect(needsSignIn({ online: true, accessToken: "", expiresAtMs: 0, onlineSinceMs: now, now })).toBe(true);
  expect(signInDueAt({ online: true, accessToken: "", expiresAtMs: 0, onlineSinceMs: now, now })).toBeNull();
});
