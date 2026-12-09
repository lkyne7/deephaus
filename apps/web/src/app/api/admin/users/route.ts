import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/access";
import { readUserFilters, USERS_PAGE_SIZE } from "@/lib/admin/user-filters";

/**
 *   GET /api/admin/users?q=&plan=&subscription=&activity=&joined=&account=&sort=&offset=
 *
 * A page of accounts matching an email, name, username or user id and the
 * filters, and how many match in all. The options are in
 * lib/admin/user-filters.ts.
 */
export async function GET(request: Request) {
  const { service, response } = await requireAdmin();
  if (response) return response;

  const params = new URL(request.url).searchParams;
  const filters = readUserFilters(params);
  const offset = Number.parseInt(params.get("offset") ?? "0", 10);
  const { data, error } = await service.rpc("admin_list_users", {
    p_query: (params.get("q") ?? "").slice(0, 200),
    p_plan: filters.plan,
    p_subscription: filters.subscription,
    p_activity: filters.activity,
    p_joined_days: filters.joined === "all" ? null : Number(filters.joined),
    p_account: filters.account,
    p_sort: filters.sort,
    p_limit: USERS_PAGE_SIZE,
    p_offset: Number.isInteger(offset) && offset > 0 ? Math.min(offset, 1_000_000) : 0,
  });
  if (error) return NextResponse.json({ error: "Could not load accounts" }, { status: 503 });

  const rows = (data ?? []) as Array<Record<string, unknown> & { total_count: number }>;
  return NextResponse.json({
    users: rows.map(({ total_count: _total, ...user }) => user),
    total: Number(rows[0]?.total_count ?? 0),
  });
}
