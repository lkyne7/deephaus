import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/access";

/**
 *   GET /api/admin/actions
 *
 * The 100 most recent admin actions, newest first.
 */
export async function GET() {
  const { service, response } = await requireAdmin();
  if (response) return response;

  const { data, error } = await service
    .from("admin_actions")
    .select("id, admin_id, action, target_type, target_id, details, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return NextResponse.json({ error: "Could not load the admin log" }, { status: 503 });
  return NextResponse.json({ actions: data ?? [] });
}
