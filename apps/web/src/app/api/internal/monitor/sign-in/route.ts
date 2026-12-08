import { NextResponse } from "next/server";
import { monitorConfig, monitorRequestAuthorized, monitorSignInPath } from "@/lib/monitoring/monitor-sign-in";
import { createServiceClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

const noStore = { "Cache-Control": "no-store" };

/**
 * Sign-in for the scheduled production checks (monitoring/checkly). Returns a
 * one-time /auth/callback path for MONITOR_ACCOUNT_EMAIL, and only to a caller
 * holding MONITOR_SIGN_IN_SECRET. Unconfigured or unauthorized calls get a
 * plain 404, so the route gives nothing away.
 */
export async function POST(request: Request) {
  const config = monitorConfig();
  if (!config || !monitorRequestAuthorized(request, config)) {
    return NextResponse.json({ error: "Not found." }, { status: 404, headers: noStore });
  }
  try {
    const path = await monitorSignInPath(createServiceClient().auth.admin, config.email);
    return NextResponse.json({ path }, { headers: noStore });
  } catch (error) {
    console.error("[monitor] sign-in link failed:", error);
    return NextResponse.json({ error: "Could not sign the monitor in." }, { status: 500, headers: noStore });
  }
}
