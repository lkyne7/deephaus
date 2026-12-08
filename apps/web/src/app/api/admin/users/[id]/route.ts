import { after, NextResponse } from "next/server";
import { processAccountDeletionFor } from "@/lib/account/deletion";
import { auditUnavailable, isUuid, recordAdminAction, requireAdmin } from "@/lib/admin/access";

type RouteContext = { params: Promise<{ id: string }> };

type AdminUserRow = {
  id: string;
  email: string | null;
  created_at: string;
  last_sign_in_at: string | null;
  username: string | null;
  full_name: string | null;
  plan: string;
  billing_status: string;
  is_admin: boolean;
  deletion_status: string | null;
};

/**
 *   GET /api/admin/users/{id}
 *
 * One account: who it is, its plan, how many decks it has and what it has
 * published to Community.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { service, response } = await requireAdmin();
  if (response) return response;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [found, decks, publications, billing] = await Promise.all([
    service.rpc("admin_search_users", { p_query: id, p_limit: 1 }),
    service.from("projects").select("id", { count: "exact", head: true }).eq("user_id", id),
    service
      .from("deck_publications")
      .select("id, title, visibility, card_count, subscriber_count, verified_at")
      .eq("publisher_id", id)
      .order("subscriber_count", { ascending: false }),
    service
      .from("billing_accounts")
      .select("plan, status, source, will_renew, expires_at")
      .eq("user_id", id)
      .maybeSingle(),
  ]);
  if (found.error || decks.error || publications.error || billing.error) {
    return NextResponse.json({ error: "Could not load this account" }, { status: 503 });
  }
  const user = (found.data as AdminUserRow[] | null)?.[0];
  if (!user) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    user,
    deck_count: decks.count ?? 0,
    publications: publications.data ?? [],
    billing: billing.data,
  });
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
