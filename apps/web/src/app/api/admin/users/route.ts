import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/access";

/**
 *   GET /api/admin/users?q=
 *
 * Accounts matching an email, username or user id, newest first. With no
 * query, the newest accounts.
 */
export async function GET(request: Request) {
  const { service, response } = await requireAdmin();
  if (response) return response;

  const query = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 200);
  const { data, error } = await service.rpc("admin_search_users", { p_query: query, p_limit: 50 });
  if (error) return NextResponse.json({ error: "Could not search accounts" }, { status: 503 });
  return NextResponse.json({ users: data ?? [] });
}
