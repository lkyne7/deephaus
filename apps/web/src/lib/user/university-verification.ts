import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

export const CODE_TTL_MINUTES = 15;
const RESEND_COOLDOWN_MS = 60_000;
const DAILY_CODE_LIMIT = 10;
const dailyCodeKey = (userId: string) => `university-email:${userId}`;

/** A code that was sent and can still be entered. */
export type PendingUniversityVerification = {
  email: string;
  university_name: string;
  expires_in_seconds: number;
  resend_in_seconds: number;
};

/**
 * The code this person is still holding, if any, so a reload or a trip to the
 * mail app brings them back to entering it.
 */
export async function loadPendingVerification(
  service: SupabaseClient,
  userId: string,
): Promise<PendingUniversityVerification | null> {
  const { data, error } = await service
    .from("university_email_verifications")
    .select("email, university_name, sent_at, expires_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load verification: ${error.message}`);
  if (!data) return null;

  const now = Date.now();
  const expiresIn = Math.floor((new Date(data.expires_at as string).getTime() - now) / 1000);
  if (expiresIn <= 0) return null;
  const resendAt = new Date(data.sent_at as string).getTime() + RESEND_COOLDOWN_MS;
  return {
    email: data.email as string,
    university_name: data.university_name as string,
    expires_in_seconds: expiresIn,
    resend_in_seconds: Math.max(0, Math.ceil((resendAt - now) / 1000)),
  };
}

/**
 * Count one code against the person's daily allowance. It bounds guessing at
 * someone else's address, and mail sent to people who never asked for it.
 */
export async function takeDailyCode(service: SupabaseClient, userId: string): Promise<boolean> {
  const { data, error } = await service.rpc("consume_api_rate_limit", {
    p_key: dailyCodeKey(userId),
    p_limit: DAILY_CODE_LIMIT,
    p_window_seconds: 86_400,
  });
  if (error) throw new Error(`Failed to check the code limit: ${error.message}`);
  return data === true;
}

/** Give back a code that was counted but never sent. Best effort. */
export async function returnDailyCode(service: SupabaseClient, userId: string): Promise<void> {
  const { error } = await service.rpc("refund_api_rate_limit", { p_key: dailyCodeKey(userId) });
  if (error) console.error("Returning a university code failed:", error.message);
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function universityCodeEmail(code: string, universityName: string) {
  const intro = `Enter this code in Dekki to verify that you're at ${universityName}:`;
  const outro = `It expires in ${CODE_TTL_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`;
  return {
    subject: `${code} is your Dekki verification code`,
    text: `${intro}\n\n${code}\n\n${outro}`,
    html: `<div style="max-width:440px;margin:0 auto;padding:24px;font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:23px;color:#1f1e1c">
<p style="margin:0 0 16px">${escapeHtml(intro)}</p>
<p style="margin:0 0 16px;font-size:30px;line-height:38px;font-weight:600;letter-spacing:6px">${code}</p>
<p style="margin:0;color:#6b6963">${escapeHtml(outro)}</p>
</div>`,
  };
}
