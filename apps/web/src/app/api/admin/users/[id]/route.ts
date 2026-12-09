import { after, NextResponse } from "next/server";
import { processAccountDeletionFor } from "@/lib/account/deletion";
import { auditUnavailable, isUuid, recordAdminAction, requireAdmin } from "@/lib/admin/access";
import type { AdminUser, AdminUserDetail } from "@/lib/admin/client";
import { loadBillingStatus } from "@/lib/billing/server";

type RouteContext = { params: Promise<{ id: string }> };

/** What deleting an account needs from admin_search_users. */
type AdminUserRow = Pick<AdminUser, "id" | "email" | "plan" | "is_admin">;

/** How far back to look for the apps an account studies in. */
const SURFACE_DAYS = 90;

/**
 *   GET /api/admin/users/{id}
 *
 * One account: who it is, how it signs in, its plan and AI usage, its study
 * settings and what it has published. Study statistics load separately, from
 * /api/admin/users/{id}/stats.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const now = new Date();
  const surfacesSince = new Date(now.getTime() - SURFACE_DAYS * 24 * 60 * 60 * 1000);
  const [found, signIn, billing, settings, surfaces, exams, added, publications] = await Promise.all([
    service.rpc("admin_list_users", { p_query: id, p_limit: 1 }),
    service.auth.admin.getUserById(id),
    loadBillingStatus(id, now).catch(() => null),
    service
      .from("user_study_settings")
      .select("timezone, new_cards_per_day, desired_retention")
      .eq("user_id", id)
      .maybeSingle(),
    service
      .from("review_logs")
      .select("surface")
      .eq("user_id", id)
      .not("surface", "is", null)
      .neq("surface", "import")
      .gte("review", surfacesSince.toISOString())
      .order("review", { ascending: false })
      .limit(1000),
    service
      .from("exams")
      .select("id", { count: "exact", head: true })
      .eq("user_id", id)
      .is("archived_at", null)
      .gte("exam_at", now.toISOString()),
    service.from("deck_subscriptions").select("id", { count: "exact", head: true }).eq("subscriber_id", id),
    service
      .from("deck_publications")
      .select("id, title, visibility, card_count, subscriber_count, verified_at")
      .eq("publisher_id", id)
      .order("subscriber_count", { ascending: false }),
  ]);
  if (
    found.error || !billing || settings.error || surfaces.error || exams.error || added.error || publications.error
  ) {
    return NextResponse.json({ error: "Could not load this account" }, { status: 503 });
  }
  const row = (found.data as Array<AdminUser & { total_count: number }> | null)?.[0];
  if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const { total_count: _total, ...user } = row;

  // The sign-in service can be briefly unavailable; the rest is still worth showing.
  const auth = signIn.error ? null : signIn.data.user;
  const providers: unknown = auth?.app_metadata?.providers;

  const detail: AdminUserDetail = {
    user,
    sign_in: {
      methods: auth ? (Array.isArray(providers) ? providers.filter((p) => typeof p === "string") : []) : null,
      email_confirmed: auth ? Boolean(auth.email_confirmed_at) : null,
    },
    study: {
      timezone: settings.data?.timezone ?? null,
      new_cards_per_day: settings.data?.new_cards_per_day ?? null,
      desired_retention: settings.data?.desired_retention ?? null,
      surfaces: [...new Set((surfaces.data ?? []).map((log) => log.surface as string))],
      upcoming_exams: exams.count ?? 0,
      community_decks: added.count ?? 0,
    },
    billing: {
      plan: billing.plan,
      status: billing.status,
      source: billing.source,
      will_renew: billing.willRenew,
      expires_at: billing.expiresAt,
      sandbox: billing.environment === "sandbox",
      ai_percent_used: billing.usage.percentUsed,
      ai_resets_at: billing.usage.resetsAt,
    },
    publications: publications.data ?? [],
  };
  return NextResponse.json(detail);
}

/**
 *   DELETE /api/admin/users/{id}
 *   { confirm_email, acknowledge_subscription_cancellation? }
 *
 * Deletes an account the same way the person would from Settings: queued,
 * files removed from storage, then the sign-in. The admin types the account's
 * email to confirm. Admin accounts and your own can't be deleted here.
 */
export async function DELETE(request: Request, context: RouteContext) {
  const { user: admin, service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (id === admin.id) {
    return NextResponse.json(
      { error: "Delete your own account from Settings instead." },
      { status: 400 },
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    confirm_email?: unknown;
    acknowledge_subscription_cancellation?: unknown;
  };

  const { data: rows, error: lookupError } = await service.rpc("admin_search_users", {
    p_query: id,
    p_limit: 1,
  });
  if (lookupError) return NextResponse.json({ error: "Could not load this account" }, { status: 503 });
  const target = (rows as AdminUserRow[] | null)?.[0];
  if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (target.is_admin) {
    return NextResponse.json(
      { error: "This account has the admin role. Remove the role in the database first." },
      { status: 409 },
    );
  }

  const typed = typeof body.confirm_email === "string" ? body.confirm_email.trim().toLowerCase() : "";
  if (!target.email || typed !== target.email.toLowerCase()) {
    return NextResponse.json(
      { error: "Type the account's email exactly to confirm.", code: "CONFIRMATION_MISMATCH" },
      { status: 400 },
    );
  }

  const { data: billing, error: billingError } = await service
    .from("billing_accounts")
    .select("status, will_renew, expires_at, source")
    .eq("user_id", id)
    .maybeSingle();
  if (billingError) {
    return NextResponse.json({ error: "Could not check this account's subscription. Please retry." }, { status: 503 });
  }
  const paidAccessActive =
    billing &&
    ["trialing", "active", "grace_period", "billing_issue"].includes(billing.status) &&
    (!billing.expires_at || new Date(billing.expires_at).getTime() > Date.now());
  if (paidAccessActive && billing.will_renew && body.acknowledge_subscription_cancellation !== true) {
    return NextResponse.json(
      {
        error: `This account has a subscription that renews (${billing.source ?? "unknown store"}). Deleting the account does not cancel it. Cancel or refund it in that store first, or confirm that you understand.`,
        code: "ACTIVE_SUBSCRIPTION_RENEWS",
      },
      { status: 409 },
    );
  }

  if (!(await recordAdminAction(service, admin.id, "delete_user", { type: "user", id }, {
    plan: target.plan,
    subscription_renewing: Boolean(paidAccessActive && billing?.will_renew),
  }))) {
    return auditUnavailable();
  }

  const queued = await service
    .from("account_deletion_requests")
    .upsert({ user_id: id }, { onConflict: "user_id", ignoreDuplicates: true });
  if (queued.error) return NextResponse.json({ error: "Could not start deletion. Please retry." }, { status: 503 });

  // As for a self-service deletion: start now, and the background worker
  // retries whatever this leaves pending.
  after(() => processAccountDeletionFor(id).then(() => undefined, () => undefined));
  return NextResponse.json({ ok: true, status: "pending" }, { status: 202 });
}
