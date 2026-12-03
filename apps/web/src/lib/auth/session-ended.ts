"use client";

import { shouldClearStaleSession } from "@/lib/auth-errors";
import { createClient } from "@/lib/supabase/client";

/**
 * When the sign-in ends while the app is open (a revoked or expired refresh token,
 * or the auth cookies cleared by the middleware), every API call comes back 401
 * and pages showed "couldn't load… check your connection". This sends the person
 * to sign in instead, and back to the same page afterwards.
 *
 * Only the signed-in app turns it on (powersync-provider.tsx): a public page that
 * gets a 401 must not bounce a visitor to the sign-in page.
 */
let enabled = 0;
let checking = false;
let sent = false;

/** Turn the redirect on while the signed-in app is mounted; returns the off switch. */
export function enableSessionEndedRedirect(): () => void {
  enabled += 1;
  return () => {
    enabled = Math.max(0, enabled - 1);
  };
}

function sendToSignIn(): void {
  if (sent) return;
  const { pathname, search } = window.location;
  if (pathname === "/login" || pathname.startsWith("/login/")) return;
  sent = true;
  window.location.assign(`/login?next=${encodeURIComponent(pathname + search)}`);
}

/**
 * Call when the server answers 401. Checks the sign-in once: if it really has
 * ended, sign out on this device (queued offline work is kept for the same
 * account) and go to sign-in; if it is still good, the 401 was about something else.
 */
export function noteUnauthorizedResponse(): void {
  if (enabled === 0 || checking || sent || typeof window === "undefined") return;
  if (!navigator.onLine) return;
  checking = true;
  void (async () => {
    const supabase = createClient();
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session) {
      const { error } = await supabase.auth.getUser();
      if (!shouldClearStaleSession(error)) return;
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    }
    sendToSignIn();
  })()
    .catch(() => undefined)
    .finally(() => {
      checking = false;
    });
}
