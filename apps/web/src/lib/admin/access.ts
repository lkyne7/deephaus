import "server-only";

import type { User } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createClient, createServiceClient, getRequestBearerToken } from "@/lib/supabase/server";

type Service = ReturnType<typeof createServiceClient>;

export type AdminAction =
  | "delete_user"
  | "verify_deck"
  | "unverify_deck"
  | "remove_deck"
  | "update_feedback"
  | "publish_idea"
  | "update_idea"
  | "delete_idea";

/** Whether this account holds the admin role. Read with the service role; nothing is cached. */
export async function isStaffAdmin(userId: string, service: Service = createServiceClient()): Promise<boolean> {
  const { data, error } = await service
    .from("staff_roles")
    .select("role")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) return false;
  return data?.role === "admin";
}

/**
 * The assurance level of this request's session, from its verified token:
 * "aal2" once the person has entered an authenticator code.
 */
async function sessionAssuranceLevel(): Promise<string | null> {
  try {
    const supabase = await createClient();
    const bearer = await getRequestBearerToken();
    const { data, error } = await supabase.auth.getClaims(bearer ?? undefined);
    if (error || !data) return null;
    return typeof data.claims.aal === "string" ? data.claims.aal : null;
  } catch {
    return null;
  }
}

export type AdminContext = { user: User; service: Service; response: null };
type AdminFailure = { user: null; service: null; response: NextResponse };

/**
 * For every admin route. Signed in with a session (not an API token), holds
 * the admin role, and has entered an authenticator code this session. People
 * without the role get a 404, so the routes don't announce themselves.
 */
export async function requireAdmin(): Promise<AdminContext | AdminFailure> {
  const auth = await requireUser();
  if (auth.response) return { user: null, service: null, response: auth.response };
  const user = auth.user!;
  const service = createServiceClient();
  if (!(await isStaffAdmin(user.id, service))) {
    return { user: null, service: null, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  if ((await sessionAssuranceLevel()) !== "aal2") {
    return {
      user: null,
      service: null,
      response: NextResponse.json(
        { error: "Enter your authenticator code to use admin tools.", code: "MFA_REQUIRED" },
        { status: 403 },
      ),
    };
  }
  return { user, service, response: null };
}

/**
 * Writes the audit record before the action runs. If it can't be written the
 * action doesn't run, so nothing happens off the record.
 */
export async function recordAdminAction(
  service: Service,
  adminId: string,
  action: AdminAction,
  target: { type: "user" | "deck" | "feedback" | "idea"; id: string },
  details: Record<string, unknown> = {},
): Promise<boolean> {
  const { error } = await service.from("admin_actions").insert({
    admin_id: adminId,
    action,
    target_type: target.type,
    target_id: target.id,
    details,
  });
  return !error;
}

export function auditUnavailable(): NextResponse {
  return NextResponse.json(
    { error: "Could not record this admin action, so it wasn't done. Please retry." },
    { status: 503 },
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
