import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

type Env = Record<string, string | undefined>;

export interface MonitorConfig {
  email: string;
  secret: string;
}

/** Shorter secrets are refused so a weak value can't open the route. */
const MIN_SECRET_LENGTH = 32;

/**
 * The uptime monitor's sign-in is on only when both its account and its secret
 * are configured. Anything else turns the route off.
 */
export function monitorConfig(env: Env = process.env): MonitorConfig | null {
  const email = env.MONITOR_ACCOUNT_EMAIL?.trim().toLowerCase();
  const secret = env.MONITOR_SIGN_IN_SECRET?.trim();
  if (!email || !email.includes("@") || !secret || secret.length < MIN_SECRET_LENGTH) return null;
  return { email, secret };
}

export function monitorRequestAuthorized(request: Request, config: MonitorConfig): boolean {
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!supplied) return false;
  const expected = Buffer.from(config.secret);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function looksMissing(error: { message?: string; status?: number } | null): boolean {
  if (!error) return false;
  return error.status === 404 || /not.?found/i.test(error.message ?? "");
}

const MONITOR_METADATA = { synthetic_monitor: true, onboarding_completed: true } as const;

/** An account made this recently by the first sign-in may still be claimed as the monitor's. */
const NEW_ACCOUNT_MS = 5 * 60_000;
/** The database's clock can run ahead of this server's, so a just-made account may look slightly in the future. */
const CLOCK_SKEW_MS = 60_000;

/**
 * A one-time sign-in link for the monitor account, made the way a magic-link
 * email would be (nothing is sent). The monitor follows it through
 * /auth/callback, so it signs in by the real route without meeting the
 * CAPTCHA. The first call makes the account (confirmed, no password) and marks
 * it as the monitor's, past onboarding. An older account that isn't marked is
 * refused, so a mistyped address can never sign anyone else in.
 */
export async function monitorSignInPath(
  admin: SupabaseClient["auth"]["admin"],
  email: string,
  clock: () => number = Date.now,
): Promise<string> {
  let result = await admin.generateLink({ type: "magiclink", email });
  if (looksMissing(result.error)) {
    const created = await admin.createUser({ email, email_confirm: true, user_metadata: { ...MONITOR_METADATA } });
    if (created.error) throw new Error(`Could not create the monitor account: ${created.error.message}`);
    result = await admin.generateLink({ type: "magiclink", email });
  }
  if (result.error) throw new Error(`Could not make a monitor sign-in link: ${result.error.message}`);
  const { user, properties } = result.data;
  if (!user || !properties?.hashed_token) throw new Error("The monitor sign-in link has no token.");

  const metadata = user.user_metadata ?? {};
  if (metadata.synthetic_monitor !== true) {
    // Read the clock after the link call, which may have just made the account.
    const age = clock() - Date.parse(user.created_at);
    if (user.last_sign_in_at || !(age > -CLOCK_SKEW_MS && age < NEW_ACCOUNT_MS)) {
      throw new Error("MONITOR_ACCOUNT_EMAIL belongs to an account that isn't the monitor's; use a dedicated address.");
    }
  }
  if (metadata.synthetic_monitor !== true || metadata.onboarding_completed !== true) {
    const updated = await admin.updateUserById(user.id, { user_metadata: { ...metadata, ...MONITOR_METADATA } });
    if (updated.error) throw new Error(`Could not mark the monitor account: ${updated.error.message}`);
  }

  const params = new URLSearchParams({
    token_hash: properties.hashed_token,
    type: properties.verification_type || "magiclink",
    next: "/dashboard",
  });
  return `/auth/callback?${params.toString()}`;
}
