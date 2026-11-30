import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { markRead } from "@/lib/community/notifications";

const schema = z.union([
  z.object({ ids: z.array(z.string().uuid()).min(1).max(200) }),
  z.object({ all: z.literal(true) }),
]);

/** Mark notifications read: `{ ids }` or `{ all: true }`. */
export const POST = withApiTiming(async function POST(request: Request) {
  const { user, supabase, response } = await requireUser();
  if (response) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  await markRead(supabase, user!.id, "all" in parsed.data ? "all" : parsed.data.ids);
  return NextResponse.json({ ok: true });
}, "POST /api/notifications/read");
