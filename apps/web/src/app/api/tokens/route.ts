import { NextResponse } from "next/server";
import { z } from "zod";
import { API_TOKEN_SCOPES, generateApiToken, type ApiTokenRow } from "@/lib/auth/api-token";
import { requireUser } from "@/lib/auth";
import { requirePlan } from "@/lib/billing/access";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { createServiceClient } from "@/lib/supabase/server";

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  expires_in_days: z.number().int().min(1).max(365).optional(),
});

type TokenRowWithKind = ApiTokenRow & { kind?: string | null; client_id?: string | null };

function serializeToken(row: TokenRowWithKind) {
  return {
    id: row.id,
    name: row.name,
    token_prefix: row.token_prefix,
    scopes: row.scopes,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
    expires_at: row.expires_at ?? null,
    kind: row.kind ?? "pat",
    client_id: row.client_id ?? null,
  };
}

/**
 * GET /api/tokens — list active personal access tokens (prefix only).
 * POST /api/tokens — create a token; full secret returned once.
 */
export const GET = withApiTiming(async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;

  const supabase = createServiceClient();
  const now = new Date().toISOString();
  const [{ data, error }, { data: grants, error: grantsError }] = await Promise.all([
    supabase
      .from("api_tokens")
      .select("id, name, token_prefix, scopes, last_used_at, created_at, revoked_at, expires_at, kind, client_id")
      .eq("user_id", user!.id)
      .is("revoked_at", null)
      .order("created_at", { ascending: false }),
    // A connected app keeps access through its refresh token long after its
    // hourly access token lapses, so it must stay listed (and revocable).
    supabase
      .from("oauth_refresh_tokens")
      .select("client_id")
      .eq("user_id", user!.id)
      .is("revoked_at", null)
      .gt("expires_at", now),
  ]);

  if (error || grantsError) {
    return NextResponse.json({ error: (error ?? grantsError)!.message }, { status: 500 });
  }

  const liveClients = new Set((grants ?? []).map((grant) => grant.client_id as string));
  const listedClients = new Set<string>();
  const tokens = ((data ?? []) as TokenRowWithKind[]).filter((row) => {
    const live = !row.expires_at || row.expires_at > now;
    if (row.kind !== "oauth" || !row.client_id) return live;
    // One row per connected app: the newest access token stands for the grant.
    if (listedClients.has(row.client_id)) return false;
    if (!live && !liveClients.has(row.client_id)) return false;
    listedClients.add(row.client_id);
    return true;
  });

  return NextResponse.json({ tokens: tokens.map(serializeToken) });
}, "GET /api/tokens");

export const POST = withApiTiming(async function POST(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;
  const upgrade = await requirePlan(user!.id, "pro", "MCP access");
  if (upgrade) return upgrade;

  let body: z.infer<typeof createSchema>;
  try {
    body = createSchema.parse(await request.json());
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof z.ZodError ? e.errors[0]?.message : "Invalid body" },
      { status: 400 },
    );
  }

  const { token, prefix, hash } = generateApiToken();
  const expiresAt = body.expires_in_days
    ? new Date(Date.now() + body.expires_in_days * 24 * 60 * 60 * 1000).toISOString()
    : null;
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("api_tokens")
    .insert({
      user_id: user!.id,
      name: body.name,
      token_prefix: prefix,
      token_hash: hash,
      scopes: [...API_TOKEN_SCOPES],
      expires_at: expiresAt,
    })
    .select("id, name, token_prefix, scopes, last_used_at, created_at, revoked_at, expires_at, kind, client_id")
    .single();

  if (error || !data) {
    return NextResponse.json({ error: error?.message ?? "Could not create token" }, { status: 500 });
  }

  return NextResponse.json(
    {
      token,
      ...serializeToken(data as TokenRowWithKind),
    },
    { status: 201 },
  );
}, "POST /api/tokens");
