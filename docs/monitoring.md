# Production monitoring

Four layers, each catching what the others miss:

| Layer | Catches | Where |
| --- | --- | --- |
| PostHog error tracking | Crashes real people hit, on every platform | PostHog → Error tracking |
| Checkly | The site or a main page being down, even with nobody using it | checklyhq.com, config in `monitoring/checkly` |
| Launch checks + staging journeys | Bugs before they ship | GitHub Actions |
| Daily Claude summary | What's new or worse each morning, and the likely PR | Claude app → Scheduled → Dekki daily error summary |

## Error tracking (PostHog)

Every surface reports to the same PostHog project; the `surface` / `platform` property says where an error came from.

| Surface | What's reported | Code |
| --- | --- | --- |
| Web (browser) | Unhandled errors and rejections, with session replay | `apps/web/instrumentation-client.ts` |
| Web (server) | Errors escaping pages, actions and API routes | `apps/web/src/instrumentation.ts`, `lib/posthog-server.ts` |
| Phone | Error-boundary errors, plus uncaught JS errors and rejections | `apps/mobile/lib/posthog.ts` |
| Desktop | Main-process exceptions, crashed pages and helper processes | `apps/desktop/src/main/crash-reporting.ts` |
| Workers | Crashes (then exit 1 so Render restarts) and jobs that fail for good | `apps/*-worker/src/crash-reporting.ts` |

Not yet covered: native iOS crashes (check TestFlight / Xcode Organizer → Crashes; PostHog can take them once
`@posthog/react-native-plugin` is added in a native build) and phone/desktop source maps.

**Alerts.** In PostHog → Error tracking → Alerts, add "Issue spiking" and "Issue reopened" alerts to Slack or
email. While the app is small, "Issue created" is worth having too.

**Reaching the new code:** the phone change ships with the next build; the desktop change with the next desktop
release; worker reporting once `POSTHOG_KEY` (in `render.yaml`) is on each Render worker and they're redeployed.

## Scheduled checks (Checkly)

`monitoring/checkly/__checks__/production.check.ts` defines:

- **Health: database + workers**: `/api/health` every minute (503 when the database or a worker heartbeat is down).
- **Home page** and **Sign-in page**: every 5 minutes.
- **Journey: sign in + main pages**: every 10 minutes a real browser signs in as the monitor account and opens
  Dashboard, Decks, Review, Cards, Create and Insights, failing on an error screen or an uncaught page error. It
  only reads. Its PostHog requests are blocked, so it never shows up in analytics.

All run from us-east-1 and eu-west-2 and retry once from the other region before alerting.

### Monitor sign-in

Production sign-in has a Turnstile CAPTCHA, which blocks automated browsers. The journey gets a one-time
sign-in link from `POST /api/internal/monitor/sign-in` instead and follows it through `/auth/callback`, the
same route a magic-link email uses. The route:

- is off (plain 404) unless `MONITOR_ACCOUNT_EMAIL` and `MONITOR_SIGN_IN_SECRET` (32+ characters) are set;
- answers only a request with `Authorization: Bearer <MONITOR_SIGN_IN_SECRET>`;
- signs in only the one monitor account. The first call creates it (confirmed, no password, past onboarding,
  marked `synthetic_monitor`). An existing account without that mark is refused, so a mistyped address can't
  sign anyone else in.

Use an address you own that nobody uses, e.g. `monitor@dekki.ai`.

### One-time setup

1. Generate a secret once and keep it in your password manager: `openssl rand -hex 32`.
2. Add both variables to Vercel production, then redeploy:
   ```bash
   vercel env add MONITOR_ACCOUNT_EMAIL production
   vercel env add MONITOR_SIGN_IN_SECRET production
   ```
3. Sign up at checklyhq.com, then log the CLI in: `npx checkly login`.
4. Store the secret in Checkly: `npx checkly env add MONITOR_SIGN_IN_SECRET --secret` (from `monitoring/checkly`).
5. Try everything once, then deploy (set at least one alert destination):
   ```bash
   pnpm monitor:test
   CHECKLY_ALERT_EMAIL=you@example.com pnpm monitor:deploy
   ```
   `CHECKLY_SLACK_WEBHOOK_URL` adds a Slack alert. Set the same variables on every later deploy, or the alert
   channels are removed.

`MONITOR_BASE_URL` points everything elsewhere (default `https://www.deephaus.ai`; switch it with the Dekki
cutover).

### Running the journey locally

```bash
MONITOR_ACCOUNT_EMAIL=monitor-staging@dekki.ai MONITOR_SIGN_IN_SECRET=<secret> DEV_WEB_PORT=3007 pnpm dev:web
MONITOR_BASE_URL=http://localhost:3007 MONITOR_SIGN_IN_SECRET=<secret> PW_CHANNEL=chrome pnpm monitor:journey
```

## Before release (GitHub Actions)

- **Launch checks** run on every pull request and push to main (type checks, lint, unit tests, `test:launch`).
- **Staging web journeys** (`e2e/web`) run nightly at 06:00 UTC and on demand, against hosted staging
  (`deephaus-staging.vercel.app`) signed in as the two `launch:seed` fixture accounts. The GitHub `staging`
  environment holds:
  - variables (set 2026-12-08): `STAGING_WEB_URL`, `STAGING_SUPABASE_URL`, `E2E_DECK_ID`, `E2E_DECK_NAME`,
    `E2E_OTHER_CARD_ID`;
  - secrets, from `.env.launch-fixtures.local` and `.env.launch-staging.local`: `E2E_EMAIL`, `E2E_PASSWORD`,
    `E2E_OTHER_EMAIL`, `E2E_OTHER_PASSWORD`, `STAGING_SUPABASE_ANON_KEY`. Set them from the main checkout:
    ```bash
    for k in E2E_EMAIL E2E_PASSWORD E2E_OTHER_EMAIL E2E_OTHER_PASSWORD; do grep "^$k=" .env.launch-fixtures.local | cut -d= -f2- | tr -d '"' | gh secret set "$k" --env staging; done
    grep '^NEXT_PUBLIC_SUPABASE_ANON_KEY=' .env.launch-staging.local | cut -d= -f2- | tr -d '"' | gh secret set STAGING_SUPABASE_ANON_KEY --env staging
    ```

  The workflow runs two clients. `powersync` uses `STAGING_WEB_URL`. `network-only` needs a second staging site
  built with sync off (`STAGING_NETWORK_WEB_URL`); hosted staging has none, so that client is skipped with a
  warning. Staging's Supabase CAPTCHA is off and its Turnstile site key is Cloudflare's always-pass test key
  (`1x00000000000000000000AA`), so these password sign-ins work. Production keeps the real key.

## Daily Claude summary

A scheduled task in the Claude desktop app (8:00 local, while the app is open) reads PostHog error tracking,
Vercel runtime errors, `/api/health`, the day's merged PRs and Checkly results, then writes a short verdict with
the likely cause and one suggested next step. It only reads. It needs the PostHog connector signed in.
