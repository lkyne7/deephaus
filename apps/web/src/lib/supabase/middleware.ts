import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAuthNetworkError, shouldClearStaleSession } from "@/lib/auth-errors";

function clearSupabaseAuthCookies(request: NextRequest, response: NextResponse) {
  for (const { name } of request.cookies.getAll()) {
    if (name.startsWith("sb-")) {
      response.cookies.delete(name);
    }
  }
}

/**
 * Keeps the sign-in cookies current for a page request, and says whether the
 * request carries a valid sign-in.
 *
 * The token is checked here by its signature, with the project's public key
 * (fetched once and kept), not by asking the auth server: that was a round
 * trip on every page, prefetch and in-app navigation, before the page's own
 * check made a second one. A token that has run out is still renewed here.
 * This only decides which cookies to keep; the signed-in layout and every API
 * route still confirm the session with the auth server before showing or
 * changing anything.
 */
export async function updateSession(
  request: NextRequest,
): Promise<{ response: NextResponse; signedIn: boolean }> {
  let supabaseResponse = NextResponse.next({ request });
  let signedIn = false;

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: Record<string, unknown> }[]) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  try {
    const { data, error } = await supabase.auth.getClaims();
    signedIn = !error && typeof data?.claims?.sub === "string";

    // Stale or revoked refresh tokens leave orphan auth cookies that spam errors
    // locally. Only clear cookies when auth explicitly rejected the session —
    // never on network outages, which would log users out during blips and add
    // another slow Supabase round-trip via signOut().
    if (shouldClearStaleSession(error)) {
      clearSupabaseAuthCookies(request, supabaseResponse);
    } else if (error && isAuthNetworkError(error)) {
      console.warn("[auth middleware] Supabase unreachable; keeping existing session cookies");
    }
  } catch (err) {
    if (isAuthNetworkError(err as { message?: string })) {
      console.warn("[auth middleware] Supabase unreachable; skipping session refresh");
    } else {
      console.error("[auth middleware]", err);
    }
  }

  return { response: supabaseResponse, signedIn };
}
