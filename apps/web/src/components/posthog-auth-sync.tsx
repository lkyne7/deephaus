"use client";

import { useEffect } from "react";
import { analytics, analyticsEnabled, loadAnalytics } from "@/lib/analytics/client";
import { analyticsContext, analyticsPlatform } from "@/lib/analytics/platform";
import { analyticsStorageAllowed, CONSENT_CHANGED_EVENT } from "@/lib/consent";

/**
 * Keeps the PostHog person in sync with the Supabase session: identifies the
 * signed-in user (stable Supabase user id as the distinct id) and resets the
 * device back to anonymous on sign-out.
 *
 * This is on every page, so it waits for PostHog to load (after the page is
 * up) and only then loads the Supabase client, which the landing and legal
 * pages have no other use for.
 */
export function PostHogAuthSync() {
  useEffect(() => {
    if (!analyticsEnabled) return;
    let active = true;
    let cleanup = () => {};
    void (async () => {
      if (!(await loadAnalytics()) || !active) return;
      const { createClient } = await import("@/lib/supabase/client");
      if (!active) return;
      const supabase = createClient();
      let currentUser: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null = null;
      const identify = () => {
        const user = currentUser;
        // Without analytics consent (EU/UK), events stay anonymous.
        if (!user || !analyticsStorageAllowed()) return;
        analytics.identify(
          user.id,
          {
            email: user.email,
            name:
              (user.user_metadata?.full_name as string | undefined) ??
              (user.user_metadata?.name as string | undefined),
          },
          // First surface seen since this shipped; not the signup surface for
          // accounts that already existed.
          { first_platform: analyticsPlatform() },
        );
      };
      window.addEventListener(CONSENT_CHANGED_EVENT, identify);
      const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
        const user = session?.user;
        currentUser = user ?? null;
        if (user) {
          // Supabase re-emits SIGNED_IN on every session restore, so sign-in
          // events are captured in the auth form instead; identify is idempotent.
          identify();
        } else if (event === "SIGNED_OUT") {
          analytics.capture("user_signed_out");
          analytics.reset();
          analytics.register(analyticsContext());
        }
      });
      cleanup = () => {
        window.removeEventListener(CONSENT_CHANGED_EVENT, identify);
        listener.subscription.unsubscribe();
      };
    })();
    return () => {
      active = false;
      cleanup();
    };
  }, []);

  return null;
}
