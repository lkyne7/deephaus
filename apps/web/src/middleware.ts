import { NextResponse, type NextRequest } from "next/server";
import { CONSENT_REGION_COOKIE, countryNeedsConsent } from "@/lib/consent";
import { REQUEST_PATH_HEADER } from "@/lib/auth-next";
import { logPerf } from "@/lib/perf/logger";
import { settingsRedirectFromQuery } from "@/lib/settings/tabs";
import { updateSession } from "@/lib/supabase/middleware";

export async function middleware(request: NextRequest) {
  const settingsTarget = settingsRedirectFromQuery(request.nextUrl.searchParams);
  if (settingsTarget) return NextResponse.redirect(new URL(settingsTarget, request.nextUrl));

  // A layout can't see the address it renders for; the signed-in one needs it
  // to bring a signed-out visitor back after they sign in.
  request.headers.set(REQUEST_PATH_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);

  const start = performance.now();
  const session = await updateSession(request);
  let response = session.response;
  // Someone signed in who types the address, opens a bookmark or follows a
  // link from another site goes straight to the app, without the landing page
  // being rendered (and their sign-in looked up) just to send them on. Links
  // inside the marketing site are same-origin and still show the page. The
  // app's layout confirms the session and sends new accounts to onboarding.
  if (
    session.signedIn &&
    request.method === "GET" &&
    request.nextUrl.pathname === "/" &&
    request.headers.get("sec-fetch-site") !== "same-origin"
  ) {
    response = NextResponse.redirect(new URL("/dashboard", request.nextUrl));
    // A sign-in renewed on this request must still reach the browser.
    for (const cookie of session.response.cookies.getAll()) response.cookies.set(cookie);
  }
  // Vercel sets the visitor's country; DEEPHAUS_CONSENT_COUNTRY stands in for
  // it locally. The cookie only says "ask for analytics consent".
  const country = request.headers.get("x-vercel-ip-country") ?? process.env.DEEPHAUS_CONSENT_COUNTRY;
  if (countryNeedsConsent(country)) {
    response.cookies.set(CONSENT_REGION_COOKIE, "1", { path: "/", maxAge: 60 * 60 * 24 * 30, sameSite: "lax" });
  } else if (country && request.cookies.has(CONSENT_REGION_COOKIE)) {
    response.cookies.delete(CONSENT_REGION_COOKIE);
  }
  logPerf({
    kind: "middleware",
    path: request.nextUrl.pathname,
    method: request.method,
    durationMs: Math.round(performance.now() - start),
    runtime: "edge",
  });
  return response;
}

export const config = {
  matcher: [
    // Skip /api: route handlers authenticate themselves via requireUser(), and
    // the browser attaches a fresh Bearer token to every API call. Running the
    // session-refresh middleware there too just doubled the Supabase auth
    // round-trip on every request.
    // PowerSync's worker imports several public JS/WASM assets in sequence.
    // Running remote auth refresh for each one adds seconds to local DB startup.
    // Workflow's own route (/.well-known/workflow/...) is called by Vercel's queue, never a signed-in page.
    // The PDF viewer's and icon font's files are public and fetched in bulk.
    "/((?!api|\\.well-known/workflow/|_next/static|_next/image|@powersync|pdfjs/|fonts/|sw\\.js|manifest\\.webmanifest|favicon\\.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
