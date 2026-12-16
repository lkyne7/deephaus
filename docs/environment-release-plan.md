# Environment setup and release plan

## Target

- Development: local web/API on 3000 and a staging-identity Expo app, using the existing isolated staging Supabase and PowerSync services. Test accounts only. This deliberately shares staging data; freeze development writes while validating a release.
- Staging: hosted `deephaus-staging.vercel.app`, isolated Supabase `cktvxmclcxtymkozciaw`, Launch Staging PowerSync, sandbox billing, and staging workers.
- Production: `www.deephaus.ai`, Supabase `rdfijwmxlyvykcnxfurd`, production PowerSync and Render workers, real billing.

## Development commands

`pnpm dev:web`, `pnpm dev:mobile`, `pnpm mobile:ios`, `pnpm dev:anki`, and `pnpm dev:extraction` load the ignored `.env.launch-staging.local`. Web/API runs on 3000. The existing `launch:*` acceptance runners retain ports 3100/3101 and separate build directories.

The development wrapper drops inherited application credentials, suppresses legacy dotenv fallback, enforces the staging project, and supplies only public values to Expo. AI generation uses mock mode unless a key is explicitly configured in the staging file. Production secrets in old ignored environment files are not used by these commands. Direct `next dev` or `expo start` bypasses these wrappers; use the package scripts.

The staging iOS native scheme is required for native builds. Existing production-app sessions are not migrated into staging. Use staging test accounts.

For another checkout, use `config/development.env.example` as the template for the ignored staging file; never overwrite an existing configured file. Run `pnpm install` and `pnpm --filter './packages/**' -r build` before starting development. Rebuild shared packages after changes to their compiled exports.

## Release sequence

1. Capture existing work on `codex/release-environment-setup` and audit files before publishing.
2. Run launch regression tests, web/mobile/worker checks, and a staging production build.
3. Deploy the exact release commit to hosted staging. Validate auth, authenticated study/sync, jobs, and billing paths relevant to the release. Check worker credentials and continuous polling.
4. Refresh the live database ledger. Prepare only the four reviewed launch migrations. Do not blindly push the historical migration directory, merge the Supabase branch, or rewrite the production ledger.
5. Release compatible database, API, and workers in order, recording commit and deployment IDs. Existing installed mobile apps must remain compatible. A TestFlight/App Store release is separate.
6. Configure repeatable release automation only after the initial validated rollout.

The staging build contains staging public configuration: never promote that artifact to the production project. Build the same reviewed commit with production configuration.

## Gates recorded before production rollout

- Live read-only inspection on September 16 confirmed production still lacks the four launch migrations. Staging has them. Historical ledger drift remains.
- Supabase staging database is healthy, but branch orchestration still reports `MIGRATIONS_FAILED` from historical replay; it is not a clean branch promotion path.
- Hosted Google sign-in has a documented invalid client-secret issue. Recheck before declaring auth validated.
- Verify separately hosted staging workers and production worker rollout.
- TestFlight signing and fresh Apple sandbox lifecycle validation are separate mobile release gates.
- Both live Render workers now have Auto-Deploy set to Off, verified after saving. The repository Blueprint preserves that setting. Vercel Git deployments are disabled in the new root and web configurations; the release branch is not yet published. Existing Vercel preview settings still share production values, so do not create production-project previews.

The production rollout and verification are recorded below. Mobile/App Store certification remains separate.

## September 16 implementation status

- Current work was captured in commit `09f10e5`; development isolation and the offline navigation fix are in `e890ba0`. The refreshed migration audit and staging Blueprint are in `70e2f42`.
- The normal web development server was started on 3000. Its staging credential passed a read-only API check; unauthenticated local and hosted APIs return 401. Expo config resolves DeepHaus Staging, its separate bundle identifier, staging Supabase, and the local API, without server secrets.
- 101 launch tests, 234 web tests, 6 extraction-worker tests, and 37 local-database tests passed. Web, mobile, both workers, and browser tests passed TypeScript checks. Web lint has 0 errors and 7 existing warnings.
- Hosted staging was rebuilt and deployed from the reviewed source snapshot. A failed cold offline navigation exposed a split between the `pages` and `others` caches; document navigation now reads the same HTML cache used by prefetching.
- `render.staging.yaml` prepares two separately named workers with staging Supabase/API targets, manual deploys, and independently supplied secrets. It has not provisioned services. Matching the current 2 GB plans and 20 GB disks would cost approximately US$60/month before usage/taxes; approval is pending.
- GitHub rejected the branch push because the CLI OAuth login lacks `workflow` scope. Run `gh auth refresh -h github.com -s workflow`, then retry `git push -u origin codex/release-environment-setup`. No workflow files were stripped to bypass the permission requirement.
- The four launch migration files still exactly match staging and are absent from production. The reviewed bundle was regenerated in ignored `test-results/release`; no production SQL was applied.

The generic `pnpm supabase:push` shortcut now fails closed because replaying the historical directory could alter production data. Explicit production linking/auth commands remain administrative tools; development needs neither.

Validation continued on September 16:

- All four network-only browser journeys passed against the isolated local staging API: account switching, browser-process crash recovery, reopening unsaved drafts, and ordered slow saves.
- Live staging SQL acceptance passed and rolled back its fixtures. A separate extraction-worker process removed 10 test storage objects, recovered an expired deletion lease, rejected late uploads, deleted the disposable auth account, and rejected its old credentials. An earlier attempt hit a transient DNS failure; its unused disposable account was cleaned up.
- Staging security advisors reported informational server-only tables with RLS and no client policies, three intentionally callable review RPCs for further release review, and disabled leaked-password protection. See [Supabase advisor guidance](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable).
- Hosted offline testing exposed a second issue beyond page caching: the explicit fallback precache list replaced automatic public-file scanning. Versioned PowerSync runtime assets are now explicitly listed for precaching. Hosted validation of the final fix is recorded below once complete.

Final hosted verification:

- Deployment `dpl_GFLp7YJqGeRsTLBFvFpWJeWmRAAk` is READY at https://deephaus-staging.vercel.app, with release source commit `5a54826` recorded in metadata. It is the production target of the separate **staging Vercel project**, not the real production project.
- The deployed manifest explicitly contains 16 versioned PowerSync JS/WASM assets. Cold offline study now preserves a review across reload and app reopening, then uploads it exactly once on reconnection.
- All six selected hosted journeys passed: authorization, authenticated browsing/isolation, cold offline restart, media downloads, reconciliation, and service-worker fallback/API exclusion. Four network-only journeys passed separately. Payment journeys were intentionally skipped because they require their dedicated sandbox runner and fixtures; this is not payment or App Store certification.
- No new production code, production migration, or paid staging service was deployed. Only the existing production workers' auto-deploy setting was changed to manual. GitHub publishing and staging-worker provisioning remain pending the user handoffs above.
- The temporary network-only server was stopped after testing. Normal development remains available on http://localhost:3000 with staging services. The pre-existing staging server on 3100 was preserved.

## Production rollout — September 16, 2026

The user explicitly authorized production deployment after GitHub publishing succeeded. Release source: `0e1d4dae7caa665b4be6066ef07119b3e03dd1f0` on `codex/release-environment-setup`. No merge to main was needed: both workers were manually deployed by exact SHA, and Vercel received an isolated source snapshot with production project configuration.

- Web/API: `dpl_BUXeeoCZSh95pXQC7zhyfkvnRwcr`, READY and promoted to https://www.deephaus.ai. Built with production variables, `NEXT_PUBLIC_RELEASE_ID=0e1d4da`, and `NEXT_PUBLIC_OFFLINE_MEDIA_ENABLED=false`. Build completed successfully with the existing lint warnings.
- Extraction worker: `dep-dali0ov40ujc73e40go0`, live on `srv-d9eomddaeets73bkpk0g` at the release SHA.
- Anki worker: `dep-dali17qjnfac739l83s0`, live on `srv-d8i35pnlk1mc73fnuqig` at the release SHA; startup logs confirm the production Supabase endpoint and 5-second polling.
- Four reviewed migrations applied individually with matching staging checksums. Production versions: `20260916230307`, `20260916230313`, `20260916230318`, `20260916230323`, respectively. The historical migration directory was not replayed. The refreshed ledger is in `migration-history-snapshot.json`.
- Database acceptance passed with random, transaction-scoped fixtures and full rollback: ownership, storage permissions, reconciliation, duplicate reviews, undo, dashboard metrics, and deletion fences. Counts before/after remained 215 sources (including the standalone source), 1,434 review logs, and 8 users.
- Live homepage/login return 200; login renders in the browser. Unauthenticated deck and internal cleanup requests return 401. Browser bundles contain the production Supabase reference and release ID, without the staging reference. All 16 versioned offline JS/WASM assets return 200 with immutable caching.
- After promotion, repeated authenticated extraction-worker cleanup calls return 200 in Vercel logs, confirming matching worker credentials and continuous polling. The expected 404s during the brief worker-before-API transition stopped after promotion. No application error/fatal logs were found in the initial deployment scan.

The reconciliation database flag remains false and managed offline media remains disabled. No new paid staging workers were created. This rollout does not publish an iOS binary or certify App Store purchases, restores, or native offline behavior. The earlier staging Google-auth issue and separate staging-worker provisioning remain follow-up work.

Security advisors report the same reviewed categories as staging: server-only RLS tables without client policies, three intentionally authenticated ownership-checking review RPCs ([advisor guidance](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable)), and [leaked-password protection disabled](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection). No unrelated auth settings were changed.

Rollback reference: previous web deployment `dpl_GP5aRfz6tN75JP9sj5GAx7Z6sgy4`; previous worker source `90ef5bff0df6f8f91b338b90d2544abd7f053008`. Keep additive database migrations and review data intact during any application rollback; do not drop tables or clear queues. Keep an updated extraction worker running for durable cleanup if rolling back the frontend alone.

## Production rollout — October 16, 2026

Release source: `d425af4` on `card-audio` (stacked on `anki-export-jobs` and `anki-review-history`, PRs #28–#30). Contents: Easy Days, Anki review-history import and schedule export, asynchronous export jobs, and audio clips with text-to-speech.

- Hosted staging caught two defects before release, both fixed: the speech route exported a helper (rejected by the Next production build), and audio uploads above Vercel's 4.5 MB request body cap failed with a platform error. Clips are now capped at 4 MiB with a client-side check, and recordings stop at 3 minutes.
- Hosted staging (`582ae56`, web-identical to `d425af4`): audio API smoke 7/7 (upload, rejection, mock TTS, export job with `[sound:]`, re-import) and 8 browser journeys passed. Three PowerSync/network-only journeys skip without their fixtures; the media-storage journey uses a launch-only page.
- Database: migrations `user_easy_days`, `anki_export_jobs` and `card_audio` applied individually to `rdfijwmxlyvykcnxfurd`; verified the column default, export table RLS, service-role-only claim RPC, and both bucket configurations.
- Anki worker: `d425af4` deployed manually on `srv-d8i35pnlk1mc73fnuqig`; startup logs show the production Supabase endpoint and 5-second polling. The extraction worker source is unchanged and was not redeployed.
- Web/API: `dpl_DvBab8nxACiSR2mj34uW9JEhmLod`, release ID `d425af4`, offline media disabled, promoted to https://www.deephaus.ai. Public pages and the service worker return 200; unauthenticated deck, export, speech and media APIs return 401; served JavaScript contains the production Supabase reference and the release ID, without the staging reference.
- PowerSync: dashboard follow-up completed October 16 at 15:29 EDT. The production-connected **Development** instance (`6a79589ef16f90678440ee99`, database `rdfijwmxlyvykcnxfurd`) now runs Sync Streams version 5 (`8799`), matching `powersync/sync-streams.yaml` exactly. Validation passed, deployment completed, status is Active, and Health reports “All clear! No issues to address.” The three alias/wildcard warnings are resolved; per-user ownership predicates remain unchanged. Previous configuration: version 2 (`45cf`).
- Storage: the production dashboard already had the global upload limit saved at 11 GB when checked during the follow-up. Verified the private `apkg-exports` bucket allows 11 GiB and `apkg-imports` allows 10 GiB; no storage setting change was needed.
- No production iOS binary exists; staging TestFlight builds carry the mobile changes.

Follow-up verification: `www.deephaus.ai` still points to `dpl_DvBab8nxACiSR2mj34uW9JEhmLod` (READY). Homepage, login, and service worker return 200; unauthenticated deck, export enqueue, speech, and media requests return 401. Served scripts contain release ID `d425af4` and the production database reference, without the staging reference. Vercel's runtime-error scan for the preceding hour found no errors. This follow-up did not repeat authenticated feature journeys or the 10 GiB export trial; those staging results are recorded above and in `anki-upload-acceptance.md`.

Rollback reference: previous web deployment `dpl_5BWY5LpUaiQuq8G23FZ6jKuykBXD` (source `0822b7a`); previous worker source `0e1d4da`. Migrations are additive; keep them during any application rollback.

## Production hotfix — October 25, 2026: occlusion auto-detect SSRF

Release source: `e5ce38e` on `main` (PR #31 merged onto the October 16 release `3df61e3`; no other code changes). `POST /api/cards/[id]/occlusion/auto-detect` fetched any `occlusion_data.imageUrl` sent by the client. It now fetches only `card-media` URLs on the project's own Supabase origin (checked after URL normalisation), does not follow redirects, times out after 15 seconds, and no longer echoes the upstream status. The route is Plus-gated, so exposure was limited to Plus accounts.

- Hosted staging (`e5ce38e`): with a throwaway sandbox-Plus account, the route rejected the cloud metadata address, localhost, a look-alike host with a card-media path, a dot-segment path leaving the bucket, and another bucket (all 400), and accepted a freshly uploaded card image (200). The account, its media and billing row were deleted afterwards.
- Production: `dpl_8TqN5WQyrraxGRJZAepZkcynN133`, release ID `e5ce38e`, offline media disabled, promoted to https://www.deephaus.ai. Public pages and the service worker return 200; unauthenticated deck, auto-detect, export and speech APIs return 401; served scripts carry `e5ce38e` and the production database reference only. No runtime errors in the retained log window.
- No migrations, worker deploys or PowerSync changes.

Rollback reference: `dpl_DvBab8nxACiSR2mj34uW9JEhmLod` (source `d425af4`).

## Production release — October 25, 2026: study queue, documents, community decks

Release source: `2210484` on `main` (PRs #32–#36 on top of the SSRF hotfix `e5ce38e`).

- **#32 + #36 — per-ordinal new cards.** Studying c1 of a cloze note (or C1 of an image occlusion) no longer removes the card from the new queue, new image-occlusion cards return `occlusion_data`, and multi-ordinal cards are no longer duplicated. Migration `per_ordinal_new_study_cards` replaces `count_new_study_cards` and `fetch_new_study_cards`; the offline SQLite queries mirror it. Staging validation of #32's first version found it called per-card helper functions that cannot be inlined: 10.9 s on a 20,000-card deck, past the 8 s statement timeout. #36 inlined the predicate (≈0.1 s on the same deck, same rows; offline 27 ms) before anything reached production.
- **#33 — auto-occlude ordinals.** OCR-detected regions get C1–C9 instead of all becoming C1 (regions beyond nine are dropped, matching document generation).
- **#34 — source documents.** Saves are compare-and-set on `content_edited_at`: a stale tab gets 409 and must reload; a save without a version gets 428. Offline saves compare instants after normalising PowerSync's timestamp form (Safari-safe).
- **#35 — community decks.** Publishing, subscribing and follow-syncs keep `occlusion_data`.
- Hosted staging (`2210484`): two throwaway accounts confirmed the review queue returns c2, C2 and the basic card after c1/C1 were studied (new = 3); document saves 200 / stale 409 / missing version 428 / next save kept; a published image-occlusion card reached a follower with all 3 rects. SSRF regression 7/7. Browser journeys 6 passed, 3 skipped (fixture-dependent). Accounts deleted.
- Database: migration applied to `rdfijwmxlyvykcnxfurd` after launch-staging; the largest production deck (1,000 cards) counts in ≈0.13 s and fetches 50 in ≈0.02 s. No failed requests or Postgres errors afterwards.
- Web/API: `dpl_8c31NxKLkJqaShheJjcq9Yu9xppY`, release ID `2210484`, promoted to https://www.deephaus.ai. Pages and service worker 200; review, document, publish and auto-detect APIs 401 unauthenticated; scripts carry `2210484` and the production database reference only; no runtime errors in the retained window.
- No worker or PowerSync changes. The offline study-queue fix reaches iOS with the next staging TestFlight build.

Rollback reference: web `dpl_8TqN5WQyrraxGRJZAepZkcynN133` (source `e5ce38e`). The migration is backward compatible with that build (callers read RPC columns by name); keep it during an application rollback.

## Production release — November 2, 2026: Cram Plan fixes

Release source: `80ff4d6` (PR #39, merged into `main` as `ce08b96`; `main` had not moved since the base `b852511`, so the merge carries no other code).

- **Plans past their deadline.** Active and paused plans stayed active forever (10 of the 11 active plans in production were past their deadline) and could still be studied and graded. They are now closed as *completed* on read; the queue and review endpoints return 409 ("This Cram Plan's deadline has passed"); unarchiving past the deadline restores as completed; the offline replica presents and enforces the same status. Existing overdue plans self-correct on each user's next load.
- **Suspended cards.** Never excluded at plan creation or in the queue (45 items in live plans). Now skipped when building a plan, in every queue, count and forecast online and offline, and in the picker's counts.
- **Same-day re-queuing.** A not-yet-due card below the retention target was re-queued right after being reviewed. The eligibility rule now lives in `@deephaus/scheduling` (`isCramItemEligible`): due and unseen items always qualify; an at-risk item is pulled forward at most once per study day.
- Validation on the clean release checkout: web 322/322, launch suite (3 new offline cram tests), local-db 37/37; web and mobile TypeScript clean; eslint clean.
- Hosted staging (`dpl_7JmDYdTQ1mShCFUX3ErswqDLBrGV`, release ID `80ff4d6`): authenticated smoke with the textbook test account passed 15/15 — picker count excludes the suspended card, active queue excludes it (379 items), a plan with a 75-second deadline auto-completed and both endpoints returned 409 afterwards.
- Web/API: `dpl_GKZpve8AYi1JPTvs9kJhwhu2dk5A`, release ID `80ff4d6`, offline media disabled, promoted to https://www.deephaus.ai. Homepage, login and service worker 200; cram list, options and queue APIs 401 unauthenticated; served scripts carry `80ff4d6` and the production database reference only; no errors in the runtime-log window scanned after promotion.
- No migrations, worker or PowerSync changes. iOS picks up the shared package changes with its next build.

Deploy mechanics (recorded for repeatability): `node scripts/launch/prepare-hosted-staging.mjs` from the release checkout, then in the snapshot directory `vercel link --yes --project <deephaus-staging|deephaus-web>` and `vercel deploy --prod --yes --meta releaseSource=<sha> --build-env NEXT_PUBLIC_RELEASE_ID=<sha>` (production adds `--build-env NEXT_PUBLIC_OFFLINE_MEDIA_ENABLED=false`; the other variables are project environment variables).

Rollback reference: web `dpl_8c31NxKLkJqaShheJjcq9Yu9xppY` (source `2210484`).

## Production release — November 3, 2026: desktop app support

Release source: `9104c23` (PR #40, merged into `main`; the only other change since `80ff4d6` is the release record `2e24109`).

- **Desktop sign-in.** Inside the desktop app, Google and Apple sign-in now open the system browser and return on `deephaus-desktop://auth/callback` (staging: `deephaus-desktop-staging://…`), and the shell finishes the PKCE exchange on `/auth/callback`. Browsers and the mobile app are unchanged.
- **Desktop-only web behaviour.** Behind the `window.deephausDesktop` bridge: offline media downloads are on even though production builds keep `NEXT_PUBLIC_OFFLINE_MEDIA_ENABLED=false`, menu shortcuts navigate client-side, the dock badge mirrors cards due now, and core routes plus deck study pages are warmed once per session for cold offline launches. The service worker's pages cache grows from 32 to 64 entries for every client.
- **`/download` page.** Links to version-free assets on the latest GitHub release. They return 404 until the first `desktop-v*` tag is published.
- **Supabase redirect allowlists.** The redirect carries `?next=…`, and an exact allowlist entry does not match a URL with a query string, so Supabase silently fell back to the Site URL and sign-in finished in the browser instead of the app. Fixed with wildcard entries: `deephaus-desktop://auth/callback**` on `rdfijwmxlyvykcnxfurd`, and `deephaus-desktop-staging://auth/callback**` on the staging project `cktvxmclcxtymkozciaw`. A magic link generated with the desktop redirect now returns to the app scheme on staging.
- Hosted staging: `dpl_6NuvekqnrGUELHDvVa6t9tXcGt1u`, release ID `9104c23`. The installed DeepHaus Staging app (CI run 41569593554, notarized) loads the new sign-in code; a simulated deep link reaches `/auth/callback` inside the app.
- Web/API: `dpl_Cx7AyUEUq83FWiJtFN2gLgjMquEv`, release ID `9104c23`, offline media disabled, promoted to https://www.deephaus.ai. Homepage, login, pricing and download return 200, dashboard redirects unauthenticated, and the served login chunk contains the desktop hand-off.
- No migrations, worker or PowerSync changes.

Rollback reference: web `dpl_GKZpve8AYi1JPTvs9kJhwhu2dk5A` (source `80ff4d6`).

## Production release — November 3, 2026: smooth card reviews

Release source: `8859465` (PR #41, merged into `main`; the only other change since `9104c23` is the release record `077b156`).

- **Card swap.** The reviewer (regular and cram) no longer waits for the graded card to finish fading out before the next one appears: the old card leaves in about 90 ms while the next slides in, and the show-answer/grade buttons swap the same way. Reduced motion swaps instantly. Measured in the desktop shell on staging: the card area is dimmed for one frame (~15–20 ms, previously ~240 ms per review) and the next card settles in ~140 ms (previously ~355 ms).
- **Card images.** Object URLs for cached media are shared across mounts, so a card renders its offline copy from the first frame instead of the network URL followed by a swap (desktop app). Images of the current card and the next three, including image-occlusion images, are decoded ahead from the cache when available, and these loads are no longer cancelled on every card change. Study images load eagerly.
- **Queue refill.** The regular reviewer fetches the next page three cards before the end, excluding remaining and in-flight cards, so a 50-card page boundary no longer shows the loading skeleton. If the prefetch comes back empty it falls back to the previous end-of-page refill.
- Hosted staging: `dpl_Do7wEZx4DDfSNPsNNmoo8VFg81WG`, release ID `8859465`. Served scripts carry the release ID and the staging database reference only. Before merge, a 10-card session on the staging test account completed in the desktop shell with no errors or repeated cards.
- Web/API: `dpl_1jYzupYVB54Z48DhhZFsgZN3RibH`, release ID `8859465`, offline media disabled, promoted to https://www.deephaus.ai. Homepage, login, pricing, download and service worker return 200, dashboard redirects unauthenticated, served scripts carry `8859465` and the production database reference only, and no error logs in the 15 minutes after promotion.
- No migrations, worker or PowerSync changes.

Rollback reference: web `dpl_Cx7AyUEUq83FWiJtFN2gLgjMquEv` (source `9104c23`).

## Production release — November 3, 2026: review undo/history fixes, textbook generation, desktop 1.0.0

Release source: `e27ec6e` on `main` (PR #37 merged as `26eb704`, PR #42 merged on top). The desktop version bump `b67bf05` follows it and changes only `apps/desktop/package.json`.

- **#37: review history and undo.** `apply_card_review` now records review events and schedule snapshots for accounts outside the `review_reconciliation` rollout, which is every production account. Before this, undo could never restore a schedule for them. Undo of an older review that has no snapshot is now history-only and bumps the row version, so the device's next review passes the version check. It no longer raises a retryable 40001: devices retried that forever and exhausted the PostgREST pool on staging. Also in #37: the Browse cards redesign, hosted generation failing clearly without an AI key, Expo 57.0.31 for Xcode 27, the production EAS profile, the mobile card editor redesign and Live Activities (the mobile parts ship with the next iOS build).
- **#42: textbook extraction and generation.** PDF generation skips navigation pages. Chunks generate four at a time with the card budget scaled to the job cap, and cards are chosen across the whole book. Persisted chunks are paged past 1,000 rows. Occlusion OCR upscales small images. PDF extraction moves to `mistral-ocr-4-1` (pdf-v2.2.1). The extraction worker part is **not deployed**, see below.
- Database: `restore_review_without_snapshot` and `record_legacy_review_history` were applied to `rdfijwmxlyvykcnxfurd`. The deployed `apply_card_review`/`restore_card_review` bodies match the repository files (md5). Both were already on staging, which was confirmed by behaviour: snapshot-less undo returns `history_only` and bumps the version.
- Validation on the release tree: build; web, mobile, desktop and worker typecheck; lint; web 336/336; worker; local-db; launch suite; e2e typecheck; pdf-extraction 31/31. CI green on #37 and #42.
- Hosted staging: `dpl_J5QSAikhSY9vjCFEkwnwjKFL47XN`, release ID `e27ec6e`. Served scripts carry the release ID and the staging database reference only. Authenticated smoke with the textbook test account: study decks, decks, browse (with filters), cram plans, dashboard and heatmap all 200. A review through `/api/cards/{id}/review` recorded a `review_events` row with `next_state`, and undo restored the prior due/reps exactly.
- Web/API: `dpl_F8vvn9we4B2PfRvHE6HaaajxtkdX`, release ID `e27ec6e`, offline media disabled, promoted to https://www.deephaus.ai. Homepage, login, pricing, download and service worker return 200, dashboard redirects unauthenticated, study/cram APIs return 401 unauthenticated, served scripts carry `e27ec6e` and the production database reference only, and no error logs from deployment creation (19:50:55 UTC) until 19:58:54 UTC, about eight minutes. A later 30-minute window (15:41–16:11 UTC on November 4) was also clean. The hours between are outside Hobby-plan log retention and were not checked. Generation, PDF and occlusion paths from #42 were not exercised on hosted staging or production.
- **Desktop 1.0.0**, the first public desktop release: tag `desktop-v1.0.0` (electron-builder also created `v1.0.0` at the same commit), GitHub release `v1.0.0`, workflow run 41707963327. macOS: the app in both the `.zip` and `.dmg` is notarized and stapled and passes `spctl` (the `.dmg` container itself is unsigned; the first attempt failed stapling on an Apple network error and was re-run). Linux AppImage/deb. All six download links return 200. Installers were inspected but not installed on any platform, and the checklist's staging pre-release step was skipped.
- **Windows defect in 1.0.0.** The workflow passed `CSC_LINK` to every OS, so the Windows installers are signed with the Apple Developer ID certificate rather than left unsigned, and the signature shows Luke's legal name. `resources/app-update.yml` in the installer pins `publisherName` to `Developer ID Application: LUKE THOMAS KYNE (NVNN9G49JA)`, so electron-updater on an installed 1.0.0 will reject updates signed by anyone else, including Dekki Inc. Those installs will need a manual reinstall. Artifact Signing identity validation is still pending. The Windows installers and blockmaps were removed from release `v1.0.0` on November 4; `latest.yml` stays so installed apps get no update errors. `/download` Windows links return 404 until a new release is published.
- **Render extraction worker (correction).** This record first said the worker was not deployed. It was: merging `render.yaml` in #42 triggered a Blueprint sync that deployed `e27ec6e` with `mistral-ocr-4-1` at 19:46 UTC on November 3, even though Auto-Deploy is off. The worker ran without `MISTRAL_API_KEY` until November 4, so scanned PDFs would have failed, but no extraction jobs were created in that window. `MISTRAL_API_KEY` was added and `dep-dbllo9om7kps73btt020` (`e27ec6e`) went live at about 16:24 UTC on November 4. A direct call with the production key to `mistral-ocr-4-1`, using the worker's request options, returned correct text. A real scanned PDF has not been run through the production worker.
- **iOS staging TestFlight.** First blocked on the Live Activities widget's provisioning profile, which EAS creates only in interactive mode. Those attempts consumed build numbers 6–9. Build 10 (`32763b90-e9e7-4d99-bf6e-a62cd23fef76`, source `7049056`) then succeeded from a clean checkout on November 4 using saved Keychain credentials, and submission `b8e6b3c8-5800-423a-ad14-af54402fa5f9` finished at about 18:39 UTC, uploading it to App Store Connect. Apple's processing and on-device testing were not confirmed.

Rollback reference: web `dpl_1jYzupYVB54Z48DhhZFsgZN3RibH` (source `8859465`). Both migrations keep the same function signatures as that build; keep them during an application rollback. Desktop: unpublish release `v1.0.0`.

## Desktop release — November 4, 2026: 1.0.1

Release source: `d71d1c2` (PR #43 plus the version bump), tag `desktop-v1.0.1`, GitHub release `v1.0.1`, workflow run 41868827797, published 17:35 UTC.

- **Why.** Restores the Windows download removed from `v1.0.0` and keeps the Apple certificate off Windows builds. Windows 1.0.0 installs still pin the Apple certificate name for updates and need a manual reinstall.
- **Process.** A draft `v1.0.1` was created first so builds could upload without moving `releases/latest`, and it was published only after every asset was inspected. The first macOS attempt was cancelled after 15 minutes during a GitHub Actions outage (no workflow timeout is set; the cause is not proven) and was re-run.
- Checked on the release files: the Windows x64 installer has no signature and its `app-update.yml` has no `publisherName`; the app in the macOS `.zip` and `.dmg` is 1.0.1, stapled, and accepted as Notarized Developer ID. Only the x64 Windows installer was inspected. All six download links return 200 and all three update feeds report 1.0.1. Nothing was installed on any platform, and Windows builds stay unsigned until Artifact Signing is approved, so SmartScreen may warn.

Rollback reference: unpublish `v1.0.1`; `v1.0.0` then has no Windows installers.

## Staging validation — November 4, 2026: scanned PDFs and PDF images

- **Scanned PDF.** A two-page image-only PDF ran through hosted staging (`e27ec6e`) with the local staging extraction worker: both pages routed to OCR, 8 cards generated, 8/8 source quotes verbatim, throwaway account deleted. Not repeated through the production worker.
- **PDF image extraction was failing on Vercel.** A labelled-diagram PDF returned `scanned: 0` from `/api/sources/occlusion-scan`: `require.resolve` became a numeric webpack ID, then PDF.js could not resolve `@napi-rs/canvas`, and both errors were swallowed. `runtime.ts` is unchanged since July 21, so this predates the November releases. Production uses the same bundling but was not tested directly. PR #45 fixes both; staging `dpl_8sELpxHCD8t33xGHeDQXweqwyNdd` (release ID `aa593be`) returns `scanned: 1, qualified: 1`, 4 regions. **Hosted staging is therefore ahead of `main` until #45 merges.**
- **Flaky OCR test.** Failures matched runner image `20261101.186.1` and passes matched `20261025.179.1`. The test drew labels in Arial; #44 uses a bundled font. Its CI run landed on the older image, so the fix is not yet proven on the newer one.

## Production release — November 6, 2026: chat Create page and FSRS-7

Release source: `2ed9ff6` on `main` (PR #48 on top of #46 and #47).

- **#48: Create page.** The opening popup becomes a text composer that takes every source type plus direct instructions. Generation skips near-duplicates on a re-run, saves cards as each section finishes and can be stopped. Each deck keeps its conversation, and card deletes offer Undo.
- **#48: FSRS-7.** `ts-fsrs` 6.0.0 and `@open-spaced-repetition/binding` 0.6.0, both of which need Node 24 (`deephaus-web` and `deephaus-staging` run 24.x). New cards start on FSRS-7; existing cards move over at their next review by replaying their complete history. Cards without complete history stay on FSRS-6 and each row records its model. With default weights a new card rated Good goes to about 5 days, not a 10-minute step (`FSRS7_ALLOW_MODEL_OVERRIDE`). FSRS-6 weights can't be converted, so users are on FSRS-7 defaults until they re-run the optimizer.
- **#46: upload backoff** and **#47: PostHog text masking and signup counting** ship in this build too.
- Database: `create_conversations_and_generation_stop` and `fsrs7_memory_state` applied individually to `rdfijwmxlyvykcnxfurd` before the deploy (versions `20261106024003`, `20261106024050`), after staging. The five redefined functions were md5-identical to the repository before the change and match staging after it. All 1,460 `card_reviews` and 5,454 `cram_plan_items` read as FSRS-6 afterwards, as intended.
- **Migration drift, not from this release.** Production also has `20261106001649 revenuecat_revenue_events`, applied earlier the same night. It is in no branch or worktree of this repository. It does not touch anything here, and it was left in place.
- Validation: CI green on `92c0d3c`, whose tree matches the merge. Locally: web 367/367, launch schema 63/63, launch vitest 158/159 (the failure is the cram test that fails during the first hour of the UTC day, because its fixture's `last_review` lands on the previous day), web production build, mobile `expo export`.
- Hosted staging: `dpl_Fm7WcshdEyC2QMv3esmBuGTe8z9S`, release ID `2ed9ff6`. Served scripts carry the release ID and the staging database reference only. Authenticated smoke with the textbook test account: study decks, decks, browse, cram plans, dashboard, heatmap, advanced stats and settings 200; a review stored FSRS-7 memory and undo restored the new card; `/api/fsrs/optimize` returned 34 weights in 1.2 s, the first run of binding 0.6.0 on Vercel's Linux runtime; simulator and conversation 200; Create composer rendered with no page errors. A local build against staging also covered replay, FSRS-6 to FSRS-7 rebuild, 162 backdated reviews, cram plans and a browser study session.
- Web/API: `dpl_5m7VoZYpP3HUjffTWayrTERkDtuB`, release ID `2ed9ff6`, offline media disabled, promoted to https://www.deephaus.ai. Homepage, login, pricing, download and service worker return 200; dashboard and create redirect unauthenticated; study, cram, settings and optimize APIs return 401 unauthenticated; served scripts carry `2ed9ff6` and the production database reference only. Production has no test account, so no authenticated request was made there.
- **PowerSync not updated.** `powersync/sync-streams.yaml` adds the `fsrs7_*` columns to `user_fsrs_params` and still has to be deployed from the dashboard for staging and production. Until then browsers and phones grade with default FSRS-7 weights even after a user optimizes, while server-built button labels use the personal ones.
- **Render Anki worker not redeployed.** Its background exports still write FSRS-7 memory into `data` as `s`/`d`. The web `/api/export` path is correct.
- **Mobile unchanged.** Installed builds keep grading with FSRS-6 and are repaired at the next up-to-date review. The next TestFlight build picks up FSRS-7; its Metro start needs `--clear` once. The mobile app has not been run on a device with this code.

Rollback reference: web `dpl_Fe2DEzqWEqFYUBx9STWZnd9uSwHK` (source `19c5914`). Both migrations are additive and compatible with that build, so keep them during an application rollback. Cards already on FSRS-7 would then be graded as FSRS-6 and rebuilt after a roll-forward.

## Production release — November 6, 2026: redesign, own-plan card generation, desktop 1.0.2

Release source: `be7bf27` on `main` (PR #50 on top of #49).

- **#50: own-plan generation.** The desktop app can generate cards through the Claude Code or Codex CLI a user is signed in to, on every plan including Basic. Local jobs reserve no credits. It is desktop-only because of provider terms. (Removed again on 2026-12-07.) The privacy policy gained a disclosure paragraph and is now effective November 6, 2026.
- **#49: redesign.** First production release of the web redesign, which had merged but not been deployed. It has no migrations, new environment variables, worker or PowerSync changes, and removes no routes.
- Database: `local_generation_engine` applied individually to staging (ledger `20261106221500`, through the dashboard because the CLI token has expired) and `rdfijwmxlyvykcnxfurd` (`20261106222810`) before the deploy. Two nullable columns on `generation_jobs`; all 260 production jobs unchanged.
- Validation: CI green on `0341561`, whose tree matches the merge. Locally: web 507/507, desktop 12/12, launch 172/172, web typecheck, lint with no errors.
- Hosted staging: `dpl_Hy7hg7N5Cd7Dc6GZXjqMYrJtZVLu`, release ID `be7bf27`. On throwaway Basic accounts, in Electron: a three-chunk `.docx` on Claude made 25 cards, all linked and quoted in source order; Stop on Codex kept 5 cards and closed in about 1.5 seconds; credits stayed 250/250. The credits path still works (15 cards, 15 credits settled). The notarized packaged 1.0.2 staging build, launched with a Finder-style PATH, found both CLIs and generated on both. Password reset passed end to end on the redesigned page: the redirect was honoured, the new password worked, the old one was rejected, and a visitor without a link saw no form. Authenticated smoke with the textbook test account: all app and settings routes 200, `/profile` redirects, study shows a card and four grade buttons, no page errors or failed API calls.
- Web/API: `dpl_FyDtGi66zUWVMLrbg4Th65v1Ne9s`, release ID `be7bf27`, offline media disabled, promoted to https://www.deephaus.ai. Public pages and service worker return 200; dashboard, create and settings redirect unauthenticated; APIs including `/api/jobs/:id/local` return 401; served scripts carry `be7bf27` and the production database reference only. No error logs in the hour to 23:12 UTC. Production has no test account, so no authenticated request was made there and password reset was not run there; its allowlist has the same `/**` form as staging.
- **Desktop 1.0.2:** tag `desktop-v1.0.2`, GitHub release `v1.0.2`, workflow run 42308817473, published 23:12 UTC. The draft was created 11 seconds after the tag because the first attempt was rejected; the build was still queued, so `latest` never moved early. Checked on the release files: 15 assets; the macOS app is 1.0.2, notarized, stapled and contains the local AI runner; the Windows x64 installer carries no Apple certificate. All six download links return 200 and all three update feeds report 1.0.2. The packaged staging build ran on a Mac; production builds were inspected, not installed. Windows and Linux were built but not run, and Windows stays unsigned.
- **Not done for mobile.** Production's auth allowlist has no `deephaus://auth/callback` entry, and staging's `deephaus-staging://auth/callback` has no trailing `**`, so phone password reset would fall back to the Site URL. Both need fixing before the next phone release.
- **Possible account deletion bug.** `auth.admin.deleteUser` failed with "Database error deleting user" on a staging account with cards and a settled credit transaction, and succeeded once its projects were deleted. `processAccountDeletions` makes the same call. Cause not confirmed; production had no deletion requests.
- **Web at narrow widths.** The sidebar doesn't collapse by itself: at 390px wide it stays 272px and leaves the page 118px.

Rollback reference: web `dpl_5m7VoZYpP3HUjffTWayrTERkDtuB` (source `2ed9ff6`). The migration is additive and compatible with that build, so keep it during an application rollback. Desktop: unpublish `v1.0.2`; 1.0.1 stays compatible.

## Production release — November 7, 2026: motion and loading consistency

Release source: `1b47b25` on `main` (PR #51).

- **#51: motion and loading.** One set of motion tokens (100/160/220ms) shared by CSS and Framer, guarded by a test. Sidebar icons stay in place while labels expand, and the collapsed profile button has a hover tag. Skeletons for page content, a spinner for actions, and the animated mark or equalizer bars while AI works. The greeting logo lines up with the heading and animates on hover on Home and Create. Opening a deck loads its cards with its settings, which removes a false "This deck is empty" state. Web only: no migrations, environment variables, worker, PowerSync, desktop or phone changes.
- Validation: CI green on `ef5cf98`, whose tree matches the merge. Locally: web 509/509, web typecheck, lint with no errors. The launch suite was not run locally.
- Hosted staging: `dpl_GxDLUPtkL3KZxaocoqKqVGM2hqU4`, release ID `1b47b25`. Served scripts carry the release ID and the staging database reference only. Authenticated smoke with the textbook test account: 15 app routes 200, study shows a card and four grade buttons, the Home mark animates on hover, tokens read 0.1s/0.16s/0.22s. `/onboarding-preview` returns 404 because it is dev-only. `/api/stats/advanced` returned 402 for this account, as it did on the previous smoke run; this release changes no API code.
- Web/API: `dpl_B2GZzGAHEYEQhqnfTXihD9iePUGe`, release ID `1b47b25`, offline media disabled, promoted to https://www.deephaus.ai. Public pages and service worker return 200; dashboard and create redirect unauthenticated; dashboard stats, projects and cram plans APIs return 401 unauthenticated; served scripts carry `1b47b25` and the production database reference only; served CSS has the new tokens. Production has no test account, so no authenticated request was made there.
- **Runtime logs not checked.** `vercel logs` returned no records after promotion, for the deployment or the project, even though the checks above had just hit production, so this says nothing about errors.
- **Not tested live:** the equalizer during a real generation, and toasts.

Rollback reference: web `dpl_FyDtGi66zUWVMLrbg4Th65v1Ne9s` (source `be7bf27`). No schema or data changes, so a rollback needs nothing else.

## Production release — November 8, 2026: deck picker, neutral grades, remembered card settings

Release source: `5d2f851` on `main` (PR #54).

- **#54.** Home's review card picks one deck: "Choose a deck" lists decks most due first (filter at 8+), the count, bar and legend animate to that deck, and Start review or Enter open its review. Study and cram no longer shade Good before grading; Good's tooltip names Space/Enter. Create saves detail, card types, focus, tags and hints to the open deck as they change (the deck PATCH accepts those fields), and new decks start from the last settings chosen for a new deck in that browser. Generation runs no longer overwrite a deck's retention, daily new cards, FSRS weights or global-settings flag with defaults. Web only: no migrations, environment variables, worker, PowerSync, desktop or phone changes. `main` since the last web release (#52) changed only the phone app, Maestro flows and the phone's lockfile entries.
- Validation: CI (Launch checks) green on `266277a`, whose tree matches the merge. Locally: web 510/510 including a new test that fails on the old generation code, web typecheck, lint with no errors. Checked against staging data on the local dev server signed in as Luke: deck picker scope and review targets, grade buttons after reveal, per-deck save across deck switches, new-deck settings after reload; test settings were put back. The launch suite was not run locally.
- Hosted staging: `dpl_9u9vXRDRMGe25urqV6q2ZT3VqxkD`, release source `266277a`. Public pages and service worker 200; dashboard, create and decks redirect unauthenticated; dashboard stats, projects and the new project PATCH return 401 unauthenticated. **No authenticated hosted smoke this time**, and served bundles were not scanned for the release ID or database reference.
- Web/API: `dpl_7oCrVhw6qXk7KRb5pBcztJTxzj1T`, release ID `5d2f851`, offline media disabled, aliased to https://www.deephaus.ai and https://deephaus.ai. Public pages and service worker 200; dashboard, create and decks redirect unauthenticated; dashboard stats, projects, cram plans and project PATCH return 401 unauthenticated; pages are served by the new deployment. Production has no test account, so no authenticated request was made there.
- **Runtime logs not checked.** `vercel logs --deployment` returned zero records right after promotion, as on the previous release, so this says nothing about errors.
- **Not tested live:** a real card generation (to avoid spending credits).
- Decks whose own retention or daily limit were reset by earlier generations stay reset; this release only stops it happening again.
- **Merged but not released:** #53 (`09e124f`, atomic flashcards and card-type passes) landed on `main` after `5d2f851` was deployed. Production does not include it.

Rollback reference: web `dpl_B2GZzGAHEYEQhqnfTXihD9iePUGe` (source `1b47b25`). No schema or data changes, so a rollback needs nothing else.

## Production release — November 8, 2026: atomic flashcards and no repeated facts (with #54)

Release source: `09e124f` on `main`, the #53 merge on top of #54.

**Correction to the order of events.** Two sessions released at the same time:

1. #54 went live at about 06:59 UTC as `dpl_7oCrVhw6qXk7KRb5pBcztJTxzj1T` (`5d2f851`).
2. About four minutes later this session deployed `4253d3b`, the head of PR #53, which does not contain #54, as `dpl_C5BMfq2TNReJ3wZWqWG8KHr1US1o`. That removed #54 from production for about 15 minutes.
3. `09e124f`, which contains both, then replaced it.

The "Merged but not released: #53" note in the #54 record no longer applies.

- **#53: card-writing rules.** Generation prompts add rules from the spaced-repetition literature: one idea per card, short answers, no list or yes/no questions, cards that stand alone, and at most three cloze deletions (preferably one or two, down from seven). They apply to source and topic generation, including desktop local engines, because those prompts are built on the server.
- **#53: no repeated facts.** In a basic + cloze run, the cloze call now receives the basic call's questions, and topic runs chain the same way. Desktop local engines send both calls at once, so they don't have this yet.
- Web only: no migrations, environment variables, worker, PowerSync, desktop or phone changes. The new `packages/llm/scripts` are dev-only.
- **Evidence:** blind two-judge grading (Claude Opus 5.5 and GPT-6.1 Sol, κ 0.65) of 2,691 cards from two OpenStax textbooks:
  - The old prompt left 33–56% of cards broken for every model; the new rules cut that to 6–19%.
  - A re-grade of the shipped pipeline: production's `gpt-5.4-mini` went from 76.7 to 77.3, and repeated cloze cards fell from 23–58% to about 1–9% for most models.
  - Reports are in `test-results/grading/` on the release machine.
- **Validation:** CI green on `4253d3b` and on `09e124f`. Locally on `4253d3b`: launch suite 188/188 (two new tests), web 509/509, web and `@deephaus/llm` typecheck. #53 and #54 touch different files.
- **Hosted staging:** each build got one real basic + cloze generation on a throwaway Basic account. The accounts and projects were deleted.
  - `4253d3b` (`dpl_BeMMmZ9kYpY9CuAJHd7aTaty7iU3`), Psychology 2e page 207: ready in about 7 seconds with 11 cards (8 basic, 3 cloze). Every cloze had one deletion, and no cloze repeated a basic question. One basic card still said "according to the passage".
  - `09e124f` (`dpl_pfdBaWCWJspQmdHzxLJSkjcHAnrC`), Anatomy & Physiology 2e page 853: ready with 14 cards (8 basic, 6 cloze), every cloze with one deletion. Served scripts carry `09e124f`, and the project PATCH returns 401 unauthenticated.
- **Web/API:** `dpl_5MnwdfQbmEqbuUEDAyWQCYTgr9xg`, release ID `09e124f`, offline media disabled, promoted to https://www.deephaus.ai (the apex redirects there).
  - Public pages and service worker return 200; dashboard, create and decks redirect to login.
  - `/api/generate/text` and the project PATCH return 401 unauthenticated.
  - Served scripts carry `09e124f`, with neither `4253d3b` nor a staging database reference.
  - No authenticated request was made in production.
- **Runtime logs not checked:** `vercel logs --deployment` returned no records, as after the last two releases.

Rollback reference: web `dpl_7oCrVhw6qXk7KRb5pBcztJTxzj1T` (source `5d2f851`, #54 without #53). No schema or data changes.

## Production release — November 8, 2026: card quality levels

Release source: `d42c4ab` on `main` (PR #56), on top of the previous release `09e124f` plus phone-only #55.

- **#56: quality levels.** Create's settings gain Quality: Low, Medium or High. The model behind each level is server-side (`packages/llm/src/generation-models.ts`):
  - Low: Claude Haiku 5.5, low effort, 0.5 credits per card.
  - Medium (default for every existing deck): GPT-6.1 Terra, medium effort, 1 credit per card. It replaces `gpt-5.4-mini`.
  - High: Claude Opus 5.5, low effort, 10 credits per card.

  The quoted level is stored on the run's credit hold (`metadata.quality_level`) and decides both model and charge. The pricing page notes the per-level cost. `OPENAI_GENERATION_MODEL` is no longer read; `GENERATION_MODEL_<LEVEL>` can override a level.
- **New environment variable:** `ANTHROPIC_API_KEY` (sensitive) added to Production and Preview on `deephaus-staging` and `deephaus-web` before the deploy. Without it, Low and High fall back to OpenAI stand-ins. No migrations, worker, PowerSync, desktop or phone changes; the phone app has no Quality picker yet, so phone runs use the deck's saved level.
- **Evidence:** blind two-judge grading of 2,886 cards across 19 model and effort settings, reports under `test-results/grading/report-tiers/` on the release machine.
  - Opus at low effort scored best (86.3).
  - More Opus effort, Claude Fable 5.1 and GPT-6 Astra scored no higher.
  - Terra scored 84.4 at about a quarter of Opus's cost per card.
- **Validation:** CI green on `686472c`, the PR head. Locally: web 511/511, launch suite (the new quality-level tests pass; Easy Days failed once and then passed 3 of 3 reruns), web typecheck, lint with no errors.
- **Hosted staging:** `dpl_28NZpLJ341NkMq81BeoeWcfqwjjr`, release ID `d42c4ab`. Throwaway Basic accounts each generated basic + cloze cards from Psychology 2e page 207, and the accounts and projects were deleted:

  | Level | Cards | Credits charged | Notes |
  |---|---|---|---|
  | Low | 10 | 2 | every cloze had one deletion |
  | Medium | 5 | 4 | |
  | High | 9 | 40 | clozes had 1–2 deletions |

  Every hold recorded its `quality_level`. The cards don't show which model served each level.
- **Web/API:** `dpl_8k574zMLsGQueZ18bxug3SmyUBiW`, release ID `d42c4ab`, offline media disabled, promoted to https://www.deephaus.ai.
  - Public pages and service worker return 200; dashboard, create and decks redirect to login.
  - `/api/generate/text` and the project PATCH return 401 unauthenticated.
  - The pricing page shows the new credits note, and served scripts carry `d42c4ab`.
  - No authenticated request was made in production.
- **Runtime logs not checked:** `vercel logs --deployment` returned no records for 08:05–08:35 UTC, as after the previous releases.

Rollback reference: web `dpl_5MnwdfQbmEqbuUEDAyWQCYTgr9xg` (source `09e124f`). No schema changes. Rolling back sends every level to `gpt-5.4-mini`; decks keep a stored `qualityLevel` that the older build ignores.

## Production release — November 8, 2026: Claude-style card settings menu

Release source: `ae07450` on `main` (PR #59), on top of the previous release `d42c4ab` plus phone-only #57 and #58.

- **#59: card settings menu.** The pill under the Create composer reads **Haus 5.5 · Medium**: the card model's product name (`CARD_MODEL_NAME` in `packages/shared/src/card-labels.ts`) and the effort level. The name is display-only; the models behind each level are unchanged (`packages/llm/src/generation-models.ts`).
  - The menu lists Effort, Detail, Focus and Card types with their current values. Hovering a row opens its choices in a side panel; where there's no room it drills down in place.
  - Auto tags and Hints on blanks are switches.
  - "Quality" is renamed Effort on the Create page and in the pricing note. The menu no longer shows credits per card.
  - Web only. No migrations, environment variables, worker, PowerSync, desktop or phone changes; the phone still says Quality.
- **Validation:** CI green on `a7be697`, the PR head. Locally: typecheck for all packages, web 511/511, launch suite (63 node + 205 vitest), local-db, extraction worker, desktop, e2e typecheck, and web lint with no errors.
- **Hosted staging:** `dpl_GDWcYwUXi4Q2d3uXfZUS2c4ab2cn`, release ID `ae07450`. Signed in as the staging test account: the pill reads "Haus 5.5 · Medium", hovering Detail opens its panel, served scripts carry `ae07450`, no page errors. No generation run, since generation code is unchanged.
- **Web/API:** `dpl_55HnmtSR5mPMTs1Ko8sfSaDMVP2o`, release ID `ae07450`, offline media disabled, promoted to https://www.deephaus.ai.
  - Public pages and service worker return 200; dashboard, create and decks redirect to login.
  - `/api/generate/text` returns 401 unauthenticated.
  - The pricing page says "1 credit at Medium effort", and served scripts carry `ae07450` with no staging database reference.
  - No authenticated request was made in production.
- **Runtime logs not checked:** `vercel logs --deployment` returned no records for 17:38–18:08 UTC, as after the previous releases.

Rollback reference: web `dpl_8k574zMLsGQueZ18bxug3SmyUBiW` (source `d42c4ab`). No schema or data changes.

## Phone release — November 8, 2026: Claude-style sidebar (staging TestFlight build 12)

Release source: `4bf9856` on `main` (PR #60). Phone only; web, API, workers, PowerSync and desktop unchanged, so no web deploy.

- **Top bar cut-off fixed.** Cards, Community and Insights no longer slide under the top bar when switching areas: areas fade in instead of rising with a transform that left UIKit a short safe-area inset.
- **Sidebar transition.** Matched to a 60 fps recording of Claude's and ChatGPT's iPhone apps (`apps/mobile/components/sidebar/sidebar-motion.ts`): the page slides to 76% of the screen with the screen's corner curve and fades; the sidebar grows from 97% under a fading veil. `react-native-drawer-layout`'s spring is patched (`patches/react-native-drawer-layout@4.2.12.patch`, the repo's first `pnpm.patchedDependencies` entry); recheck it when expo-router updates.
- **Also:** haptics on opening the sidebar, choosing an item and sending from Home; the wordmark goes Home; Settings opens as a sheet over the sidebar; Home closes the sidebar when New cards lands there.
- **Validation:** CI "Launch checks" green on `4bf9856`. Locally: mobile typecheck, mobile tests 114/114, staging config tests 13/13. Simulator (iPhone Air, iOS 27) covered every area's top bar, the Settings sheet, the wordmark, New cards and mid-swipe sidebar frames. Earlier builds of the fixes, haptics and Settings sheet ran on a physical iPhone Air; the final transition had not run on a device before this build.
- **iOS staging TestFlight:** EAS build `264b8975-7e1d-45e9-958c-91428d66f51f` (version 1.0.0, build 12, source `4bf9856`), submission `75b8ed09-823d-44d2-886d-9c32ca52f768` uploaded to App Store Connect app `6812905977` at about 19:11 UTC. Apple processing and on-device testing not yet confirmed.

Rollback reference: staging TestFlight build 11 or earlier stays installable from TestFlight. No schema or data changes.

## Production release — November 8, 2026: card settings on the dashboard

Release source: `47b4236` on `main` (PR #61), on top of the previous release `ae07450` plus phone-only #60.

- **#61: dashboard settings menu.** The dashboard's create bar has the Create page's settings pill and menu (**Haus 5.5 · Medium**, hover flyouts). The menu is shared as `apps/web/src/components/create/card-settings-menu.tsx`.
  - Picks are saved where Create reads them: this browser's new-deck choice, or the chosen deck's saved settings (sending waits for that save).
  - Phone: the card options sheet says Effort and "Haus 5.5" and drops the credit count. It ships with the next TestFlight build.
  - Deploy fix: `scripts/launch/prepare-hosted-staging.mjs` now copies `patches/`. The pnpm patch added in #60 is named in the lockfile, so web snapshots of `main` failed `pnpm install --frozen-lockfile` until this fix.
  - No migrations, environment variables, worker, PowerSync or desktop changes.
- **Validation:** CI green on `b12383a`, the PR head; `main` at `47b4236` has the same tree. Locally: web typecheck, lint, 511/511 tests; mobile typecheck and tests.
- **Hosted staging:** `dpl_7jp1MWvgTeEPmxgW1mASuUv7yBg6`, release ID `b12383a`. Signed in as the staging test account: the dashboard pill reads "Haus 5.5 · Medium"; with the psych deck chosen, picking High was saved, survived a reload and opened Create on "High effort"; the deck was set back to Medium. Served scripts carry `b12383a`, no page errors. No generation run.
- **Web/API:** `dpl_ARQcpysus9zysgtYsxRSkGEhF3FB`, release ID `47b4236`, offline media disabled, promoted to https://www.deephaus.ai.
  - Public pages and service worker return 200; dashboard, create and decks redirect to login.
  - `/api/generate/text` returns 401 unauthenticated.
  - Served scripts carry `47b4236` with no staging database reference.
  - No authenticated request was made in production.
- **Runtime logs not checked.**

Rollback reference: web `dpl_55HnmtSR5mPMTs1Ko8sfSaDMVP2o` (source `ae07450`). No schema or data changes.

## Phone release — November 8, 2026: Home study buttons, web-style card settings (staging TestFlight build 13)

Release source: `7975279` on `main` (PR #62), on top of build 12 (`4bf9856`) and the web-only #61. Phone only; no web deploy.

- **Home.** The review card is replaced by a centred welcome with up to two buttons that start studying the most recent decks with cards waiting (the sidebar's Recent decks order, `apps/mobile/lib/recent-decks.ts`). While the composer has focus the buttons fade out and the welcome glides up with the keyboard. Plain topics no longer show "Topic, no source needed".
- **Card settings.** On iOS 26 the composer's settings button opens a native menu matching the web: Effort, Detail, Focus and Card types with their values, then Auto tags and Hints on blanks. The fallback sheet uses the same names and order with #61's "Haus 5.5 · …" note. Hints on blanks is a saved option (default on), sent only when blanks are made.
- **Sidebar polish.** No lighter patch beside the open page's rounded corners (layout painted in the sidebar colour, page shadow removed); a tap when the sidebar closes by swipe or page tap; deck menu names cut to one line.
- **Validation:** CI "Launch checks" green on `cffcc16`, the PR head. Locally: mobile typecheck, mobile tests 116/116, staging config tests 13/13. Simulator (iPhone Air, iOS 27) in light and dark; each step also installed on a physical iPhone Air.
- **iOS staging TestFlight:** EAS build `b3626f39-07cb-4ac6-ae74-14863b8f685a` (version 1.0.0, build 13, source `7975279`), submission `9aac5c52-8897-4911-981b-950d10bf93a5` uploaded to App Store Connect app `6812905977` at about 21:06 UTC. The internal group Staging QA has automatic distribution off, so the build must be added to it before testers see it; build 12 was never added. Apple processing not yet confirmed.

Rollback reference: earlier staging TestFlight builds stay installable. No schema or data changes.

## Production release — November 9, 2026: landing page, app links and onboarding

Release source: `adaa016` on `main` (PR #63), on top of the previous release `47b4236` plus phone-only #62.

- **#63: landing page and onboarding for the current apps.**
  - The landing, pricing and download pages share one nav and footer, which link to the web app, desktop downloads, the iPhone app and the ChatGPT, Claude and Cursor integrations.
  - The landing page adds a "One account, every device" section and FAQ entries, and its copy now covers the Create chat, one-idea cards and FSRS-7. The small labels above section headings are gone.
  - Below 720px the nav has a menu button.
  - The iPhone app shows "Coming soon" everywhere because the App Store listing (`6805631471`) still returns 404. Setting `IOS_APP.available` in `apps/web/src/lib/apps.ts` turns those into store links.
  - Onboarding: the source box matches the Create composer, and the done screen points to the other apps.
  - No migrations, environment variables, worker, PowerSync, phone or desktop changes.
- **Validation:** CI "checks" green on the PR head `441a061`; `main` at `adaa016` has the same tree. Locally: web typecheck, lint and onboarding tests. In the browser at desktop and phone widths, the phone menu opens, closes and navigates, with no horizontal scroll.
- **Hosted staging:** `dpl_AHBEsMK7dYSrDe2cSBiQSGgZ3qcr`, release ID `adaa016`. Signed out, the landing, pricing and download pages show the new content with no console errors, and the dashboard redirects. No signed-in check.
- **Web/API:** `dpl_2hE1LXaPh6Ke9QSh66HfCnfx9a4m`, release ID `adaa016`, offline media disabled, promoted to https://www.deephaus.ai.
  - Public pages and the service worker return 200. Dashboard, create and decks redirect to login, and `/onboarding-preview` returns 404.
  - `/api/generate/text` returns 401 unauthenticated.
  - Served scripts carry `adaa016` with no staging reference.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned zero records right after promotion, as on the last two releases, so this is not a clean result.

Rollback reference: web `dpl_ARQcpysus9zysgtYsxRSkGEhF3FB` (source `47b4236`). No schema or data changes.

## Phone release — November 9, 2026: Home deck picker and pop-up menus (staging TestFlight build 14)

Release source: `ddf0550` on `main` (PRs #64 and #65), on top of build 13 (`7975279`).

- **#64: Home deck picker, pop-up composer menus, navigation clean-up.** The phone changes in this build.
- **#65 (web Decks redesign)** changes no phone screen. The build carries its shared-package changes only: decks can hold a `paused` setting, and offline stats report it and the unseen-card count. The phone still counts paused decks in its totals; its Decks screen is not redesigned yet.
- **Validation:** CI "checks" green on the #65 head `79ea154`; `main` at `ddf0550` has the same tree. Locally: workspace typecheck (28 tasks, mobile included). No simulator or device run was made for this build.
- **iOS staging TestFlight:** EAS build `e3701011-6adf-440c-bfad-573f42daf93f` (version 1.0.0, build 14, source `ddf0550`), submission `007b0e6b-1ff8-431c-89c9-8c6790a1bbc5` uploaded to App Store Connect app `6812905977` at about 00:45 UTC on November 10. The internal group Staging QA has automatic distribution off, so the build must be added to it before testers see it. Apple processing not yet confirmed.

Rollback reference: earlier staging TestFlight builds stay installable. No schema or data changes.

## Production release — November 9, 2026: Decks rebuilt as a list with a summary panel

Release source: `2f821e2` on `main` (PRs #65 and #67), on top of the previous release `adaa016` plus phone-only #64.

- **#65: Decks takes the Cards page's frame.**
  - A shared workbench (`apps/web/src/components/workbench`) holds the list selection, keyboard handling, bulk bar and layout that Cards had. Cards uses it with no change in behaviour.
  - Decks is one list (the grid view is removed) with filters for where a deck came from and what it needs today, `/decks?deck=<id>` selection, and a panel that is always open: Study, Add cards, rename in place, progress, the 30-day forecast, sample cards, sources, sharing and an Active / Paused switch.
  - With several decks selected: study together, merge, pause, export (one file per deck) and delete.
  - Pause is a `paused` key in `projects.settings`. A paused deck keeps its counts but is left out of Home's totals, the sidebar count and the combined review.
  - `POST /api/projects/merge` moves the sources of the other decks into one deck, which carries the cards and their review history, then deletes the emptied decks. Published decks and decks from Community are refused. Sources move before anything is deleted.
  - `/review?decks=a,b` narrows the combined session. `GET /api/decks/{id}/summary` feeds the panel.
  - Renaming a deck now clears the cached deck lists, and `/decks` warms the cache it reads.
  - Also fixes `tests/launch/local-cram.test.ts`, which failed in the first hour after midnight UTC.
  - No migrations, environment variables, worker or PowerSync changes.
- **#67: the Decks selection URL is passed to `history.replaceState` as a string.** On the hosted build the service worker's navigation hook posts that argument to a worker, and a `URL` object raised `DataCloneError` on every selection. Found on hosted staging; the dev server registers no service worker.
- **Validation:** CI "checks" green on both PR heads (`79ea154`, `e9f7ee4`); `main` at `2f821e2` has the same tree as `e9f7ee4`. Locally: web tests 530/530, launch suite 207/207, workspace typecheck and lint, and `e2e/web/library-rendering.spec.ts` against a launch-mode server (40, 400 and 2,000 decks). `e2e/web/grid-rendering.spec.ts` was removed with the grid.
- **Hosted staging:** `dpl_HPXFVzctGgSusBkBMbsqpnByWD9H`, release ID `2f821e2` (earlier in the same release: `dpl_634BHQUcU5xCU3un2sZ3bGWTnNoV` at `ddf0550`, which showed the #67 fault, and `dpl_A7iyX6iNATvt1RWAQF6dQzMV3WFx` at `e9f7ee4`).
  - Signed in with the staging test account, on scratch decks that were created and removed: select a deck, `?deck=` follows it, pause and resume, rename, select two, merge (17 cards from 8 and 9), delete, arrow keys and End. No console errors.
  - Cards: shift-click range, Escape, Cmd+A and `/` behave as before. `/review?decks=` opens the combined session. Decks and Community load.
  - Home shows a 500 from `/api/cram-plans?status=active` on staging. It predates this release and was not investigated.
- **Web/API:** `dpl_GsDq7h4Q6FtZAdSmQ4xKYKGT7owi`, release ID `2f821e2`, offline media disabled, promoted to https://www.deephaus.ai at about 01:00 UTC on November 10.
  - Public pages and the service worker return 200. Decks, cards, community, dashboard and `/review?decks=` redirect to login.
  - `POST /api/projects/merge`, `GET /api/decks/{id}/summary` and `GET /api/stats/dashboard` return 401 unauthenticated.
  - Served scripts carry `2f821e2` with no staging reference.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned two info records and no errors a minute after promotion.

Rollback reference: web `dpl_2hE1LXaPh6Ke9QSh66HfCnfx9a4m` (source `adaa016`). No schema or data changes; a deck paused on the new release keeps `paused` in its settings, which the previous release ignores.

## Production release — November 9, 2026: Community rebuilt on the workbench

Release source: `2b8047f` on `main` (PR #68), on top of the previous release `2f821e2`.

- **#68: Community takes the list-and-panel frame Decks and Cards use.**
  - One list with search (title, description or author), subject chips, a sort menu, and rows showing cards, learners, author and when the cards last changed. The preview is always open: card mix, topics, sample cards with "Show more", "Try 10 cards" and "Copy link" (`/community?deck=<id>`). Featured, the grid view and the "Default deck view" setting are removed.
  - Adding a deck stays on the page. "Add to my decks" follows the author's updates; a personal copy is behind the caret. Once added: Open deck, Study, rating and "Stop following updates" (`PATCH /api/community/decks/{id}/subscribe`).
  - Publishing has its own form, shared by Community and the deck page's Sharing panel: a listing title separate from the deck's name, a description and a subject. A republish keeps the listing's words (`PATCH /api/community/publish` edits them without a republish), and a deck added from Community can't be published.
  - Wording on web moves from subscribe / subscribers to add / learners.
  - **Fix:** following a deck used to delete and re-insert every card on each republish, which took the learner's review history with it. Updates now pair each published card with the learner's card (by a saved link, or by content for copies made before links existed), change cards in place, add new ones and remove only what the author removed. Cards the learner added are left alone.
  - After an action the Community list is fetched afresh and handed to the client cache, rather than revalidated, so an older refresh still in flight can't bring back the previous state.
  - No environment variable, worker or PowerSync changes. The phone app keeps its current screens and wording; the API responses it reads only gained fields.
- **Database:** migration `20261110120000_community_listing_and_card_links.sql`, additive. `deck_publications.subject` and `content_updated_at` (backfilled, then not null), `publication_cards.source_card_id`, the `deck_subscription_cards` link table with RLS, `publication_card_facts()` (runs as the caller) and `get_publication_authors()` (service role only, returns usernames and nothing else).
  - Staging `cktvxmclcxtymkozciaw`: ledger version `20261110015055`.
  - Production `rdfijwmxlyvykcnxfurd`: ledger version `20261110022003`, applied before the web deploy after reading back the live table definitions. All 16 listings have a content date, the link table has RLS and its policy, and the username function is refused to `anon` and `authenticated`.
- **Validation:** CI "checks" green on the PR head `69058b8`; `main` at `2b8047f` has the same tree. Locally: web tests 542/542, launch suite (node tests including four new database tests for this migration, and 207/207), workspace typecheck and lint. New unit tests run publish, add and update end to end against an in-memory database, with and without the migration.
- **Hosted staging:** `dpl_EZjBFp51iXT7n5MbWvfWhEwbcKad`, release ID `2b8047f`.
  - Signed in with the staging test account: preview with author, card mix and topics; show more; try cards; copy link; add and follow; rate and clear; stop following; publish a scratch deck with its own title and a subject; the subject chip and filter; edit the words; republish; unpublish. Also dark mode, the deck page's Sharing panel, `?q=` links and the Decks flow from the previous release. No page errors or failed requests; everything created was removed.
  - An update against the staging database on the test account's own copy of the one staging listing: with one card edited, one deleted and two reviewed, the update restored the edit in place, re-added the deleted card and kept every other card's id and both reviews.
  - Not exercised in the running app: an update that pairs cards by their saved link (the one staging listing predates the migration, so its cards carry no source ids until it is republished) and a republish reaching a second account. Both are covered by the unit and database tests.
- **Web/API:** `dpl_7onfcvQtFpj6nrEtJBs5SoDridfe`, release ID `2b8047f`, offline media disabled, promoted to https://www.deephaus.ai at about 02:22 UTC on November 10.
  - Public pages and the service worker return 200. Community (with and without `?deck=`), decks, cards and dashboard redirect to login.
  - `GET /api/community/decks`, `GET /api/community/decks/{id}`, `GET` and `PATCH /api/community/publish`, `PATCH /api/community/decks/{id}/subscribe` and `GET /api/stats/dashboard` return 401 unauthenticated.
  - Served scripts carry `2b8047f` and the new deployment ID, with no staging reference.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned two info records and no errors a minute after promotion. Supabase logs from 02:15 UTC show every API gateway response as 200 and no Postgres errors.

Rollback reference: web `dpl_GsDq7h4Q6FtZAdSmQ4xKYKGT7owi` (source `2f821e2`). The migration is additive and compatible with that build, so keep it during an application rollback. That build would again replace every card when a followed deck updates, and listings published from it would carry no source card ids.

## Production release — November 9, 2026: Study-window Explain rebuilt

Release source: `f2aa950` on `main` (PR #66), on top of the previous release `2b8047f` (with only the release record `b4254a9` between them).

- **#66: Hint before the answer, saved explanations, follow-ups.**
  - Before reveal the study panel offers **Hint** (up to 3, one at a time; hints that contain the answer are dropped on the server). After reveal it offers **Explain**: gist, "Why it's true", the card's source quote with "Show in source" (`/create?card=` deep link), a "Don't confuse with" card from the same deck and a memory hook.
  - Follow-up chips and a question box. Answers can suggest a fix to the card or a new card; Apply and Add to deck are free.
  - A "Why?" pill after grading Again opens Explain for the card just missed.
  - Results are saved per user per card (`card_explanations`), keyed by a hash of the card's text, so reopening is free and a changed card is marked stale rather than rewritten automatically. 1 credit per explanation, hint set or question, each request with an Idempotency-Key.
  - The tutor runs on Claude Haiku 5.5 (low effort) through structured output, replacing the gpt-4o-mini Explain; it uses the OpenAI stand-in when `ANTHROPIC_API_KEY` is absent (both Vercel projects have the key). `TUTOR_MODEL` overrides it.
  - Phone: a Hint card above the dock, a rewritten Explain sheet with follow-ups and the Why? pill; saved results read offline once synced. Cram only stops showing Explain before reveal (Exams replaces Cram).
  - **Fix:** "View in source" and the new "Show in source" matched tiny blocks such as page numbers before the quoted passage and lost the passage as images above it loaded; both now land on the quote.
- **Database:** migration `20261110000000_card_explanations.sql`, additive. Table `card_explanations` with RLS (owner read; insert and update only for the caller's own cards), explicit grants, the account-deletion trigger, `updated_at` touch trigger, and the PowerSync publication and grant.
  - Staging `cktvxmclcxtymkozciaw`: ledger version `20261109235259`, applied before the end-to-end tests.
  - Production `rdfijwmxlyvykcnxfurd`: ledger version `20261110032141`, applied before the web deploy from the file on `main` (SHA-256 `96d4b969…`, same as staging). RLS on, 3 policies, 2 triggers, published; security advisors show nothing new.
- **PowerSync:** both instances now match `powersync/sync-streams.yaml`, edited in place in the dashboard (validated, deployed).
  - Production (Development instance, `6a79589ef16f90678440ee99`): v5 (`8799`) → v6 (`4c9d`), Active, Health "All clear". This also carries the `fsrs7_*` columns on `user_fsrs_params` that were left out on November 5.
  - Launch Staging (`6a79589f2a3eee482f24045d`): v4 (`0ae6`) → v5 (`e336`), Active, deployed with "Deploy Anyway". Its four existing warnings remain: staging has the Exams migration, so the `cram_*` tables no longer exist there. The Exams release replaces those queries.
- **Validation:** CI "checks" green on the PR head `3c27458` and "Launch checks" green on `f2aa950`. Locally on the merged branch: web tests 544/544, launch suite 64 + 213, local-db 45, workspace typecheck, lint (no errors) and e2e typecheck. Before merge the feature was run end to end against staging from `pnpm dev:web` and the phone simulator.
- **Hosted staging:** `dpl_3yVooPMCN3dwn9taKFKBk2i8EEu5`, release ID `f2aa950`. Signed in with the staging test account: saved hints and a saved explanation reopen free, the open Hint panel turns into Explain on reveal, Show in source links to the card's source, and a follow-up with no credits left shows "You're out of AI credits for now." above the composer. No page errors. The test account has no AI credits left, so writing a new explanation was not exercised on hosted staging (it was against the staging database from `pnpm dev:web`, charging exactly 1 credit per call).
- **Web/API:** `dpl_nxw11846v8KiMgrFGn5YuB3NP61S`, release ID `f2aa950`, offline media disabled, promoted to https://www.deephaus.ai at about 03:44 UTC on November 10.
  - The site returns 200; `GET /api/cards/{id}/explain` returns 401 unauthenticated.
  - Served scripts carry `f2aa950` and the new deployment ID.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned no errors right after promotion. Supabase logs from 03:20 UTC show only `LOG`-level Postgres entries, and every API gateway response since the deploy is 200.
- **Phone:** staging TestFlight build 15 (EAS `a6f0e443-8660-40e4-a217-ab95c9902577`, source `f2aa950`, version 1.0.0) built with `scripts/launch/build-testflight.mjs` and uploaded with `eas submit` (submission `9a2d0ef2-38ca-4c01-a275-4f1ef2d90061`). It still has to be added to the Staging QA group in App Store Connect, which has automatic distribution off. Before merge the phone screens were run in the simulator against staging: the Hint card, a saved explanation written on web, the composer with the keyboard up, and the out-of-credits message. The Why? pill was not seen on the phone (no second due card), and nothing was run on a device.

Rollback reference: web `dpl_7onfcvQtFpj6nrEtJBs5SoDridfe` (source `2b8047f`). The migration and the PowerSync changes are additive and compatible with that build, so keep them during an application rollback; that build would again charge 1 credit on every Explain open and show Explain before reveal.

## Production release — November 9, 2026: Cards additions, and the web side of the phone redesign

Release source: `eab1dc6` on `main` (PRs #70 and #71), on top of the previous release `f2aa950` plus the release record `61e5515`.

- **#70: Move and Tag for selected cards, a schedule line and a link to the deck.**
  - With several cards selected, the bulk bar has Move and Tag. Move sends the cards to the end of another deck with their review history, and clears each card's link to a passage of its old source. Tag adds one tag to the selection or takes it off, and keeps the selection.
  - A move is refused when either deck follows a Community deck, because that deck's next update would remove cards moved in and bring back cards moved out. A card that shows an image kept in its source's folder stays where it is, since that folder is emptied when the source's deck is deleted.
  - `POST /api/browse/batch` gains `move` and `tag` / `untag`. The offline layer, which answers that endpoint itself for suspend and delete, passes the new actions to the server and says they need a connection when there is none.
  - The card editor shows when the card is next due, its review count and its last grade, from the new `GET /api/cards/{id}/stats`. The deck name in the editor opens that deck in Decks.
  - Community topic pills show the last part of a nested tag and leave out page markers.
  - The list selection hook no longer undoes a focus set in the same render pass. This only showed in development, where `/decks?deck=` reached by an in-app link opened on the first deck.
- **#71: the phone's Decks and Community screens, and what they need from the server.**
  - `PUT /api/community/decks/{id}/rating` returns 403 unless the deck is in the caller's decks. The web already offered rating only after adding. Phone builds from before #71 let you rate first and now show the server's message instead.
  - The Community subjects, the list's search and sort, and the count, date and topic labels moved into `@deephaus/shared`; the web files re-export them. The API client gained the listing fields, paging for a deck's cards, "stop following" and the paused setting.
  - The phone screens themselves (Decks rows with progress and a Study button, Pause and Resume, the Community list with subjects, and the Community deck screen with one "Add to my decks" button) are on `main` and were run as a development build in the iOS Simulator. **No TestFlight build includes them yet.**
- No migrations, environment variable, worker or PowerSync changes.
- **Validation:** CI "checks" green on both PR heads (`e2bf91e`, `58f8bbe`). Locally: web tests 573/573, launch suite (node tests, and 222/222 including the phone's deck rows and the paused rule on Home), workspace typecheck and lint. #70 was trial-merged onto `main` after #66 landed and rechecked before merging.
- **Hosted staging:** `dpl_FxNXm1b4S1NPYbuYLdQiTNWanQ7h`, release ID `eab1dc6`.
  - Signed in with the staging test account, on scratch decks that were created and removed: the schedule line for a new and a graded card, the deck link, tagging three cards, removing the tag, Escape closing a menu without dropping the selection, and moving three cards (the server then showed 5 and 12 cards from 8 and 9, the moved cards at the end of the target, and the graded card's history unchanged). Unknown decks and empty tags are refused with 404 and 400.
  - A rating from an account without the deck is refused with 403; after adding the deck, rating and clearing work.
  - The Community flow and the Decks flow from the earlier releases, and an in-app navigation to `/decks?deck=`. No page errors or failed requests; everything created was removed.
  - Not exercised in the running app: a move refused for a deck that follows a Community deck, a card kept for its source image, and Move or Tag while offline. The first two are unit tested.
- **Web/API:** `dpl_C5PRDDMg91MoL1bBJuM3iQp5ESU8`, release ID `eab1dc6`, offline media disabled, promoted to https://www.deephaus.ai at about 04:20 UTC on November 10.
  - Public pages and the service worker return 200. Cards, community, decks and dashboard redirect to login.
  - `GET /api/cards/{id}/stats`, `POST /api/browse/batch` with `move` and with `tag`, `PUT /api/community/decks/{id}/rating` and `GET /api/community/decks` return 401 unauthenticated.
  - Served scripts carry `eab1dc6` and the new deployment ID, with no staging reference.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned two info records and no errors a minute after promotion. Supabase logs from 04:19 UTC show every API gateway response as 200 and no Postgres errors.

Rollback reference: web `dpl_nxw11846v8KiMgrFGn5YuB3NP61S` (source `f2aa950`). No schema or data changes. Cards moved or tagged on this release stay as they are; the previous release reads them without change, and would again accept a rating from someone who has not added the deck.

## Phone release — November 9, 2026: Decks and Community redesigned (staging TestFlight build 16)

Release source: `4b17a58` on `main` (PR #71, with #70's shared-package changes), on top of build 15 (`f2aa950`).

- **#71: the phone's Decks and Community screens.**
  - Decks: each row shows the deck's size and where it came from or when it was last studied, what is due today, a bar for the share of cards seen, and a Study button. Filter and sort are in one header menu. Pause deck and Resume deck are in a deck's long-press menu; a paused deck is dimmed, sits below the rest, and is left out of Home's review and the recent decks.
  - Community list: subject chips, rows with learners and author, and a search that matches authors and descriptions. The Subscribe and Unsubscribe buttons on each row are gone.
  - Community deck: author and when the cards last changed, stats, card mix and topics, three samples with "Show more", "Try 10 cards" in a sheet, and one "Add to my decks" button with a personal copy in the menu beside it. Adding stays on the page. Rating and "Stop following" appear once the deck is added. Share gives the web link.
  - Publish is no longer offered for a deck added from Community.
- **Validation:** CI "checks" green on the #71 head `58f8bbe`. Locally: workspace typecheck, lint, and the launch suite including tests for the deck rows and the paused rule on Home. As a development build in the iOS Simulator (iPhone 17 Pro, against staging, dark and light): the Decks rows, the Community list, the deck screen, "Try 10 cards" with reveal, adding a deck, rating and clearing, "Stop following", the long-press menu and pausing a deck. The copy that run added was deleted afterwards.
- **Not checked:** this TestFlight build itself on a device, subject chips on the phone (no staging listing has a subject), the Share sheet, Resume, and Android.
- **iOS staging TestFlight:** EAS build `5b42ad54-1846-4ea8-919b-f949eb2b8799` (version 1.0.0, build 16, source `4b17a58`), submission `89427489-0dc9-43f1-8bfc-03951cfce594` uploaded to App Store Connect app `6812905977` at about 04:40 UTC on November 10. The internal group Staging QA has automatic distribution off, so the build must be added to it before testers see it. Apple processing not yet confirmed.

Rollback reference: earlier staging TestFlight builds stay installable, though builds before this one can no longer rate a Community deck before adding it. No schema or data changes.

## Production release — November 9, 2026: Exams replace Cram, one Study button, study reminders

Release source: `7f61668` on `main` (PR #69), on top of the previous release `eab1dc6` plus the release records `4b17a58` and `c12c6c0`.

- **#69: Cram remade as Exams on FSRS-7.**
  - An exam is a date, a target and a selection of decks, sources or tags. It keeps no copy of card memory: exam study is ordinary review of the real cards, recorded with `context = 'exam'`, the exam it counted towards and the answer time. The planner (`packages/scheduling/src/exam/`, write-up in `docs/exams-planner.md`) works backwards from the date.
  - `/exams`, `/exams/new`, the exam page ("If the exam were now", "On track for", daily time against score, weak spots, the plan by day) and the exam study session. `/cram` URLs redirect to `/exams`; the Cram API routes are gone (404).
  - One Study button: with no deck picked, Study runs ready exam cards and then the regular due cards in one session. Home counts both and says how many are for exams.
  - Retention on Home and in Insights counts regular study only; streak, heatmap and totals count every review.
  - Study reminders for browsers and the desktop app (`docs/study-reminders.md`): Settings → Reminders, a prompt on an active exam's page, and a dispatcher at `POST /api/internal/notifications/dispatch` that the extraction worker calls once a minute.
  - Phone: Exams screens, one shared study session for decks, exams and "Today's cards", and the Home picker's "Today's cards" entry are on `main`. They have never been run on a device or simulator, and no TestFlight build includes them.
- **Database:** four migrations, applied to production through the Supabase migration tool from the files on `main`. Every function they define has the same body hash on production as on staging.
  - `20261109120000_review_log_context.sql` (ledger `20261110044240`): `review_logs.context`, `exam_id`, `response_ms`, and `apply_card_review` carrying them. Additive; applied before the staging checks.
  - `20261109130000_exams.sql` (ledger `20261110045225`): `exams` with RLS, `exam_units()`, the review-to-exam foreign key. **Drops the Cram tables and functions.** Production held 13 cram plans from 3 accounts (newest October 13), 2,058 plan items and 207 cram answers; they were deleted, not converted, as decided on November 9. No `review_events` of kind `cram` existed.
  - `20261109140000_retention_counts_study_only.sql` (ledger `20261110045252`): `get_dashboard_metrics` counts retention from regular study only.
  - `20261109150000_study_reminders.sql` (ledger `20261110045322`): `push_devices`, `notification_prefs`, `notification_log`, `notification_state`, `claim_reminder_checks()` (service role only).
  - Staging `cktvxmclcxtymkozciaw` already had all four (ledger `20261109223952`, `20261109224053`, `20261110001448`, `20261110003415`).
  - The last three were applied at about 04:52 UTC, after hosted staging passed and just before the production build, so the previous build's Cram page had no tables for about three and a half minutes.
- **PowerSync:** both instances now match `powersync/sync-streams.yaml` (same SHA-256 as the file, read back from the editor before deploying; validation passed with no warnings). The four `cram_*` queries are replaced by `SELECT * FROM exams WHERE user_id = auth.user_id()`.
  - Launch Staging (`6a79589f2a3eee482f24045d`): v5 (`e336`) → v6 (`0df2`), Active, "All clear". Its four cram warnings are gone.
  - Production (Development instance, `6a79589ef16f90678440ee99`): v6 (`4c9d`) → v7 (`e8f6`), Active, "All clear".
- **Not done, needs the owner:**
  - **Browser push keys.** Not set at the time of this release, so Settings → Reminders said "This browser can't show reminders from DeepHaus." Added about half an hour later; see "Browser push keys" below.
  - **Extraction worker redeploy on Render.** The reminder loop ships in the worker; until it is redeployed nothing calls the dispatcher in production, so no reminder is sent to anyone (a test reminder from Settings still works in the desktop app). `render.yaml` did not change, so nothing redeployed by itself.
  - **TestFlight build** with the phone Exams screens, after a simulator pass. Build 16 predates Exams and its Cram screens have had no tables on staging since November 9.
- **Validation:** CI "checks" green on the PR head `bccd90f` (`main` merged in three times; the last merge brought #70 and #71). Locally on that tree: workspace typecheck, lint (no errors), web tests 599/599, launch suite 84 + 265, scheduling 64, local-db, phone and worker tests. Before the merge the feature was run end to end against staging from a local build: exams, the combined session, the reminder dispatcher, the desktop reminder path and real Chrome push (see "What was tested" in `docs/study-reminders.md`).
- **Hosted staging:** `dpl_CyTPdqHbGoUBJzxAVNtUCMgPreBQ`, release ID `7f61668`. Signed in with the staging test account, on a scratch exam that was created and removed:
  - Preview, create, queue and the dashboard figures from the API; the exams list and the exam page.
  - One answer through the exam study screen. The hosted build records it through the offline layer, so it was confirmed in the database: `context = 'exam'` with an answer time.
  - `/cram` lands on `/exams`, the sidebar shows Exams and no Cram, Home shows "37 more for exams", and Study with no deck opens the combined session.
  - Settings → Reminders loads and says this browser can't show reminders (no push keys).
  - No failed requests and no console errors.
  - Not exercised on hosted staging: browser push (no keys there), the reminder dispatcher (no worker points at it), archive and the result score.
- **Web/API:** `dpl_8rqo2CGcg9pSc485xiaexKYbwQq8`, release ID `7f61668`, offline media disabled, promoted to https://www.deephaus.ai at about 04:55 UTC on November 10.
  - Public pages and the service worker return 200. `/exams` redirects to login and `/cram` redirects to `/exams`.
  - `GET /api/exams`, `/api/exams/options`, `/api/notifications/settings` and `/api/notifications/pending` return 401 unauthenticated, as does `POST /api/internal/notifications/dispatch` without the worker secret.
  - Served scripts carry `7f61668` and the new deployment ID, with no staging reference.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned two info records and no errors seven minutes after promotion. Supabase logs from 04:42 UTC show every API gateway response as 200 and only `LOG`-level Postgres entries.

Rollback reference: web `dpl_C5PRDDMg91MoL1bBJuM3iQp5ESU8` (source `eab1dc6`). Keep the migrations and the PowerSync change during an application rollback: the new columns and tables are compatible with that build, but its Cram pages would fail, because the Cram tables no longer exist and their data cannot be restored from this release.

### Browser push keys (same release, about 05:28 UTC)

Release source: `90f4d70` on `main`, which differs from `7f61668` only by the release record. Application code is unchanged; both sites were rebuilt because the public key is built into the page.

- **Keys:** one VAPID key pair per environment, generated on the release machine and stored with `vercel env add` for the Production environment of each project: `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` marked sensitive. The private keys were never printed or written to disk, so they exist only in Vercel. `VAPID_SUBJECT` is not set and uses the default. The owner approved this step.
- **Hosted staging:** `dpl_2RfydheAm4GofqNUbGnBm5cqX45b`, release ID `90f4d70`. In real Chrome (headless, a new profile) signed in with the staging test account:
  - Settings → Reminders offers Turn on; turning on subscribes with Google's push service and lists "Chrome on macOS"; Turn off unsubscribes and removes the device.
  - With one subscription and a test reminder every 10 seconds for two minutes, the ten sent from 26 seconds after subscribing all appeared within about a second.
  - The two sent in the first 16 seconds did not appear: the push service answered "gone" to the first (the device was kept, as designed) and accepted the second without delivering it. In two earlier runs that subscribed again each time, tests sent up to about a minute after subscribing were also accepted and not shown (3 of 9 shown). So a browser that has just been switched on can miss a reminder for its first half minute or so; Settings cannot tell when that happens.
  - Not exercised: a click on a notification, Firefox and Safari, and a reminder chosen by the dispatcher (no worker points at hosted staging).
  - The 21 test rows this left in staging's `notification_log` were deleted; no device rows remain.
- **Web/API:** `dpl_F4t98UKqQn2vakPiY2x9ykYnESPn`, release ID `90f4d70`, offline media disabled, promoted to https://www.deephaus.ai at about 05:28 UTC on November 10.
  - Public pages and the service worker return 200; `/exams` and `/settings/reminders` redirect to login; the exams and notification routes return 401 unauthenticated.
  - Served scripts carry `90f4d70` and the new deployment ID.
  - Browser push was not tried in production: no authenticated request was made there.
- **Runtime logs:** one info record and no errors right after promotion. Supabase logs from 05:02 UTC show every API gateway response as 200 and only `LOG`-level Postgres entries.
- **Still needed for reminders to be sent:** the extraction worker redeploy on Render. Until then only the test reminder in Settings sends anything.

Rollback reference: web `dpl_8rqo2CGcg9pSc485xiaexKYbwQq8` (source `7f61668`, the same code built without the public key: browser reminders off, nothing else changes). Removing the two variables and redeploying does the same. Replacing a key pair invalidates every browser subscription made with it.

## Phone release — November 10, 2026: Exams on the phone (staging TestFlight build 17)

Release source: `d879f3f` on `main` (PR #73, and the phone side of #69), on top of build 16 (`4b17a58`).

- **#69: the phone's Exams screens.** The first build that has them.
  - Exams in the sidebar: the list, New exam, and an exam's page with "If the exam were now", "On track for", daily time against score, the plan by day and where each deck stands. Rename, archive and delete; a finished exam takes a result. The Cram screens are gone.
  - One study session for a deck, an exam and "Today's cards", which is first in Home's picker when there is work and studies each exam's ready cards and then each deck's. Hint, Explain and the "Why?" pill are in all three.
  - "Add exam" in a deck's menu.
  - Not in this build: reminders on the phone. They need the push capability and an APNs key first.
- **#73: fixes from the first simulator run.**
  - Explain no longer goes blank after a fix from a follow-up is applied. The phone now shows a conversation that has no explanation. The server half (the apply route kept the conversation and dropped the explanation) is on `main` and **not on hosted staging or production yet**, so on this build the explanation is still lost in that case until the web is released.
  - New exam no longer opens with its first heading under the bar, and the exam page no longer rests under its bar after a keyboard has been open.
  - Labels that were cut off now wrap; "Don't confuse with" shows the other card's answer as plain text; the counts under the card stay right after an undo near the end of "Today".
- **Validation:** CI "checks" green on the #73 head `434c649`; `main` at `d879f3f` has the same tree. Locally: phone tests (157), web tests (599), and typecheck for the phone and the web. As a development build in the iOS Simulator (iPhone 17, iOS 27, against staging, signed in as the staging test account):
  - Exams list, New exam, the exam page, rename, daily time, archive, delete and a finished exam's result, with the numbers compared against `GET /api/exams` and `/api/exams/{id}` for the same exam.
  - The exam session, "Today" and a deck session: answers confirmed in staging `review_logs` with `context = 'exam'`, the exam id and `response_ms` for exam cards and `study` for deck cards; Undo marks the row undone and restores the schedule.
  - Hint, Explain, "Why?" and applying a fix from Explain, in all three kinds of session.
  - Home's "Today's cards" count and caption against the web's numbers, three times.
  - With the local API stopped: the Exams list, the exam page and an exam session from the local database, and the answer given there synced to staging as exam study.
  - Screenshots are in `docs/qa/phone-exams-2026-11-10/`.
- **Not checked:** this TestFlight build itself on a device, airplane mode (the simulator shares the Mac's network; only the API was unreachable), dark mode on the Exams screens, the session's Live Activity, and Android.
- **Staging data:** the test account's sandbox Pro row had lapsed on November 7 and was renewed to November 17. The two exams the run added were deleted; the account keeps "E2E Psychology midterm" and about a dozen more reviews.
- **iOS staging TestFlight:** EAS build `8862e861-1834-4f7c-a150-0861c6caa840` (version 1.0.0, build 17, source `d879f3f`), submission `c42b1dcd-e7e2-4a13-b5f8-7a395a4aa513` uploaded to App Store Connect app `6812905977` at about 07:34 UTC on November 10. The internal group Staging QA has automatic distribution off, so the build must be added to it before testers see it. Apple processing not yet confirmed.

Rollback reference: earlier staging TestFlight builds stay installable, but builds 16 and earlier open Cram screens whose tables no longer exist on staging. No schema or data changes.


## Production release — November 10, 2026: Explain writes again and keeps its explanation after a fix

Release source: `89b6778` on `main` (PRs #73 and #74), on top of the previous release `90f4d70` plus the phone release record `896f276`.

- **#74: Claude gets a schema it accepts for Explain and follow-ups.**
  - On a hosted build, writing a new explanation or asking a follow-up failed every time: `POST /api/cards/{id}/explain` returned 502, because Claude answered 400 `output_config.format.schema: For 'anyOf', 'additionalProperties, properties, required' is not supported`. A nullable object in the tutor's schemas (`confusable`, `card_issue`, `new_card`) was sent as an `anyOf` with its `properties`, `required` and `additionalProperties` left beside it.
  - `toAnthropicSchema` in `packages/llm/src/generation-models.ts` now moves whatever describes the value into the branch for its type. The model comparison script imports it instead of keeping its own copy.
  - The fault dates from the Explain v2 release (`f2aa950`, about 03:44 UTC on November 10). Hints were not affected (their schema has no nullable object), saved explanations still opened, and a failed call was not charged. It was found on hosted staging while checking #73. Production ran the same code with an Anthropic key for about twelve hours, so it is expected to have failed there too; that was not observed, because no authenticated request is made in production.
  - It was missed before because local runs use the OpenAI stand-in (no local Anthropic key), and the hosted staging check for #66 had no credits left to write an explanation.
- **#73 (web side): the explanation is kept after a fix from a follow-up is applied.** `POST /api/cards/{id}/explain/apply` saved the conversation and dropped the explanation, so Explain went blank on the phone and lost its explanation on the web. The phone's half shipped in TestFlight build 17.
- Everything else between the two releases is under `apps/mobile` and `docs`. No migrations, environment variable, worker or PowerSync changes.
- **Not in this release:** #75 (an applied fix shows its text once, and applying one fix withdraws the others on offer) is open. Until it ships, an applied suggestion can show the same text as old and new, and the explanation's own suggestion stays on offer after a follow-up's fix is applied.
- **Validation:** CI "checks" green on the #74 head `91ff39c` and, earlier, on the #73 head `434c649`. Locally on `89b6778`: launch suite 267/267 (with new tests on the schemas sent for an explanation and a follow-up), web tests 599/599, and typecheck for the web and the model package.
- **Hosted staging**, signed in with the staging test account, on the card "What does pepsin do?" with its answer temporarily set to "Digests starch into sugars.":
  - `dpl_4uywQ2F98q1rDoWCq3GwhJUhf6ic` (`d879f3f`, #73 alone): Explain returned the 502 above, so "Fix card" could not be reached. A hint on the same build returned 200.
  - `dpl_dhqDZAw1nTPPcA7jqbLUZcHfUVuW` (`91ff39c`, the #74 branch): passed, same steps as below.
  - `dpl_2ZwyjidjepuHHjSCUPNqZX3eZH84`, release ID `89b6778`, the release commit:
    - A study session on the deck, Show answer, Explain. The saved explanation was marked "This card changed since this was written"; "Write a new one" wrote a new explanation on Haiku.
    - "Fix card" returned a suggested fix in the conversation. Apply changed the card on screen, the explanation stayed, and the conversation showed "Applied to the card". Closing and reopening Explain showed the same, not marked as changed.
    - From the server, `GET /api/cards/{id}/explain?kind=explain` returned a non-null explanation, not stale, with the conversation's fix marked applied.
    - No console errors and no failed API requests. Two credits used: the explanation and the follow-up; Apply was free.
  - Not exercised: "Add card" from a follow-up, the fix offered by the explanation itself, a cloze card, and the phone against this server.
  - Staging data: the card's front and back were put back to the original each time. It keeps `user_edited = true` and a saved explanation that is marked as changed. The account used five credits over the three runs.
- **Web/API:** `dpl_9YhX1siChGictTHUMsVHCYHoxmsP`, release ID `89b6778`, offline media disabled, promoted to https://www.deephaus.ai at about 16:01 UTC on November 10.
  - Public pages and the service worker return 200. `/review`, `/exams` and `/dashboard` redirect to login.
  - `GET` and `POST /api/cards/{id}/explain`, `POST …/explain/ask` and `POST …/explain/apply` return 401 unauthenticated.
  - Served scripts carry `89b6778` and the new deployment ID, with no staging reference.
  - No authenticated request was made in production, so Explain itself was not run there.
- **Runtime logs:** `vercel logs --deployment` returned three info records and no errors right after promotion.

Rollback reference: web `dpl_F4t98UKqQn2vakPiY2x9ykYnESPn` (source `90f4d70`). Rolling back brings back the failing Explain and follow-up requests. No schema or data changes.

## Worker release — November 10, 2026: both Render workers on `21ba74d`

Release source: `21ba74d` on `main`, deployed from the Render dashboard with Manual Deploy → Deploy latest commit (Auto-Deploy is off for both).

- **deephaus-extraction-worker** (`srv-d9eomddaeets73bkpk0g`): deploy `dep-dbpl5cc9v7es73f7fdfg`, live at 17:23 UTC; previously `e27ec6e` (#42, November 4). It now runs the study reminder loop from #69, so reminders chosen by the dispatcher are sent in production for the first time. No new settings: the loop uses the existing `EXTRACTION_WORKER_SECRET`.
  - Production's CDN log shows `POST /api/internal/notifications/dispatch` answered 200 from 17:23:08 UTC.
  - **Found:** both app-calling loops (account deletion and reminders) call the app every 3 seconds, not once a minute. `index.ts` spread the whole worker config into them, and its `pollMs` is the extraction job interval (`EXTRACTION_WORKER_POLL_MS`, 3000). The account-deletion loop had been doing this since it was added (about 1,000 calls an hour); with reminders it is about 2,400 calls an hour, roughly 1.7 million a month. Fixed by #77 (`93c3a1e`): the loops now get only the app address and secret. Deployed to the extraction worker as `dep-dbpl8rjl550s73dm6ps0`, live at about 17:30 UTC. From then on production's CDN log shows both `/api/internal/notifications/dispatch` and `/api/internal/account-deletion` called once a minute (gaps of 60 to 61 seconds, every response 200), where they had been called every 3 seconds.
- **deephaus-anki-worker** (`srv-d8i35pnlk1mc73fnuqig`): deploy `dep-dbpl5mt9fdbs73f7quc0`, live at 17:23 UTC; previously `d425af4` (about October 16). It now writes FSRS-7 memory into background Anki exports (the open item from the November 6 FSRS-7 release). The log shows it connected to production Supabase, polling every 5000 ms. No export was run to check it.
- **Validation:** typecheck for both workers and the extraction worker's tests on `21ba74d`; the Docker images were built by Render (no Docker on the release machine).

Rollback reference: Render's Rollback on `e27ec6e` (extraction) and `d425af4` (Anki). Rolling the extraction worker back stops reminders again; no schema or data changes.

## Production release — November 10, 2026: test reminder hint, card moves stop touching cram

Release source: `09b584e` on `main` (merge of #72), deployed as an isolated snapshot to hosted staging, then production.

- **#72: Settings says when a test reminder can be missed.** After "Send a test" to a browser that was turned on less than two minutes earlier, Reminders now says such a browser can miss its first reminder and to send another after half a minute. Otherwise it says the reminder should appear within a few seconds.
- **#76: moving cards no longer updates `cram_plan_items`.** That table was dropped by the Exams migration, so the update failed (quietly) on every move.
- Everything else since `89b6778` is the extraction worker (#77, already deployed on Render) and docs. No migrations, environment variable or PowerSync changes.
- **Not in this release:** #75 (withdraw other suggested fixes once one is applied in Explain) is still open.
- **Validation:** CI "checks" green on the #72 head `f4a9c51`. On `09b584e`: the reminders and card-batch tests (16/16) and the web typecheck.
- **Hosted staging:** `dpl_8hMVsb72BRcDmJy1JNK4679daTNi`, release ID `09b584e`, signed in with the staging test account.
  - Served scripts carry `09b584e`. Exams list, options, preview, create, queue and delete answered as before; `/cram` lands on `/exams`; the old cram API is 404; no failed requests or console errors.
  - One exam answer from the study screen was recorded with `context = 'exam'` and a response time.
  - In headless Chrome, Settings → Reminders → Turn on → Send a test showed the new notice. The server reported every test push accepted by Google's push service, but arrivals were slow this time: in a probe sending one every 10 seconds, only 1 of 12 arrived, 116 seconds after subscribing (the November 10 morning run had every push from 26 seconds on). No push code has changed since that run, so this points at the push service or headless Chrome; it was not looked into further. The device was turned off and removed afterwards.
- **Web/API:** `dpl_m96PDBRAyRrD5eTqBwgSefVJ9x92`, release ID `09b584e`, offline media disabled, promoted to https://www.deephaus.ai at about 17:48 UTC on November 10.
  - `/`, `/login` and `/pricing` return 200; `/exams` and `/settings/reminders` redirect to login; `/api/exams` and `/api/notifications/settings` return 401 unauthenticated.
  - Served scripts carry `09b584e`.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` returned three records and no errors right after promotion.

Rollback reference: web `dpl_9YhX1siChGictTHUMsVHCYHoxmsP` (source `89b6778`). No schema or data changes.

## Production release — November 10, 2026: Explain withdraws other fixes once one is applied

Release source: `8a4ee17` on `main` (merge of #75), deployed as an isolated snapshot to hosted staging, then production.

- **#75: an applied fix shows its text once, and applying one fix withdraws the others on offer.** `POST /api/cards/{id}/explain/apply` now clears the explanation's own `card_issue` and drops pending suggestions from other follow-up replies, for either kind of fix; applying the explanation's own fix keeps the follow-up thread instead of dropping it. The web panel shows an applied fix without the struck-through "old" text.
- **Phone:** the matching change to `explain-sheet.tsx` is not in a TestFlight build yet (build 17 predates it). The route change reaches the phone already, since it calls the same server.
- Nothing else changed since `09b584e` apart from docs. No migrations, environment variable, worker or PowerSync changes.
- **Validation:** CI "checks" green on the #75 head `9b24ec6`. On `8a4ee17`: the explain route and panel tests (20/20) and the web typecheck.
- **Hosted staging:** `dpl_9nRczRGHfsN9SfES6xsbeg58PqRG`, release ID `8a4ee17`, signed in with the staging test account, on "What does pepsin do?" with its answer temporarily set to "Digests starch into sugars.":
  - Explain was marked changed, so a new explanation was written; it carried its own suggested fix.
  - "Fix card" returned a fix in the conversation; Apply changed the card, the explanation stayed, and the panel then had one suggested fix (the applied one), no struck-through text and no Apply button left on offer. Closing and reopening Explain showed the same.
  - From the server, the explanation's `card_issue` was cleared and the follow-up's fix was marked applied.
  - No console errors or failed API requests (only aborted route prefetches). Two credits used.
  - Staging data: the card's front and back were put back to the original, which marks its saved explanation as changed again.
- **Web/API:** `dpl_4woG8DcWanqr8VhQzkY9DdeJDKrf`, release ID `8a4ee17`, offline media disabled, promoted to https://www.deephaus.ai at about 17:56 UTC on November 10.
  - `/`, `/login` and `/pricing` return 200; `/review` and `/exams` redirect to login; `POST /api/cards/{id}/explain/apply` returns 401 unauthenticated.
  - Served scripts carry `8a4ee17`.
  - No authenticated request was made in production.
- **Runtime logs:** `vercel logs --deployment` showed no errors right after promotion.

Rollback reference: web `dpl_m96PDBRAyRrD5eTqBwgSefVJ9x92` (source `09b584e`). No schema or data changes.

## Production release — November 11, 2026: launch blockers, voice prompts, QA fixes

Release source: `77f55dc` on `main` (merge of #81), deployed as an isolated snapshot to hosted staging, then production. Production was on `8a4ee17`, so this release also carries #78 (QA fixes and narrow-layout fixes) and #79 (voice prompts). #80 is phone-only.

- **#81 launch blockers:**
  - Server errors go to PostHog error tracking (`apps/web/src/instrumentation.ts` had been stranded at the repo root).
  - `GET /api/health` with Render worker heartbeats.
  - Security headers, plus a report-only CSP logged by `/api/csp-report`.
  - The per-minute AI limit on Assistant, source search/preview and card rewrites.
  - 13+/Terms confirmation at signup.
  - Card helpers moved off `gpt-4o-mini`, and transcription moved from `whisper-1` to `gpt-transcribe` (video transcripts lose their time markers).
  - The account-deletion fence fix.
  - The EU/UK analytics consent banner.
  - Turnstile support, off until keys are set.
- **Migrations:** `worker_heartbeats` and `deletion_fence_allows_cascades`, applied with the Supabase migration tool to staging (`cktvxmclcxtymkozciaw`) and then production (`rdfijwmxlyvykcnxfurd`) on November 11. Both are additive or a function replacement.
- **No environment variable changes.** `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is unset, so no CAPTCHA widget shows, and Supabase CAPTCHA protection stays off.
- **Validation:** CI "Launch checks" green on the #81 head `323dae9`. Locally on the same tree:
  - Typecheck across 28 tasks, web lint (6 existing warnings).
  - Web 657 tests, launch 85 + 274, phone 159.
  - Live OpenAI calls: `gpt-transcribe` on a 16-second prompt and a 27-minute lecture (full coverage), and the helper model on its OpenAI stand-in.
- **Hosted staging:** `dpl_H8iSsuofGtpedkfvBe3qGcwx1zoD`, release ID `77f55dc`, signed in with the staging test account.
  - Security and report-only CSP headers are present.
  - `/api/health` shows the database ok and workers down (staging has no Render workers).
  - The Assistant hint answered (Haiku path), and voice transcription returned the spoken text.
  - Malformed JSON to `/api/projects` gave a 400 with a plain message.
  - Signup shows the age/terms checkbox with Create account disabled, and no Turnstile widget.
  - Dashboard and Exams loaded with no console errors.
- **Web/API:** `dpl_9FTEDQEJFxCugm4cuUTB2M6fS2Dn`, release ID `77f55dc`, offline media disabled, promoted to https://www.deephaus.ai on November 11.
  - Served scripts carry `77f55dc`, and the security headers are present.
  - `POST /api/voice/transcribe` returns 401 unauthenticated.
  - `/api/health` returns 503 with the database ok, until the workers send heartbeats.
  - No authenticated request was made in production.
- **Runtime logs:** request logs for the new deployment showed no 5xx apart from the expected `/api/health` 503.
- **Render workers:** redeployed on November 11 with "Deploy latest commit" (`8baab7f`, same worker code as `77f55dc`): extraction `dep-dbq8v4e7bikc73daoneg`, Anki `dep-dbq8v9u7bikc73dap6c0`. Within a minute of going live `/api/health` returned 200 with the database and both workers ok.

Rollback reference: web `dpl_4woG8DcWanqr8VhQzkY9DdeJDKrf` (source `8a4ee17`). Rolling back leaves both migrations in place, which is safe: the old build doesn't call the heartbeat functions, and the fence change only lets cascade updates through.

## Production release — November 11, 2026: ElevenLabs read-aloud, Turnstile widget

Release source: `0003e93` on `main`. Contents: #82 (`a20f7ff`) and #83 (`0003e93`).
- **#82:** read-aloud moves from OpenAI `gpt-4o-mini-tts` (shuts down January 6, 2027) to ElevenLabs `eleven_v4_turbo`.
  - Price is 1 credit per started 40 characters.
  - The OpenAI voice names that older phone builds send map to the new voices.
  - The privacy policy now names Anthropic, ElevenLabs and Cloudflare Turnstile.
- **#83:** the sign-in, sign-up and reset forms stay usable when the Turnstile widget fails, and Supabase CAPTCHA errors read plainly.

**Environment changes (both Vercel projects, Production):**
- `NEXT_PUBLIC_TURNSTILE_SITE_KEY`: Config. Cloudflare widget "DeepHaus sign-in" covers www.deephaus.ai, deephaus.ai, deephaus-staging.vercel.app and localhost, in Managed mode.
- `ELEVENLABS_API_KEY`: Secret, key "DeepHaus web" (Text to Speech, read Voices).
- Supabase CAPTCHA protection is still **off**. The Turnstile secret has not been entered anywhere yet.

**Validation:**
- CI green on both PRs. On the merged tree: web typecheck, web 659 tests, and `tests/launch/speech.test.ts` (6).
- Live ElevenLabs:
  - All eight voice IDs exist with the labelled gender and accent.
  - English, French and German clips transcribed back word for word.
- Turnstile:
  - Passes without a click in real Chrome and in the DeepHaus Staging desktop app (checked by Luke).
  - Fails with error 600010 only in the Claude app's embedded browser pane.

**Hosted staging:** `dpl_Ce1EbDj3EpzceuBdhKSBYHoxejqu`, release ID `0003e93`.
- `/api/health` returns 503: no workers on staging, as expected.
- The speech route returns 401 when signed out.
- The privacy page shows the new date.
- Signed-in speech check, run on the local server against staging Supabase with the same code: 201, 46 characters charged 2 credits (settled), legacy voice `nova` mapped to `lily`, and a 54 KB MP3 stored in `card-media`.

**Web/API:** `dpl_7xr8bGHSBubT8btLhgwFsYoX1Uwj`, release ID `0003e93`, offline media disabled, promoted to https://www.deephaus.ai on November 11.
- `/api/health` returns 200 with the database and both workers ok.
- The speech route returns 401 when signed out.
- The sign-up page renders the Turnstile widget.
- Request logs for the new deployment: no 5xx, and no error-level runtime logs.

Rollback reference: web `dpl_9FTEDQEJFxCugm4cuUTB2M6fS2Dn` (source `77f55dc`). Rolling back restores OpenAI read-aloud until January 6 and removes the widget. No database change was made.

**Still open for Turnstile:**
1. A phone build with `EXPO_PUBLIC_TURNSTILE_ENABLED=1`.
2. Then Luke enters the Turnstile secret in Supabase Auth → CAPTCHA for production only. Staging stays off so scripts can still sign in.

## Staging TestFlight — November 11, 2026: build 20, phone Turnstile step on

- **Build:** build 20, EAS `a5dcfa6c`, submission `bdcf7f4e`.
- **Source:** `86db28c` on `claude/phone-turnstile` (PR #84; `main` plus the change below). Build 20 also carries everything since build 19 (`8f7e32e`) that touches the phone, including ElevenLabs pricing and voices in the speech modal (#82).
- **Change:** `EXPO_PUBLIC_TURNSTILE_ENABLED=1` in the `staging-testflight` and `production` EAS profiles.
  - Password sign-in, sign-up, magic links and resets open `https://deephaus-staging.vercel.app/captcha` in a browser sheet, and the token comes back on `deephaus-staging://captcha`.
  - Staging Supabase CAPTCHA is off, so the token is ignored.
- **Next:**
  1. Add build 20 to Staging QA.
  2. Luke checks email sign-in on the phone.
  3. Merge #84.
  4. Then Supabase CAPTCHA on production only.

## Staging TestFlight — November 11, 2026: build 21, crash on send and stuck sync fixed

- **Build:** build 21, EAS `c2c0ee22`, submission `015ebb71`.
- **Source:** `1ff8fce` on `claude/phone-sync-generation-fix` (PR #85 merged with `main` at `7f51a99`, so it keeps build 20's Turnstile step).
- **Changes (PR #85):**
  - Sending a prompt from the home composer no longer crashes the app. The voice prompt hook's cleanup read the expo-audio recorder after it was released (since #79, build 19), so no generation request was sent.
  - A queued `card_reviews` write with no due date (undo from builds before 960c7f9) now removes the schedule instead of being rejected forever and blocking every upload behind it.
  - An interrupted topic, notes or link asks to be sent again rather than for a file. HTML error pages are no longer shown as error text.
- **Next:**
  1. Add build 21 to Staging QA.
  2. Luke installs it; "Sync failed · 102 pending" should clear on its own.
  3. Merge #85.

## Hosted staging — November 12, 2026: card media and voice uploads from the phone

- **Deployment:** `dpl_7zotQSNPqoT9u6R6vKTx2iTLrZCg`, release ID `185ed37`, aliased to https://deephaus-staging.vercel.app. It replaces `dpl_9ZPb9pHS5xQoKpiXPCJXC9FNNzDD` (`7c418aa`).
- **Source:** `185ed37` on `claude/staging-release-2026-11-12`. This is the previous staging source `7c418aa` merged with `main` at `9791745`, so staging still carries open PR #87 (lighter sign-in), which is not on `main`.
  - #88 (`271bd53`): the card media route accepts the phone's untyped uploads. Parts with no type, `application/octet-stream` or `text/plain` are identified by their bytes, then their extension, and stored under that type. Audio clips from the phone had been rejected with 400 "Unsupported file type". The phone also sends a real type from the next build on.
  - #86 (`9791745`): already on staging through `7c418aa`.
- **Validation:**
  - CI green on #88. On the merged tree: web typecheck and web tests (691).
  - Signed in as the staging test account, a phone-style upload (part with a filename and no Content-Type) of an m4a returned 201, kind `audio`, stored as `audio/mp4`. The test object was removed afterwards.
  - An untyped `notes.txt` part still returns 400.
  - `/api/health`: database ok, workers down, the same as on the previous staging deployment.
- **Not released to production.**

## Production release — November 12, 2026: lighter sign-in, phone uploads, sync fix

Release source: `6252811` on `main`. Contents since `0003e93`: #84 (phone Turnstile step), #85 (phone crash on send and stuck review uploads), #86 (voice recordings sent as `text/plain`), #88 (untyped card media uploads) and #87 (lighter sign-in).
- **#87:** sign-in and sign-up are Apple, Google, or an emailed code, which works on any device; the email keeps a link as a fallback. Passwords stay available. Deleting an account now runs straight away instead of waiting for the worker, so the same email can sign up again. Clearer messages for the hourly email cap. The phone ignores autofill's duplicate code checks (single-use codes were checked twice, and the phone showed an error over a sign-in that worked).
- No database migrations, no `render.yaml` change, no new web environment variables.

**Supabase production (dashboard, before the deploy):**
- Custom SMTP through Resend: DeepHaus <noreply@deephaus.ai>, `smtp.resend.com:465`, API key `supabase-auth-production` (sending only, deephaus.ai), entered by Luke. Email rate limit 100 an hour (the built-in sender allowed about 2). Staging has the same setup with key `supabase-auth-staging`.
- Magic Link and Confirm signup templates replaced with `supabase/templates/*.html`, subject `Your DeepHaus code: {{ .Token }}`. The link stays in both emails, so older clients keep working.
- Google provider client IDs now list the web client plus both iOS clients, as on staging. Apple already listed `com.deephaus.app`. Skip nonce checks stays off. CAPTCHA protection is still off.

**Validation:**
- CI green on #87. Phone 161 tests, web 667 plus the account deletion and account route tests, launch auth tests 5; web and phone typecheck clean.
- On Luke's iPhone (local Release Staging build): Apple, Google, and email code sign-in and sign-up; delete then sign up again with the same email; code arrives through Resend; one `/verify` call per sign-in after the autofill fix.

**Hosted staging:** `dpl_2kwMxT5XStzsBbTQJfcHwFfrVR51`, release ID `6252811`.
- `/login` and `/signup` show "Continue with email"; scripts carry the release ID.
- Signed-in Explain hint 200; malformed JSON 400; `/api/health` 503 with workers down, as always on staging.

**Web/API:** `dpl_CoaeVbSzjRKCAwovi5Y1LWaw1YCh`, release ID `6252811`, offline media disabled, promoted to https://www.deephaus.ai on November 12 (~21:20 UTC).
- `/login` and `/signup` show "Continue with email"; scripts carry the release ID.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the first minutes: 69 requests on the new deployment, all 200, no 5xx.

Rollback reference: web `dpl_7xr8bGHSBubT8btLhgwFsYoX1Uwj` (source `0003e93`). Rolling back brings back the password-first forms; the code templates and SMTP can stay, since their emails still carry the link.

**Still open:**
1. A production phone build with #87 (native Apple and Google, email codes). App Store builds need the `com.deephaus.app` iOS Google client, which production now trusts.
2. Resend is on the Free plan (about 100 emails a day, 3,000 a month); move to pay-as-you-go before launch traffic.
3. Turnstile: Luke enters the secret in production Supabase once a phone build that sends tokens is live.

## Production release — November 14, 2026: every card on FSRS-7, Anki-style review order

Release source: `6d51a58` on `main`. Contents since `6252811`: #89.
- **FSRS-7 for every card:** cards still on FSRS-6 memory (no complete review history) are converted when they are graded, shown, or imported from Anki. Difficulty is kept, the fast and slow traces get a ratio by state, and stability is solved so 90% recall lands on the same day FSRS-6 predicted, so no due date moves. Anki imports replay a complete review log, otherwise they convert.
- **Review order settings** (study defaults plus a per-deck override): space out sibling cards (on by default), new cards after, mixed with, or before reviews, review order by due date, lowest recall, or random, and an optional daily review limit. Deck counts on the web, the dashboard and the phone use the same rules.
- **Phone:** new cards per day and the review limit are typed numbers; desired retention is a slider that marks 90% as recommended. The web slider marks it too.
- Migration `20261112150000_review_order_settings.sql` (four columns on `user_study_settings`, `get_study_deck_summaries` with new counts and a `p_project_ids` filter). PowerSync syncs the four columns. No `render.yaml` change, no new environment variables.

**Order:** production migration (Supabase MCP, ledger `20261114193339`; function body md5 matches staging, a three-parameter named call as the old build makes it returned 132 decks), then production PowerSync ("Development") v8 `6268` (draft SHA-256 matched `powersync/sync-streams.yaml`, validated, deployed 57 s, Active, no issues), then the web.

**Validation:**
- CI green on #89. Scheduling 90 tests, anki-import 3, web 687, launch 291, local-db 47, phone 181 on the combined test build; web and phone typecheck clean. Postgres and SQLite deck counts agree on the same scenario.
- On Luke's iPhone (local Release Staging build with main's #87 and the uncommitted side menu outline and Home Up next work): Settings and deck sheet controls, approved.

**Hosted staging:** `dpl_CavNhiLzz9vvMhT6HD8F9CCtdRK7`, release ID `6d51a58`. Staging migration and PowerSync v7 `31ea` went out on November 12.
- Signed-in API check with the staging test account: review order read, saved (limit 7, lowest recall first) and restored; 14 deck summaries; a deck queue returns `reviews_held_back`; scripts carry the release ID.

**Web/API:** `dpl_EFbQwnnTgBe9p3GkSSjWWWJKRpUU`, release ID `6d51a58`, offline media disabled, promoted to https://www.deephaus.ai on November 14 (~19:41 UTC).
- `/login` and `/signup` 200, scripts carry the release ID; `/api/fsrs/settings` 401 signed out.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the first minutes: 72 requests on the new deployment, no 5xx (one 401 and one 307 from the signed-out checks).

**Anki worker:** `srv-d8i35pnlk1mc73fnuqig` deployed to `6d51a58` from the Render dashboard (was `8baab7f`), live in 1 min 20 s. The extraction worker doesn't use the scheduling package and stays on `8baab7f`.

Rollback reference: web `dpl_CoaeVbSzjRKCAwovi5Y1LWaw1YCh` (source `6252811`). The migration is additive and the old build reads the new function by parameter name, so rolling back the web needs no database change; the PowerSync columns are harmless to older phones.

**Still open:**
1. A phone build with #89 (TestFlight), and with the side menu outline and Home Up next once those are committed.
2. Everything still open from the November 12 release.

## Production auth setting — November 14, 2026: Turnstile CAPTCHA on

- Supabase production → Authentication → Attack Protection: CAPTCHA protection on, provider Turnstile by Cloudflare, secret from the "DeepHaus sign-in" widget (entered by Luke). Staging stays off so scripts can sign in.
- Safe now because no production iPhone binary exists (TestFlight builds use staging), and every web path sends a token: password sign-in, email codes, and password reset. The desktop app loads the website.
- Checks: a password attempt with a made-up email and no token returns `captcha_failed` ("no captcha_token found"); Luke signed in on www.deephaus.ai afterwards.
- Effect: anything that signs in to production without the widget (scripts, embedded browsers where Turnstile fails with 600010) is refused. Apple and Google sign-in are not checked. To undo, switch the toggle off on the same page.
- Phone production builds already send tokens (`EXPO_PUBLIC_TURNSTILE_ENABLED=1` in the `production` EAS profile since #84), through `/captcha` on the website.

## Production release — November 25, 2026: dropdown labels

Release source: `3d027bd` on `main`. Contents since `6d51a58`: #93.
- Dropdown triggers on the bench filter, Home tools and the Insights deck picker use an 18px line height instead of 1, so labels like "Haus 5.5 · High" and "Progress" no longer clip descenders. The triggers have fixed heights, so nothing moves.
- Web only: three CSS lines. The rest of the range was phone code and docs. No migration, no PowerSync change, no new environment variables, no worker change.

**Validation:** CI green on #93 and on `main`. Local dev against the staging backend.

**Hosted staging:** `dpl_7tTYjdnJ9R3NwEzKzKWgP7jQGoLr`, release ID `3d027bd` in the served scripts. `/`, `/login` and `/signup` 200, no 5xx. The signed-in pages were not opened: the sign-in form shows an interactive Turnstile check.

**Web/API:** `dpl_DSgep54t62NVnxa9Ki1PsTMkCS3H`, release ID `3d027bd`, offline media disabled, promoted to https://www.deephaus.ai on November 25.
- `/`, `/login` and `/signup` 200, `/api/fsrs/settings` 401 signed out; scripts carry the release ID.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the first minutes: 99 requests on the new deployment (96×200, 2×304, 1×499), no 5xx.
- The three controls, rendered on the signed-out page with the committed CSS, measure 18px line height with no clipped text at 32/32/36px tall. The signed-in Home, Decks and Insights pages were not checked.

Rollback reference: web `dpl_EFbQwnnTgBe9p3GkSSjWWWJKRpUU` (source `6d51a58`). Superseded on November 26 by `ba332f3`.

## Production release — November 26, 2026: study top bar and Explain panel restyled like Decks

Release source: `ba332f3` on `main`. Contents since `3d027bd`: #95.
- The study page's Explain, Hint and Edit panels use the floating Decks/Cards side panel (pill header, serif gist, sentence-case labels, Q/A rows for follow-ups, Rewrite/Copy/Add a card in a ⋯ menu, slim footer).
- The study top bar drops its rule for a two-line heading, a rounded progress bar and Hint/Explain + Edit as a segmented control.
- Small fixes: a double-click on Explain can't trigger Fix card, Escape closes an open menu without closing the panel, the asked question shows while the answer loads, a failed write keeps its retry button, suggested fixes render formatting, and on narrow windows the panel no longer slides under the sidebar.
- Web only. No migration, no PowerSync change, no new environment variables, no worker change.

**Validation:** CI green on #95. Web tests 698/698, typecheck and lint clean. Local dev against the staging backend in Chrome at 1440–320px and dark mode with stubbed Explain responses. Not run: real AI answers, applying a fix, exam sessions, the e2e specs.

**Hosted staging:** `dpl_6wyHzpGHKJAsDkVCxyoDPjC2o5ot`, release ID `ba332f3` in the served scripts. The signed-in study page was not opened on hosted staging: its sign-in form shows an interactive Turnstile check.

**Web/API:** `dpl_2vXmgqpAWm3KadH6njCzbv3rJAry`, release ID `ba332f3`, offline media disabled, promoted to https://www.deephaus.ai on November 26.
- `/` and `/login` 200, `/decks` 307 signed out; scripts carry the release ID.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the first minutes: 69 requests on the new deployment, no 5xx (one 307, one 404).

Rollback reference: web `dpl_DSgep54t62NVnxa9Ki1PsTMkCS3H` (source `3d027bd`). UI-only, so rolling back needs no other change. Superseded on November 26 by `43bdf1e`.

## Production release — November 26, 2026: finishing a deck and Study more

Release source: `43bdf1e` on `main`. Contents since `ba332f3`: #96.
- The page after the last card is a checkpoint in the day: one main button (the next deck with cards, or Done when nothing is left), a summary counted by card, the decks left today (four, then "N more"), and Study more only when it has cards behind it: look over missed cards (ungraded, with Explain and Fix card), learn 5/10/20 more new cards today, finish cards being learned, study tomorrow's cards early, make new cards.
- Special pages for a short session's goal, the daily review limit, every card seen, exam sessions, cards back within the hour, and a deck opened with nothing due. Undo works on every end page.
- New `GET /api/study/finish` (and its local replica) and review queue options `newLimit`, `allReviews`, `ahead`, `learning` on `/api/decks/{id}/review`. "Study ahead" on Decks is now "Study more"; Home's caught-up card has a Study more button.
- Web and phone code. No migration, no PowerSync change, no new environment variables, no worker change.

**Validation:** Web tests 698/698, launch 329/329, phone 181/181, scheduling 97/97; web and phone typecheck and web lint clean. Local dev against the staging backend in Chrome (real sessions plus mocked limit/soon/done states, dark, narrow) and on the iOS simulator. Not run: the phone's Study more sheet, an active exam with cards ready, the e2e specs.

**Hosted staging:** `dpl_CBzRwo5PaVdyTYctXwvPNzwMxSnN`, release ID `43bdf1e` in the served scripts. Signed in through the API with the staging test account (the form shows an interactive Turnstile check): `/api/study/finish` 200 with 15 decks; `newLimit=15` raised the session's new-card limit; `ahead=1` on two decks with nothing due returned exactly their `ahead` counts (2 and 1).

**Web/API:** `dpl_BWMDcnFqW7AB2oJCrcteFLvYPfY2`, release ID `43bdf1e`, offline media disabled, promoted to https://www.deephaus.ai on November 26.
- `/` and `/login` 200, `/api/study/finish` and `/api/study/decks` 401 signed out; scripts carry the release ID. One early `/api/study/finish` 404 right after promotion, 401 on every request since.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the last 15 minutes: 101 requests, no 5xx. The signed-in pages were not opened on production.

Rollback reference: web `dpl_2vXmgqpAWm3KadH6njCzbv3rJAry` (source `ba332f3`). Phone builds from this release read finish numbers locally when a server lacks `/api/study/finish`, so rolling back the web needs no other change. Superseded on November 26 by `95a414c`.

## Production release — November 26, 2026: phone on-card editor, Next card, split card rows and card sort

Release source: `95a414c` on `main`. Contents since `43bdf1e`: #97.
- Phone: the card page and study's Edit card share one on-card editor (centred serif question and answer, no boxes, a type/deck line, a details sheet for tags, Active and Delete; Make blank first in the keyboard bar; occlusion editor restyled). New cards get Next card, which saves and opens another card of the same type in the same deck; fill-in cards need a blank first.
- Web and phone: card lists show question and answer side by side, cloze blanks are numbered, and the card browser can be sorted (deck order, newest, oldest, A–Z, due, lapses, difficulty) through `sort` on `/api/browse/cards` and the phone's local query.
- **Migration** `20261117000000_browse_cards_sort.sql`: replaces `browse_cards` with a version taking an optional `p_sort` (default `'deck'`), so calls from older builds still resolve. Applied to staging and production before each deploy. No PowerSync change, no new environment variables, no worker change.

**Validation:** CI green on #97. Locally on `95a414c`'s tree: package builds, web and phone typecheck, web lint, web tests 698/698, local-db tests, launch 329/329, phone 181/181. iOS simulator against staging: Next card for front/back and fill-in cards from Home and the deck page, details sheet, study Edit card, occlusion editing, dark mode. A Release Staging build of this code is installed on a real iPhone. Not run: Android, VoiceOver, the e2e specs.

**Hosted staging:** `dpl_HeQrBSWZyztzXJez1Xgku5p6xnrb`, release ID `95a414c` in the served scripts. Signed in through the API with the staging test account: `/api/browse/cards` 200 with no sort and with `sort=due`, `alpha` and `newest`, each in a different order (617 cards). On the database, `browse_cards` answered both the old six-argument call and the new one with `p_sort`.

**Web/API:** `dpl_9XpZ165shbEuVCjbsnXfJXLnezHq`, release ID `95a414c`, offline media disabled, promoted to https://www.deephaus.ai on November 26.
- `/` 200, `/api/browse/cards?sort=due` 401 signed out; scripts carry the release ID.
- `/api/health` 200 with the database and both workers ok.
- Production `browse_cards`: one version, old and new calls both return rows.
- Request logs for the first minutes: 69 requests on the new deployment, all 2xx. The signed-in pages were not opened on production.

Rollback reference: web `dpl_BWMDcnFqW7AB2oJCrcteFLvYPfY2` (source `43bdf1e`). The new `browse_cards` still accepts the old call, so rolling back the web needs no database change. No TestFlight build of the phone side yet.

## Production release — November 26, 2026: Decks side pane and Select all

Release source: `2641a74` on `main`. Contents since `95a414c`: #100, #102.
- Web: a deck no longer has its own page. Study settings, Sharing and the full Review forecast open in the Decks side pane (`/decks?deck=<id>&panel=settings|sharing|forecast`), and `next.config.ts` 307-redirects `/decks/:id` there (`/decks/:id/study` unchanged). `GET /api/decks/[id]/summary` also returns `studySettings`, the full publication and the latest generation job (#100).
- Web: Cards and Decks offer Select all beside the list count (Clear selection once every row is selected) and in the bulk bar, and Cmd/Ctrl+A works anywhere outside a text field or dialog. On Cards "all" is the loaded rows (pages of 50); on Decks, every deck the search and filters leave (#102).
- No migration, no PowerSync change, no new environment variables, no worker change. `main` gained #99 and #98 (phone only) while this was released; neither touches the web snapshot.

**Validation:** CI green on #102. On `2641a74`'s tree: package builds, web typecheck, web lint (no errors), web tests 700/700. Headless Chrome on the local server against staging: Select all on Cards (50 of 639 loaded) and Decks (18 of 18), bulk tag/untag on 50 cards, Study together with 18 decks, Cmd/Ctrl+A from the page body.

**Hosted staging:** `dpl_7F5UppkXuz5YKiPpvbW7U8MUUmqX`, release ID `2641a74` in the served scripts. Signed in through the API with the staging test account: `/api/browse/cards` 50 of 639; `/api/browse/batch` tag and untag on those 50 ids, 200 with `updated: 50` each; `/api/decks/:id/summary` 200 with `studySettings`, `publication` and `job`; `/decks/:id?panel=settings` 307 to `/decks?panel=settings&deck=:id`. The #100 session also signed in through a session cookie and drove the Decks pane in headless Chrome with no console errors: settings, sharing and forecast views with `?panel=`, a "Use global defaults" save (restored), `/cards?deck=<id>` listing 381 cards, and `/decks/<id>/study` with "Back to deck" pointing at `/decks?deck=<id>`. That session's earlier staging deploy `dpl_E5AnLZfFtThxDusbczoa5myCo9Q8` (`7c30010`, #100 only) was superseded by this one. Superseded on staging by another session's `cb3d7a6` (same web code).

**Web/API:** `dpl_ErmzeaHUVBBNfvBFfwc9V59z6sSN`, release ID `2641a74`, offline media disabled, promoted to https://www.deephaus.ai on November 26.
- `/` and `/login` 200, `/cards` and `/decks` 307 to `/login` and `/api/browse/cards` 401 signed out; `/decks/:id` 307 to `/decks?deck=:id`; scripts carry the release ID.
- `/api/health` 200 with the database and both workers ok.
- Request logs for the first minutes: 74 requests on the new deployment, 71 2xx and 3 3xx, no 5xx. The signed-in pages were not opened on production.

Rollback reference: web `dpl_9XpZ165shbEuVCjbsnXfJXLnezHq` (source `95a414c`). No database change, so rolling back the web needs nothing else. Superseded on November 26 by `daa3b3d`, then `72ff338`.

## Phone release — November 26, 2026: grouped card editor and flat card list rows (phone only)

Release source: `cb3d7a6` on `main`. Contents: #99, #98. Phone only: no web, API, migration, PowerSync, environment or worker change. Production web `dpl_ErmzeaHUVBBNfvBFfwc9V59z6sSN` (`2641a74`, recorded above) carries the same web code as `cb3d7a6`, so no web deploy of its own.
- #99: the phone card page and study's Edit card become a grouped form. Front/back cards show Front and Back; fill-in cards show Text and Extra. Tags are edited in place, then Details (Type, Deck, Active) and Delete card. The header's right button opens Preview, which starts on the question with Show answer. Next card stays in the keyboard bar on new cards. Phone card lists use flat rows: question, grey answer, and a meta line with type, blank or label count, first tag and deck.
- #98: the swiped study card keeps its top below the header.

**Validation:** CI green on #99. On `4e931b8`'s tree: package builds, web and phone typecheck, web lint, web tests 700/700, local-db tests, launch suite, phone 181/181; `cb3d7a6` adds only `swipe-grade-card.tsx`. iOS simulator against staging: front/back and fill-in cards, inline tags, Details, Preview with Show answer, study Edit card, card lists. A Release Staging build of #99 with #98 is installed on a real iPhone. Not run: Android, VoiceOver, the image occlusion editor on screen.

**Hosted staging:** `dpl_5prJVGA8w14L3CcGvg5sXPjmGtcu`, release ID `cb3d7a6` in the served scripts (replaced `dpl_7F5UppkXuz5YKiPpvbW7U8MUUmqX`). Signed in through the API with the staging test account: `/api/browse/cards` 200 with and without `sort`.

**Phone:** no TestFlight build yet; testers get these changes only from the next build.

## Production release — November 26, 2026: one card editor design, launch measurement, study panel across cards

Release source: `72ff338` on `main`. Contents since `2641a74`: #94, #101, #104 (plus #99 and #98, phone only, recorded above).
- #104 (web): the Create page's card editor (also the deck Cards tab's) is now the floating panel the Cards and Study pages use: deck-style heading, serif fields, pill tags, a quiet Source section, and Make a mnemonic / Regenerate from source / Delete in a ··· menu. It renders on `<body>`, so the app sidebar no longer covers it on a phone. The Cards and Study editors gain Make a mnemonic and Regenerate from source (with Undo) and the linked source with View in source (opens `/create?deck=…&source=…&card=…`); the Study editor can edit tags. `GET /api/cards/[id]/source` takes `?image=0` to skip the PDF/PPTX page render and returns the card's own `quote`.
- #101 (web and phone): the Missed pill is gone, the study panel stays open across cards, and study shortcuts keep working while it is open.
- #94 (web and phone): PostHog measurement of purchases (RevenueCat webhook), sessions and platform, plus robots, sitemap and page metadata. Uses the existing PostHog variables.
- No migration, no PowerSync change, no new environment variables, no worker change.

**Validation:** On #104 merged with `main` at `9ba85a7` (the tree of `72ff338`): package builds, web typecheck, web tests 707/707, eslint clean on the changed files. On the earlier merge with `cb3d7a6`: web lint (no errors), web tests 700/700, launch 329/329, e2e typecheck. Local dev against the staging backend in the built-in browser at desktop and phone widths: the Create, Cards and Study editors, the ··· menu (Escape closes the menu before the sheet), View in source on Create, Preview above the sheet, the "AI credits exhausted" notice on Make a mnemonic (card unchanged), no save on opening the Study editor. Not run: a successful Make a mnemonic / Regenerate and its Undo (the accounts used are out of AI credits), the e2e specs. CI had not finished on #104 when it was merged.

**Hosted staging:** `dpl_9x1Vue4bEWZGn3VjBNoYnhGpxExk`, release ID `72ff338` in the served scripts (replaced another session's `dpl_89fN5ggYopdu3LNFMdfyGiARikn3`, `daa3b3d`). Signed in through the API with the staging test account: on a PDF-sourced card in "Textbook trial: psych-ch1-2", `/api/cards/:id/source?image=0` 200 in 146 ms with no page image and `quote` equal to the card's `source_quote`; without `image=0`, 200 in 2.7 s with the page image. `/create`, `/cards` and `/review` 200. The editor itself was not opened on hosted staging (the built-in browser is signed out there and the form shows Turnstile).

**Web/API:** `dpl_4W1nWkkP3kRpRDmgU3fUDYSmbpDb`, release ID `72ff338`, offline media disabled, promoted to https://www.deephaus.ai on November 26 at 18:57 UTC.
- `/` and `/login` 200, `/api/cards/:id/source?image=0` 401 signed out; scripts carry the release ID.
- `/api/health` 200.
- Request logs for the first minutes: 84 entries on the new deployment: 82 × 200, one 401, one without a status; no 5xx. The signed-in pages were not opened on production.
- Before it, another session deployed `daa3b3d` (#94 on top of `2641a74`) to production as `dpl_4FUzHDk2PuXNG5emV6its7AHnH2a` at 18:51 UTC; it was live for about six minutes and is this release's rollback.

Rollback reference: web `dpl_4FUzHDk2PuXNG5emV6its7AHnH2a` (source `daa3b3d`). No database change, so rolling back the web needs nothing else (it brings back the old Create editor and the Missed pill). Before that, `dpl_ErmzeaHUVBBNfvBFfwc9V59z6sSN` (`2641a74`).

## Phone release — November 26, 2026: Undo and Hint/Explain in the study dock (phone only)

Release source: `d562f34` on `main`. Contents: #103. Phone only: no web, API, migration, PowerSync, environment or worker change. `git diff 72ff338 d562f34` touches only `apps/mobile` and this file, so production web `dpl_4W1nWkkP3kRpRDmgU3fUDYSmbpDb` (`72ff338`, recorded above) carries the same web code and there is no web deploy of its own.
- Undo and Hint/Explain move out of the study top bar into a row in the review dock, just above Show answer and the grades, with the session counts (learning · due · new, or done · left in an exam) between them. Both side slots reserve the width of their widest label at the current text size, so the counts stay centred when Hint turns into Explain; long counts shrink a little instead of being cut off.
- Hints open inside the dock (`HintCard` gains an `embedded` mode with no card chrome or close button); the Hint button stays highlighted while it is open and closes it again.
- The top bar keeps back, the title and ⋯; the counts row under the dock is gone. The phone Missed pill was already removed by #101, released in `72ff338`.

**Validation:** CI green on #103. Phone typecheck and phone tests 181/181. iOS simulator against hosted staging with the test account: front side (Undo dimmed until there is something to undo), answer side (counts stayed put when Hint became Explain), Again moving on with no pill, Undo restoring the card, and Hint opening inside the dock (the account is out of AI credits, so it showed that message rather than hints). Not run: closing the hint with a second tap, Android, an exam session, larger text sizes, a real iPhone.

**Phone:** no TestFlight build yet; testers get this only from the next build.


## Phone release — November 26, 2026: RevenueCat 11.0.5 on CocoaPods (phone only)

Release source: `b87b02e` on `main`. Contents: #106. Phone only: no web, API, migration, PowerSync, environment or worker change. `git diff 72ff338 b87b02e` touches only `apps/mobile`, `pnpm-lock.yaml` (the mobile importer and RevenueCat packages only; the web keeps `@revenuecat/purchases-js` 1.47.3) and this file, so production web `dpl_4W1nWkkP3kRpRDmgU3fUDYSmbpDb` and staging `dpl_9x1Vue4bEWZGn3VjBNoYnhGpxExk` (both `72ff338`) carry the same web code and there is no web deploy of its own.
- `react-native-purchases` and `react-native-purchases-ui` 10.4.4 → 11.0.5: iOS SDK RevenueCat 5.81.1 → 5.103.2, PurchasesHybridCommon 18.22.2 → 20.14.0. No app code change.
- Stays on CocoaPods, as RevenueCat advises for Expo apps before CocoaPods trunk stops taking new podspecs (2026-12-02). v12 will need Swift Package Manager; don't move to it until Expo and `expo-router` support SPM. Before a later v11 bump, check that its `PurchasesHybridCommon` pod is on trunk.

**Validation:** Phone typecheck and phone tests 181/181 on the branch rebased onto `db41428`; `pnpm install --frozen-lockfile`. Debug StoreKit simulator build and an unsigned Release Staging device build. Hosted staging, RevenueCat Test Store, staging test account: four prices load, a cancelled purchase shows no error, a simulated Plus purchase reached the server through the webhook and showed Plus with 3,000 credits after relaunch, Restore returned without an error. The test account now has a simulated Plus subscription. Not run: Apple's purchase sheet, a real restore, Customer Center (Manage subscription hangs when there is no management link, an older bug fixed separately in #105), Android, a signed build.

**Phone:** no TestFlight build yet; testers get this only from the next build. No production iPhone app exists yet.


## Web release — November 28, 2026: Home deck list alignment and shared date format

Release source: `976c836` on `main`. Contents: #107. Web only: no API, migration, PowerSync, environment, worker or phone change. Since `72ff338`, the only other change in the web snapshot is `pnpm-lock.yaml` from #106 (the mobile importer only).
- Home "Pick up where you left off": the due counts get a fixed-width column so their dots line up, and the date column is wide enough for the longest date.
- Last-studied dates follow the Decks page rule ("1d ago", then "Nov 9", then "Nov 9, 2025" in an earlier year) through a shared `shortReviewedDate` in `lib/decks/deck-list.ts`, instead of overflowing as `11/09/2026`.

**Validation:** Web typecheck; `lib/decks` tests 16/16. Dev site against staging with the test account: the list lines up under "All decks". To check a past-year date, one row's text was swapped for "Nov 9, 2025" in the browser; it fits the column exactly.

**Staging:** `dpl_H6rpm7CMKebGcRqeeaQ5M8oUYKkt`, release ID `976c836`. Scripts carry the release ID. `/api/health` reports the database ok and both workers down, which is normal for staging. The signed-in pages were not opened on hosted staging (Turnstile sign-in).

**Web/API:** `dpl_32e7pqM79K4JE3UhxRGZJzZqNQjo`, release ID `976c836`, offline media disabled, promoted to https://www.deephaus.ai on November 28.
- `/` and `/login` 200; scripts carry the release ID.
- `/api/health` ok, database and both workers ok.
- Request logs for the first minutes: 86 entries on the new deployment: 85 × 200, one 307; no 5xx. The signed-in pages were not opened on production.

Rollback reference: web `dpl_4W1nWkkP3kRpRDmgU3fUDYSmbpDb` (source `72ff338`). No database change, so rolling back the web needs nothing else.


## Web release — November 29, 2026: Image occlusion redesign and Anki Image Occlusion import

Release source: `5239035` on `main`. Contents: #109 (`5cf2ab3` image occlusion redesign, `91cdeda` Anki Image Occlusion import). No migration, PowerSync or environment change: the new code reads `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`, which both projects already have.
- Image occlusion: Sonnet 5.5 mask detection with labels, the panel and focus editors, new study masks, and Anki Image Occlusion export.
- Anki import: notes of Anki's Image Occlusion type (or with `image-occlusion:` shapes) become `image-occlusion` cards with their image, masks, Header and Back Extra. Review history maps Anki ord N to cloze_ord N+1. Masks in groups above C9 are left out and counted, and notes whose image is missing are skipped and counted. The web and phone import summaries show those counts.

**Validation:** CI green on #109. Launch tests 339/339 (vitest) and 85/85 (node). Web occlusion and Anki import tests 43/43.
- Test package made with Anki 26.9.4's own library and exported in both the current and legacy formats. It has hide-all and hide-one notes with rectangle, grouped, ellipse, polygon, C10 and text shapes, and C1/C2/C10 reviewed in Anki.
- Imported into staging with the test account, first from the dev site and then on hosted staging. Each import gave 2 occlusion cards, the image served, 1 shape skipped, C1/C2 FSRS state and due times kept, and the C10 review dropped.
- The study page shows the masks and the answer side reveals the group. The editor shows 4 groups.

**Staging:** `dpl_9fewx5BTdF5A6gQxfCjdbiDifB5p`, release ID `5239035`.
- Signed-in import of the Anki-made package: 201. Study page screenshots taken with a session cookie, which avoids the Turnstile sign-in.
- One card auto-detect call (Sonnet path): 200 in about 8 s, 8 correctly labelled masks.
- `/api/health`: database ok, Anki worker down, which is normal for staging.
- Test decks remain in the staging test account.

**Web/API:** `dpl_2uKkAY1vgsePsNrLSZDUAV7jJQfH`, release ID `5239035`, offline media disabled, promoted to https://www.deephaus.ai on November 29.
- `/`, `/login` and `/pricing` 200; `/decks` 307 signed out; unauthenticated `POST /api/import/anki` 401.
- Scripts carry the release ID.
- `/api/health` ok, database and both workers ok.
- Request logs: 77 entries on the new deployment, 75 × 200 plus the 401 and 307 probes; no 5xx. Signed-in pages were not opened on production.

**Workers:** the Render Anki worker (`srv-d8i35pnlk1mc73fnuqig`) imports packages over 4 MB through `@deephaus/anki-import`. It was deployed from the dashboard (Manual Deploy → Deploy latest commit, `dep-dc653uei0phs73frcf6g`, source `cc55049`, previously `6d51a58`) on November 29 around 16:26 UTC. It went Live in 1m 9s, logged that it connected to production Supabase and is polling every 5 s, and `/api/health` reports both workers ok. The extraction worker is unaffected and was not redeployed.

**Phone:** `apps/mobile` changes (occlusion editor and renderer, and the import summary line) need a TestFlight build.

Rollback reference: web `dpl_32e7pqM79K4JE3UhxRGZJzZqNQjo` (source `976c836`). No database change, so rolling back the web needs nothing else.


## Web release — November 29, 2026: Dekki name and logo

Release source: `ce04336` on `main`. Contents: #110. No API behaviour, migration, PowerSync, environment or worker change. Since `5239035`, the only other commits on `main` are release records.
- User-facing "DeepHaus" text on web and phone now says Dekki: titles and metadata, the web manifest, onboarding, settings, legal pages, emails, notifications, MCP tool text and `.well-known` names, and the Anki export description. Identifiers, `X-DeepHaus-*` export headers and desktop download file names are unchanged.
- New logo: the Dekki card mark (front-card line centred) with the name in outlined Quicksand 700 (heavier stroke, round i dot) through `BrandLockup`. Hover fan, deal-in on sign-in and a write-and-riffle loop while AI works.
- Regenerated favicon, PWA icons, `brand/dekki-mark.svg` and the share banner `brand/dekki-banner.png`.

**Validation:** Web and mobile typecheck. Web tests 717/717, mobile 181/181, launch tests 339/339 (vitest) after merging `main`. Dev site checked in light and dark; phone checked on the simulator (sidebar wordmark, working loop, home-screen icon).

**Staging:** `dpl_2cXdTYmmsHQsXvJSaFDiFQ3zFFEu`, release ID `ce04336`.
- Title "Dekki — Learn More, Study Less"; manifest and `/.well-known/mcp.json` name Dekki; no "DeepHaus" in the landing HTML.
- `brand/dekki-mark.svg`, `brand/dekki-banner.png`, `icon-512.png`, `favicon.png` 200. Scripts carry the release ID.
- Signed in with a session cookie (avoids the Turnstile sign-in): the dashboard sidebar shows the lock-up at the designed proportions (24 px mark, 15.6 px name, centres aligned), no page errors. Landing nav and `/login` show the lock-up.
- `/api/health` 503 with workers down, which is normal for staging.

**Web/API:** `dpl_6kFhSRrxKPr6xWQJ5u1v9y91uq2d`, release ID `ce04336`, offline media disabled, promoted to https://www.deephaus.ai on November 29.
- Same title, manifest, MCP metadata and asset checks as staging, all 200; scripts carry the release ID.
- `/api/health` ok, database and both workers ok.
- Request logs for the first minutes: 87 × 200 on the new deployment; no 5xx. Landing and `/login` screenshots show the lock-up, no page errors. Signed-in pages were not opened on production.

**Phone:** the phone rename, wordmark, app icon (cards only) and the "Dekki Staging" display name in `native.mjs` / `prepare-testflight.mjs` need a TestFlight build.

**Desktop:** `apps/desktop/build/icon.png` is the cards icon; it ships with the next desktop build. The desktop product name is still DeepHaus.

Rollback reference: web `dpl_2uKkAY1vgsePsNrLSZDUAV7jJQfH` (source `5239035`). No database change, so rolling back the web needs nothing else.


## Phone merge — November 30, 2026: phone image occlusion editor

Merged to `main` as `707a42c`. Contents: #111. Phone only (`apps/mobile`, plus an additive `@deephaus/api-client` change: `autoDetectOcclusion(id, draft?)` and the `added` / `engine` response fields). There is no web, API, migration, PowerSync, environment or worker change: `git diff ce04336 707a42c -- apps/web patches package.json pnpm-lock.yaml` is empty. Hosted staging (`ce04336`) and production (`ce04336`) already serve the auto-detect route that accepts the draft body (shipped in #109), so neither was redeployed.
- Card editor: Title, Picture (numbered preview, one row per card, While studying, Change picture) and Back extra sections, with Edit masks and Detect labels.
- Full-screen mask editor: Select / Box / Detect / Undo / Redo; tap to pick, drag to move, corner drag to resize; inline answer and hint fields; Own card / Join card menu. Cancel after Detect puts the old masks back on the server.
- Study: the asked label is a solid accent mask with its hint or "?"; revealed, it becomes an outline with the answer below the picture and a Show all labels toggle. Masks now line up with the picture (the frame takes the picture's aspect ratio).

**Validation:** mobile typecheck; mobile tests 181/181; checked in the iOS Simulator against staging data (select, draw, Done while typing, Detect and Undo, Cancel → Discard with the database checked, Delete, preview, dark mode). PR CI `checks` passed.

**Phone:** a local Release Staging build of `test/phone-integration-1130-io` (main `707a42c` merged with open PR #105, the subscription page fix) was installed on Luke's iPhone with `devicectl`. No TestFlight build yet.

Rollback reference: none needed for the web. On the phone, reinstall the previous local build.


## Web release — November 30, 2026: Create page workspace, card agent, large-book extraction and speed

Release source: `1e67032` on `main`. Contents: #112 (on top of #111, which is phone only). No migration, PowerSync or environment change. The extraction worker changed and was redeployed. `DECK_AGENT_MODEL` is a new optional override and is not set anywhere.
- Create page: three resizable columns (source and chat, card list, docked card panel), a source picker in place of the sources flyout and generate button, New markers with keep and review.
- Card agent at `POST /api/projects/:id/agent`: Haiku 5.5 with prompt caching works through tools on the deck (find, tag, edit, delete, rewrite, write). Card text comes from the card writer on the deck's quality-level model, priced per card with credits held and settled per call. Replies stream with no deadline.
- Large PDFs: each OCR batch is sent as a small PDF of its own pages (Mistral refuses documents over 1,000 pages), failed batches are retried once and named in the error, OCR requests time out after 120 seconds, plain-prose pages with only dense vector content stay local, and the worker uploads images before saving page rows in batches of 25.
- Speed with a whole-textbook source open: off-screen blocks skip layout and paint, lazy images, a size-contained source pane, spell check off above 250,000 positions, no per-keystroke JSON copy or editor re-render, cheaper placeholder and code-highlight plugins, cached card highlights, and a chat draft that no longer re-renders the page.
- Long task errors are shortened in the background tasks banner.

**Validation:** the launch-checks steps run locally on the merged branch all passed: package builds; web, mobile, desktop and worker typecheck; web lint (0 errors); web tests 773/773; worker 11/11; local-db; desktop 13/13; launch tests 85 (node) and 339 (vitest); e2e typecheck. rich-text 49/49 and pdf-extraction 40/40. PR CI `checks` passed. The card agent's 30-scenario eval passed on the dev site before `main` was merged in and was not re-run after.

**Staging:** `dpl_8i1pbvECqLLvojWs43ZF3kuYwqGi`, release ID `1e67032`.
- Scripts carry the release ID. `/api/health`: database ok, Anki worker down, which is normal for staging (the extraction worker showed ok only because a local worker was running against staging).
- Signed in with a session cookie, Create page on a deck holding a 1,713-page textbook (11,610 blocks): 50 card rows, the text opened in about 5 seconds, 72 card highlights, spell check off, the pane is size-contained, 1,325 lazy images. Opening a card moved the active highlight.
- One read-only question to the card agent returned 200 with `step`, `text` and `done` events and a correct count, for 1 credit. No page errors and no 5xx.

**Web/API:** `dpl_HdP2eu2We6mBe1f7jhLPpkis5Tcu`, release ID `1e67032`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- `/`, `/login`, `/pricing` 200; `/create` redirects when signed out; the agent route answers 401 to a signed-out POST. Scripts carry the release ID.
- `/api/health` ok, database and both workers ok.
- Request logs for the first minutes: 79 × 200, 1 × 307, 1 × 401, 1 × 405 on the new deployment (the last three are the checks above); no 5xx. Signed-in pages were not opened on production.

**Extraction worker:** Render `srv-d9eomddaeets73bkpk0g` deployed manually from `8baab7f` to `1e67032` (`dep-dc6h9iou01pc73ccvoig`, live in 1m 16s); `/api/health` reported it ok afterwards. No large PDF was run through the production worker.

**Phone and desktop:** no change in `apps/mobile` or `apps/desktop`. `@deephaus/rich-text` and `@deephaus/llm` changed and both apps still typecheck.

Rollback reference: web `dpl_6kFhSRrxKPr6xWQJ5u1v9y91uq2d` (source `ce04336`); extraction worker: redeploy `8baab7f` on Render. No database change, so rolling back needs nothing else.

## Phone merge — November 30, 2026: Manage subscription opens Apple's subscriptions page

Merged to `main` as `7661ce6`. Contents: #105. Phone only (`apps/mobile`): no web, API, migration, PowerSync, environment or worker change, and `git diff 8183aaf 7661ce6 -- apps/web packages patches package.json pnpm-lock.yaml` is empty. Hosted staging (`8183aaf`) and production (`1e67032`) were not redeployed for it.
- Settings → Manage subscription no longer uses RevenueCat's Customer Center, which hung for accounts with no `managementURL`: it was presented on the root view controller underneath the Settings sheet, so iOS refused it, the promise never settled, and Manage and Restore stayed disabled until relaunch (the same in RevenueCat 10.4.4 and 11.0.5). It now opens `managementURL` when there is one, otherwise `Purchases.showManageSubscriptions()` (Apple's subscriptions sheet).
- The call gives up after 15 s with a clear message, so the buttons always re-enable. The button is hidden for accounts that never had Plus or Pro.

**Validation:** PR CI `checks` passed. Merged locally onto `8183aaf` before merging: mobile typecheck and mobile tests 185/185. Checked in the iOS Simulator from the Settings sheet by the fixing session. Not run: the hidden-button rule on a device, a real sandbox subscription opening Apple's sheet, Android.

**Phone:** already on Luke's iPhone in the local Release Staging builds `test/phone-integration-1126-rc11` and `test/phone-integration-1130-io`, which both merged the open PR. No TestFlight build yet.

Rollback reference: none needed for the web. On the phone, reinstall the previous local build.


## Web release — November 30, 2026: image occlusion suggestions in the source reader

Release source: `8183aaf` on `main`. Contents: #113. Since `1e67032` the only other `main` commits are #105 (phone only) and release records, so the web build matches `main` at `a62fba5`. No PowerSync, environment or worker change.
- A free figure finder reads each picture in a source document once with local OCR (Tesseract, no model, no credits). A picture counts as a labelled diagram when it has at least 3 short labels, few words in long lines, and something drawn outside its text.
- New `GET/POST /api/sources/[id]/figures`. POST reads unseen pictures for up to 40 seconds, on-screen pictures first, and stores the results in `source_figures`.
- On the Create page, the source reader runs the finder while a source is open and shows an "Image occlusion · N labels" badge on each diagram. Clicking it opens the existing occlusion dialog, where label detection still costs 1 credit. Card generation is unchanged.

**Migration:** `source_figures` (repo file `20261130000000_source_figures.sql`) was applied through the Supabase MCP to staging during development and to production just before this deploy. It is additive (new table, owner-only RLS, account-deletion write fence), so the ledger versions are the MCP's apply times rather than the file name.

**Validation:** web typecheck; web tests 780/780; rich-text 52/52, after merging #112 into the branch. PR CI `checks` passed. New tests cover the OCR score (a labelled drawing passes; text-only, prose and blank pictures are rejected), the storage URL guard and the badge. Real staging images: psych PDF 12 badges for 45 pictures (9 real diagrams, 3 photos with text), Tintinalli index and text pages rejected.

**Staging:** `dpl_JEAHQXSubN7W2cB4Sumsr7vzhagy`, release ID `8183aaf`.
- Scripts carry the release ID; `/`, `/login`, `/pricing` 200; `/api/health` database ok (Anki worker down, as usual on staging); the figures route answers 401 signed out.
- Signed in with a bearer token on a throwaway copy of the psych source: two POSTs (41 s and 37 s) read all 45 pictures and found the same 12 diagrams as the local run, about 1.7 s per picture inside the Vercel function.
- With a session cookie, the Create page showed 12 badges on that source, with no page errors. The only 404 was the copied source's missing extraction row. The copy was deleted.

**Web/API:** `dpl_GPS1tkybzwKU2id3dHXmF1PzGrtU`, release ID `8183aaf`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID; `/`, `/login`, `/pricing` 200; the figures route answers 401 signed out.
- `/api/health` ok, database and both workers ok.
- Request logs for the first minutes: 62 × 200 on the new deployment, no 5xx. Signed-in pages were not opened on production.

**Phone and desktop:** no change in `apps/mobile` or `apps/desktop`. `@deephaus/rich-text` changed (the badge only appears where the occlusion image action is enabled, i.e. the web Create page).

Rollback reference: web `dpl_HdP2eu2We6mBe1f7jhLPpkis5Tcu` (source `1e67032`). The `source_figures` table can stay in place, since nothing else reads it.

## Web release — November 30, 2026: exam page fixes and layout

Release source: `9362c14` on `main`. Contents: #114. It sits directly on `8183aaf` (#113) and its release records, so nothing else unreleased went out. No migration, PowerSync, environment or worker change.
- Fixes:
  - A study sitting keeps its answers when the tab becomes visible again. Supabase sends `SIGNED_IN` on visibility, and the review cache is now cleared only when the account changes.
  - The plan's typical and busiest days round the same way as each day's minutes.
  - Any calendar day with reviews shows at least 1 minute.
  - The content picker opens below its field.
  - Exam date errors say what to change.
  - Single-day plans drop "a day" and "Busiest day".
- Layout:
  - One hero card with the expected score at the exam against the target, "if the exam were now", and today's study job.
  - The daily time list collapses when every option scores the same.
  - The calendar has an exam-day legend that jumps to the exam's month.
  - The deck table has a key and shows "Not started" for unstudied decks.
  - Section titles are real headings, the More actions menu works from the keyboard, and the load error links back to Exams.
  - Home's exam link and the exam study header show the countdown.

**Validation:** after merging main into the branch, every Launch checks step passed locally:
- web and mobile typecheck, web lint, web tests, `test:launch` and `typecheck:e2e`;
- scheduling 98 passed (6 skipped), including a new planner rounding test.

PR CI `checks` was still running at merge.

**Staging:** `dpl_Cy83TYwNHgBXDHEczEAhnfRWgK1e`, release ID `9362c14`.
- Scripts carry the release ID, and `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- A read-only check signed in with a session cookie, using the test account, opened the Exams list (Upcoming and Completed headings) and all three exams:
  - An active exam showed "55% Expected at the exam / Below your 81% target" with "Ready to study 169 cards · 15 min" inside the hero, plus the curve, the "Exam day, Sat, Dec 5" legend and the deck key.
  - A finished exam showed its score form.
  - An exam with no cards showed "No cards match this exam yet".
- Home showed "Test Mode · 5 days left".
- There were no page errors and no 5xx responses.

**Web/API:** `dpl_H8CmhPykFeFrFFqU2xMoXkQHp3cM`, release ID `9362c14`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID; `/` and `/pricing` return 200.
- `/api/health` is ok, with the database and both workers ok.
- Request logs for the first minutes show 78 × 200 and 2 × 307 (sign-in redirects) on the new deployment, with no 5xx. Signed-in pages were not opened on production.

**Phone and desktop:** no change in `apps/mobile` or `apps/desktop`. The `@deephaus/scheduling` planner change reaches the phone only with its next build.

Rollback reference: web `dpl_GPS1tkybzwKU2id3dHXmF1PzGrtU` (source `8183aaf`). No database change, so rolling back needs nothing else.

## Web release — November 30, 2026: adaptive card generation

Release source: `50c459c` on `main`. Contents: #115. It sits directly on `9362c14` (#114) and its release record, so nothing else unreleased went out. One additive migration. No PowerSync, environment or worker change (generation runs in the web app; the Anki worker only gains an unused shared file).
- Generated cards now follow how the person likes their cards. On by default, with a switch.
- Evidence: a trigger on `public.cards` records each generated or imported card the owner edits (before and after) or deletes in `card_style_signals`, plus the instructions typed for a run.
- Learning: at the start of a run, once 3 new signals in the deck or 5 anywhere have arrived, the helper model rewrites up to six preferences for the person and six for the deck (`generation_style_profiles`).
- Deck style: measured fresh each run from cards the person shaped, never from untouched AI output.
- Prompt: a "Learned style" block after the card quality rules, for source runs, topic runs, desktop local-engine runs and the Create chat's `write_cards`.
- Switch: `user_study_settings.adaptive_generation`, `/api/generation-style`, a "Card generation" tab in web Settings that lists what was learned and can clear it, and a toggle in the phone's settings.
- Cards written by the Create chat now start with `user_edited` false.

**Migration:** `20261130120000_adaptive_generation.sql`, applied with the Supabase migration tool.
- Staging: ledger `20261130073723 adaptive_generation`, before the feature was tested there.
- Production: ledger `20261130171224 adaptive_generation`, applied before the production build. Afterwards `public.cards` has `record_card_style_edit` and `record_card_style_delete`, both new tables have row-level security and are not in any publication, and the switch defaults to on.

**Validation:** on the merged code, `test:launch` (87 node tests, 363 vitest tests), the web suite (794 tests), workspace typecheck and web lint all passed locally. PR CI `checks` passed before the merge.

**Staging:** `dpl_F7KUZyWQ4gGhiHFfgDaGZK5P6nvP`, release ID `50c459c`.
- Scripts carry the release ID, and `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- Signed in as the test account with a bearer token: `GET /api/generation-style` returned the two learned preferences, one deck and six signals; the switch saved off and back on; signed out it returns 401.
- The Create chat on the hosted build (Claude path) wrote two cloze cards in 7 seconds, each with one single-word deletion and an Extra note, stored with `user_edited` false.
- Earlier the same day, against a local server on the staging database: 6 saves to 5 generated cards left 5 signals holding the originals; the next run learned 2 preferences for the account and 1 for the deck; the same passage as cloze only gave 18 of 18 cards with an Extra note and 1.3 words hidden per deletion with the switch on, against 0 of 18 and 2.8 with it off; edits made with the switch off were not recorded.

**Web/API:** `dpl_H2yQ27Mg7gvqCENCN5aSewFH67RH`, release ID `50c459c`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- `/api/generation-style` returns 401 signed out.
- Request logs for the first minutes show 100 × 200 on the new deployment, with no 5xx. Postgres logs since the migration show no errors.
- Signed-in pages were not opened on production, and no card had been edited there yet, so the trigger has not recorded a production signal.

**Phone:** a local Release Staging build of `50c459c` (branch `test/phone-integration-1130-adaptive`) is installed on Luke's iPhone and launches. The toggle was not checked on the device. No TestFlight build. Desktop: no change in `apps/desktop`; local-engine runs pick the style up from the web API.

Rollback reference: web `dpl_H8CmhPykFeFrFFqU2xMoXkQHp3cM` (source `9362c14`). The migration is additive and older builds never read the new tables or column, so rolling back the web needs nothing else; the trigger would keep recording until dropped.

## Web release — November 30, 2026: shared Community decks, and the exam next-session fix

Release source: `ac95c33` on `main`. Contents: #117 (shared Community decks, merge `024f7fb`) and #118 (exam next session matches the plan calendar, merge `ac95c33`, released here at the exam session's request). It sits directly on `50c459c` (#115) and its record `72dd65d`. Five migrations; no PowerSync, environment or worker change.
- Published decks become living decks: cards keep their identity across publishes, every publish lands in the deck's history with per-card revisions, and copies of people who added a deck merge updates field by field, keeping their own edits.
- Owners and maintainers; anyone who added a deck can suggest edits, additions and removals, reviewed item by item and published through one Publish changes; history with revert.
- Who sees a deck (public, unlisted with a link, university, private with invitations), discussions with mentions, flags from study, contributor counts in Community, and an inbox behind a bell on web and phone, with web push.
- AI help on the maintainer's credits: a check of a suggestion and a drafted fix for a flagged card, 1 credit each.
- #118: the exam hero's next session and the plan calendar now agree.

**Migrations** (applied with the Supabase migration tool):
- Staging, before the end-to-end run the same day: `shared_deck_foundations`, `shared_deck_collaboration`, `shared_deck_sharing`, `shared_deck_ai_checks` (ledger `20261130073536`–`20261130073653`) and `shared_deck_read_own_insert` (`20261130165535`).
- Production, before the production build, after Luke's yes: ledger `20261130193145` to `20261130193254` for the first four, and `shared_deck_read_own_insert` just after. The first try of the last one clashed with the previous one's ledger second and rolled back cleanly; the retry applied. Afterwards all 1,393 published cards have a `source_card_id`, and each of the 16 decks has its owner, its link and an opening history entry.
- The repository file for the first migration is `20261130130000_shared_deck_foundations.sql` (renamed in the PR from `20261130120000`, which `adaptive_generation` also uses).
- Legacy published cards got random source ids, so each old deck's first republish logs every card as replaced; learners' copies without card links are matched by content, so no duplicates.

**Validation:** on the merged branch, typecheck (28 tasks), the web suite (827 tests), phone (187), `test:launch` (node tests plus 365 vitest tests), web lint (0 errors), extraction-worker tests and `typecheck:e2e` passed locally. PR CI `checks` was still running at the merge. Before the PR, a 57-step end-to-end run of the shared-deck flows against the staging database passed (three throwaway users, deleted afterwards).

**Staging:** `dpl_CLUKFa59qZzsgmUXMJhtQppyTGGu`, release ID `ac95c33`.
- Signed in with a session cookie: Community lists both decks, the inbox bell shows, `/api/notifications` and its unread count return 200, both shared decks open with Overview, Suggestions, Discussions, History and People, and `/api/community/decks/:id` returns 200; no page errors or 5xx.
- The exam session's read-only exam check passed on every exam page. On the Dec 5 exam the hero reads "Ready to study · 240 cards · 20 min" and the calendar has 20 min today, so they agree.
- Staging moved on to `ec16845` (#116) afterwards, deployed by the bug audit session.

**Web/API:** `dpl_HSmEV7cgyG8eLWp2PVwo5GuE8DJT`, release ID `ac95c33`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- `/api/notifications` and `/api/community/decks` return 401 signed out.
- Request logs for the first minutes show 85 × 200 and 2 × 401 on the new deployment, with no 5xx.
- Signed-in pages were not opened on production.

**Phone:** a local Release Staging build of `ac95c33` (branch `test/phone-integration-1130-shared`) is installed on Luke's iPhone and launches. The shared-deck phone screens were not exercised on the device. No TestFlight build. Desktop: no change in `apps/desktop`.

Rollback reference: web `dpl_H2yQ27Mg7gvqCENCN5aSewFH67RH` (source `50c459c`). The migrations are additive, but `shared_deck_sharing` replaces the read policies on `deck_publications`, `publication_cards` and `publication_ratings` with ones that follow `visibility`; every existing deck is public, so older builds read the same rows.

## Web release — November 30, 2026: whole-app bug audit

Release source: `ec16845` on `main` (#116, merged on top of `ac95c33`, so it carries #117 and #118 already in production). It does not include #120 (`6380383`, study days in the user's timezone), merged after it with a migration that is not applied anywhere yet. No migration, PowerSync or environment change; both Render workers redeployed.
- About 55 web and phone fixes from a six-area audit. Data loss and broken features: phone PDF, large-file and large .apkg uploads (expo-file-system 57 legacy API); card text losing tag-like `<` such as `List<String>` on save and on Anki import; the phone upload queue freezing on one permanently rejected write; Cards page stale saves and rewrites landing on the wrong card; web study grading repeatedly while Space is held, double grades after a failed one, and undo during a save.
- Security: replayed AI-credit idempotency keys after settle or release; open redirects through `/\` and tab or newline paths in login, auth callback, Notion and Google Drive returns; Anki export fetching media from private addresses (DNS pinned at connect time, redirects checked); token card reads by source scoped to the owner; export and import storage paths checked against the user; OAuth apps with live refresh tokens listed and revocable; `apkg-exports` cleared on account deletion.
- Performance: the shell, PowerSync and offline-library providers kept `children` at a stable tree position, so a hard load mounts the app once instead of up to 11 times.
- Not fixed (listed in the PR): voice transcription is uncharged, sources are saved before credit and capacity checks, the apkg inline import trusts the client `file_size`.

**Validation:** PR CI `checks` passed on the merge with `50c459c`, and again on `c88c9e0` after merging `ac95c33` (one conflict in `study-mode.tsx`, both sides kept). Locally on the merged branch: web, phone and extraction-worker typecheck, web lint (0 errors), web tests, extraction-worker tests, local-db (62), `test:launch` (377). A stale local `apps/mobile/.expo/types/router.d.ts` from November 26 made phone typecheck fail on #117's new routes; CI has no such file.

**Staging:** `dpl_5abcxWcotKcAFqkB8M8qeLAbMz7f`, release ID `ec16845`, deployed after the shared decks session finished its staging checks on `ac95c33`.
- Read-only signed-in check (session cookie, staging test account), before on `ac95c33` and after on `ec16845`: search with a comma 500 → 200; a signed-in `/login?next=/%09/evil.com` left the site → stays on it; Settings repeated an API call up to 4 times → once. Dashboard, Decks, Cards, Create, Exams, Community, Settings and Billing load with no page errors or hydration warnings; `/api/tokens`, `/api/browse/cards` and `/api/study/decks` return 200; the release ID is served.

**Web/API:** `dpl_12K2BFT2S8zW7pfCiCBPjaxeHuFn`, release ID `ec16845`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- `/community` redirects to login and `/api/tokens` and `/api/search` return 401 signed out.
- Request logs for the first minutes show 79 × 200 on the new deployment, with no 5xx.
- Signed-in pages were not opened on production.

**Workers:** deployed on Render from Luke's Chrome to `ec16845`: Anki worker `srv-d8i35pnlk1mc73fnuqig` (was `cc55049`; export media public-address guard, import storage-path owner check) and extraction worker `srv-d9eomddaeets73bkpk0g` (was `1e67032`, deploy `dep-dc6smfkipgvc73aemv0g`; capacity 429 handled like a quota wait). Both live within about 1.5 minutes, before the web promotion; production health showed both ok.

**Phone:** no TestFlight build and no device run of the phone fixes; Luke's iPhone has the shared decks session's local build of `ac95c33`, without #116.

Rollback reference: web `dpl_HSmEV7cgyG8eLWp2PVwo5GuE8DJT` (source `ac95c33`). Nothing in the database changed, so rolling back the web needs nothing else; the workers can stay on `ec16845`.

## Web release — November 30, 2026: study streak in the user's own days

Release source: `6380383` on `main` (#120, merged on top of `ec16845`, the bug audit release). Contents: #120 only; #119 and #122, merged to `main` after it, are not included. One migration, applied before the web. No PowerSync, environment or worker change.
- The study streak counts the user's own days (saved timezone and "next day starts at" hour) instead of UTC calendar dates. A New York student who studied Monday 6 pm and Tuesday 9 pm (02:00 UTC Wednesday) no longer loses the streak. The dashboard, Insights and the phone's offline dashboard share `studyDayKey` / `studyStreak` from `@deephaus/scheduling`.
- `startOfStudyDay` uses the offset in force at the rollover instant, so a 0 or 1 am rollover on a daylight-saving change day lands on the right hour.
- Remaining-count updates during study (`isStillDueToday`) read the rollover in the saved timezone; deck and exam queues send `timezone` next to `day_start_hour`.

**Migration:** `20261205120000_study_days_in_user_timezone.sql`, applied with the Supabase migration tool. It replaces `get_dashboard_metrics` and `get_user_study_days` (same signatures) and adds `known_time_zone_or_utc`, `user_study_day_rule` and `study_day_of`. This corrects the bug audit record above: the migration was not applied when that record was written, and is now on both projects.
- Staging: ledger `20261130193105 study_days_in_user_timezone`. Before applying, both replaced functions matched the repo's previous versions; afterwards all five bodies match the file. The one staging user with a saved timezone (America/Toronto) had evening sessions on 5 and 7 Nov that UTC grouping put on 6 and 8 Nov.
- Production: ledger `20261130193416 study_days_in_user_timezone`, applied about 19:34 UTC, before this web release (between them, production web counted from UTC midnight against local days). Same before and after checks; `get_dashboard_metrics` runs in about 42 ms warm.

**Validation:** PR CI `checks` passed. Locally: web, local-db and scheduling typecheck; scheduling tests including the new `day-start.test.ts` (UTC-crossing evening session, both 2026 US change days, a Sydney change day); `test:launch` (377); the migration run against PGlite. Phone typecheck failed only on #117's routes through a stale local `.expo/types/router.d.ts`, as in the record above.

**Staging:** `dpl_9H5cDs2HyKcJXnDYVszqsTSy3VSY`, release ID `6380383`.
- Scripts carry the release ID. `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- Signed-in API check with the staging test account (bearer token): `/api/stats/dashboard` 200 with streak 6, Insights (`/api/stats/advanced`) 200 with the same streak, and `/api/decks/{id}/review` 200 with the new `timezone` field.

**Web/API:** `dpl_BWqUnjDnD6sRP4ZwQ4CU3hGYr2mt`, release ID `6380383`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- `/login` returns 200 and `/api/stats/dashboard` returns 401 signed out.
- Runtime logs right after promotion returned only a few records and no errors. Signed-in pages were not opened on production.

**Phone:** no TestFlight build. The phone's streak comes from the web API, so it is fixed now; the offline dashboard and the `timezone`-aware remaining counts need the next phone build. Desktop: no change.

Rollback reference: web `dpl_12K2BFT2S8zW7pfCiCBPjaxeHuFn` (source `ec16845`). The migration keeps the old signatures, so the rolled-back web keeps working against it; its streak would compare local study days with a UTC "today" until the web is redeployed.

## Web release — November 30, 2026: signed-in visitors go to the app, and safe Community deck syncs

Release source: `a1306ee` on `main` (#122, merged on top of #119 `5f764c7` and the #120 release `6380383`). No migration, PowerSync, environment or worker change.
- #122: opening the site while signed in redirects from `/` to `/dashboard` (or `/onboarding`), like `/login` already did. Links within the marketing site send `Sec-Fetch-Site: same-origin` and still show the landing page, so Pricing → "How it works" and the logo keep working for signed-in visitors.
- #119: a follower's Community deck syncs only from a complete snapshot (card count equals the listing's `card_count`, and the version and count stay the same across page reads), so a read that straddles a publish or a half-finished publish no longer deletes linked cards.

**Validation:** PR CI `checks` was still running at the merge. Locally on `origin/main` merged with #122 (the same tree as `a1306ee`): web typecheck, web lint (0 errors, 5 warnings), web tests (880), `test:launch` (377). Before the PR, a local dev server against staging: signed out `/` stays on the landing page; signed in, a typed `/` goes to `/dashboard`, Pricing → "How it works" goes to `/#how`, and the logo goes to `/`.

**Staging:** `dpl_Gyg3mmQC6PgZn8APVVRn3w7GQKjq`, release ID `a1306ee`.
- Scripts carry the release ID.
- Signed out, `/` shows the landing page.
- Signed in with a session cookie (staging test account): a typed `/` goes to `/dashboard`; Pricing → "How it works" shows `/#how` with the How it works section.

**Web/API:** `dpl_HgiDdn2hEgrKByZnVQZz4sYyhhfz`, release ID `a1306ee`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` returns 200.
- Signed out, `/`, `/pricing` and `/login` return 200, and `/dashboard` redirects to `/login`.
- Signed-in pages were not opened on production.

**Phone and desktop:** no change; the phone and desktop apps open the app directly and never load `/`.

Rollback reference: web `dpl_BWqUnjDnD6sRP4ZwQ4CU3hGYr2mt` (source `6380383`). Nothing in the database changed.

## Web release — November 30, 2026: one change at a time on a shared Community deck

Release source: `0c19f7d` on `main` (#121, merged on top of the #122 release `a1306ee`). Migration `20261206120000_shared_deck_write_lock.sql`; no PowerSync, environment or worker change.
- #121: a publish, an accepted suggestion, a revert or an AI fix used to read the deck's version, write cards, then write version + 1, so two at once both wrote the same version. Followers who synced after the first never saw the second, and the second's history row hit the `deck_changes (publication_id, version)` unique key. Each change now claims the deck (`claim_deck_write`, released by `release_deck_write`) from its first read to its history row. A second change waits up to 20 seconds, then reads the deck fresh, or fails with "Someone else is changing this deck right now. Try again in a minute." before writing anything. A claim lapses after 6 minutes. The version bump is also a compare-and-set on the version the change read, as a safety net.

**Migration:**
- Staging: ledger `20261130194232 shared_deck_write_lock`. The first read-back found anon could execute both functions (Supabase's default function grants); the file now revokes from `public, anon` (`630dc30`) and the same two revokes were run on staging, so staging matches the file.
- Production: ledger `20261130195641 shared_deck_write_lock`, applied about 19:56 UTC, before this web release. Read back: both columns present, anon can't execute either function, authenticated and service_role can, no deck locked, and the function definitions match staging's.
- On both, a rolled-back round trip on a real deck: first claim true, second false, the wrong token doesn't release, the right one does, a 7-minute-old claim is taken over, the version is untouched.

**Validation:** PR CI `checks` passed. Locally on `0c19f7d`: web typecheck, web lint (0 errors, 5 warnings), web tests (884), launch database tests (107, including the new `shared-deck-write-lock.test.mjs`). The new `concurrent-changes.test.ts` cases (accept mid-publish, publish mid-accept, no-migration fallback, busy and lapsed lock) fail on the code before #121.

**Staging:** `dpl_2XkSJvdZr6Nws5P6SKX1U9zRfnWq`, release ID `0c19f7d`.
- Scripts carry the release ID. `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- With the staging test account (bearer token), deck "Human skeleton": first publish 201 at version 1 (5 added); a card edit, then a republish 201 at version 2 (1 edited); a republish with no changes stays at 2; the listing ends unlocked with `deck_changes` versions 1 and 2. Edge logs show two `rpc/claim_deck_write` (200) and two `rpc/release_deck_write` (204), so the lock ran rather than the fallback. The deck was then unpublished and the card restored.

**Web/API:** `dpl_7ncZV17YMw1hGnEvxa5rgVBtP5F9`, release ID `0c19f7d`, offline media disabled, promoted to https://www.deephaus.ai on November 30.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200, `/dashboard` redirects to `/login`, and `POST /api/community/publish` returns 401.
- Postgres logs since the migration show no errors except the deliberate rolled-back check. Signed-in pages were not opened on production.

**Phone and desktop:** no change; publishing and accepting suggestions run on the web API.

Rollback reference: web `dpl_HgiDdn2hEgrKByZnVQZz4sYyhhfz` (source `a1306ee`). The migration only adds two nullable columns and two functions, so the rolled-back web keeps working against it (without the lock, as before).

## Web release — December 1, 2026: Create page polish, smoother large sources, figure-scan fix

Release source: `82df8cc` on `main` (#123, merged on top of the #121 release `0c19f7d`). No migration, PowerSync, environment or worker change.
- Sidebar and Home: the inbox bell shows the sidebar's "Inbox" hover label; Create's icon is the circled plus; Home's split bar leaves out empty segments so its ends stay rounded; scrollbars are slim, on a clear track and drawn only while hovered.
- Create page: with a source attached, "Add only" sits beside Send (the two lines under the composer are gone) and Send reads "Generate cards"; working indicators are shimmering status text and a ring spinner instead of the animated logo and bars; the card count is in the list's search box; the card panel opens only for an open card, closes with X or Esc and slides in and out, with no line between it and the list; the left pane has one header bar (deck / source breadcrumb on Source); the task popup and toasts move above a list's selection bar.
- Performance: in long sources only blocks near the screen keep `content-visibility: auto` (the rest are `hidden`), and a shield stops hit-testing the book while it scrolls. Scrolling the 11,610-block Tintinalli source in a visible Chrome window (dev build): main thread 2.64 s → 1.25 s, visibility checks 1.27 s → 0.08 s, slow hover events 427 → 24; card list scroll 2.44 s → 0.44 s. Card rows memoize their content.
- Fix: `POST /api/sources/[id]/figures` runs one scan per source per server instance and stops once no request is waiting. Overlapping 40-second scans had exhausted staging's database connection pool on November 30 (`PGRST003` on unrelated requests); staging's `launch-staging` branch was restarted from the Supabase dashboard to clear it.

**Validation:** locally on the PR branch (`c74f431`, same tree as `82df8cc`): packages build, web typecheck, mobile typecheck, web lint (0 errors, 5 warnings), web tests (889, including 5 new for the shared scan), launch tests (377), e2e typecheck. Desktop and worker suites not run (no change there). PR CI was still running at the merge.

**Staging:** `dpl_81tBTor8kPEdXqGLwdneLBkQ3Pu6`, release ID `82df8cc`.
- Scripts carry the release ID. `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- Signed in with a session cookie (staging test account), Create on "Textbook trial: psych-ch1-2": one header bar with the Tintinalli source in the breadcrumb, no second row, "Search 2,683 cards"; the textbook opened in 6.6 s with the block window on (first block `auto`, last `hidden`, scroll shield present); a jump to the middle renders text; a card click opens the panel and Esc closes it; no sideways scroll, page errors or 5xx.

**Web/API:** `dpl_TnBmVX9EKTY5tDfHyoSYe7XnjyYs`, release ID `82df8cc`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- Signed out, `/` and `/login` return 200; `/create` and `/dashboard` redirect.
- The first 89 requests to the new deployment: 87 × 200, 2 × 307, no 5xx. Signed-in pages were not opened on production.

**Phone and desktop:** no change.

Rollback reference: web `dpl_7ncZV17YMw1hGnEvxa5rgVBtP5F9` (source `0c19f7d`). Nothing in the database changed.

## Web release — December 1, 2026: whole-app bug audit and the review-conflict sync freeze

Release source: `380e7ab` on `main` (#124, merged on top of the #123 release `82df8cc`). About 100 web and phone fixes across study, Create, decks and cards, shared decks, account and settings, file extraction, and the phone's study, sync and screens; the PR description lists them.
- **Sync freeze:** a review whose base version no longer matched the server was refused with SQLSTATE `40001`. PostgREST reruns `40001` without end, so the request never answered (gateway 504), pooled connections spun, and the device's first-in-first-out upload queue froze behind it. Any account outside the `review_reconciliation` rollout hit it by grading one card on two devices before they synced. A stale review now goes through the reconciliation path (the later answer sets the schedule), and every remaining application conflict raises `PT409` (HTTP 409 at once). Seen on staging before the fix: 198 changes held in one browser since November 26 and 17 connections retrying; after it, the queue drained and the retries stopped.
- Behaviour changes: sign out ends only the current device's session (`scope: "local"`); onboarding's daily goal sets new cards per day; the browser or phone saves its timezone once when none is saved (that account's day boundary moves from 04:00 UTC to 04:00 local); videos over 25 MB are refused up front.

**Database (applied to staging, then production, before the web deploy; signatures unchanged):**

| Migration | Staging ledger | Production ledger |
|---|---|---|
| `20261207120000_review_conflicts_answer_instead_of_retrying` | `20261201085259` | `20261201165336` |
| `20261208120000_fail_exhausted_extraction_jobs` | `20261201165229` | `20261201165356` |
| `20261209120000_shared_deck_subscription_access` | `20261201165243` | `20261201165410` |
| `20261210120000_review_heatmap_user_days` | `20261201165244` | `20261201165357` |

Checked on both after applying: no function in `public`/`private` raises `40001`; `apply_card_review`, `apply_card_review_legacy` and `restore_card_review` are byte-identical on staging and production (production's two rewritten functions matched staging's before the rewrite); the claim fails exhausted jobs; both `deck_subscriptions` write policies require `can_read_publication`; anon cannot execute `publication_contributor_counts`; `review_counts_by_day` groups by study day. No PowerSync or environment change.

**Validation:** on the PR branch (`a2289c6`, same tree as `380e7ab`): typecheck 28/28, web tests 1,039, launch tests 124 node + 421 vitest (including PGlite tests for each migration), local-db 69, rich-text 89, scheduling 131, pdf-extraction 48, extraction-worker 16, mcp 8, anki-import 5, lint 0 errors. PR CI passed before the merge.

**Staging:** `dpl_2aqUaLV8gXXjjP9drFsNpY3B5CXd`, release ID `380e7ab`.
- Scripts carry the release ID. `/api/health` reports the database ok (the Anki worker is down, as usual on staging).
- Signed in with a session cookie (staging test account): `/api/tokens`, `/api/search`, `/api/browse/cards`, `/api/study/decks`, `/api/stats/dashboard`, `/api/stats/advanced`, `/api/notifications`, `/api/fsrs/settings` and `/api/stats/heatmap` all 200 (the heatmap now returns `today`); `/dashboard`, `/decks`, `/cards`, `/create`, `/exams`, `/community`, `/settings`, `/settings/billing`, `/insights` and `/inbox` load with no page errors or hydration warnings and no repeated API calls; crafted `next` redirects stay on the host.
- In one of four runs `/dashboard` logged React error #418 (hydration mismatch); none of this release's changes touch Home or its data loading, and two runs on the previous staging build were clean. Likely cause: Home's "all caught up" line uses heatmap data the browser can have before hydration and the server never has. Left as a follow-up.

**Web/API:** `dpl_6e1TUNSrgHpCBTtYhu8cbvyi3UQW`, release ID `380e7ab`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID.
- `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 84 requests to the new deployment: all 200, no 5xx. Signed-in pages were not opened on production.

**Workers:** both Render workers deployed to `380e7ab` from the dashboard (extraction: job claim, protected PDFs, Mistral page batches, video limit; Anki: import and export field conversion). Both show Live on the merge commit; production `/api/health` reports both workers ok afterwards.

**Phone and desktop:** the phone fixes need a TestFlight build; none was made. No desktop change.

Rollback reference: web `dpl_TnBmVX9EKTY5tDfHyoSYe7XnjyYs` (source `82df8cc`). The migrations stay: every function kept its signature, so the previous build works against them.

## Database release — December 1, 2026: per-deck study counts without per-row row security

Release source: `6e2cf05` on `main` (#125). Database only; no web, worker, PowerSync, environment or phone change.
- **Problem:** the deck forecast (`GET /api/decks/[id]/simulate`) and the study queue hit Postgres statement timeouts on large decks (PostHog `$exception`, 10 on November 26 and 2 on December 1; production Postgres logs showed `count_new_study_cards` and `fetch_new_study_cards` cancelled). `count_new_study_cards`, `fetch_new_study_cards`, `count_due_study_cards` and `count_new_reviews_today_for_deck` ran as the caller, so row security re-proved ownership for every `card_reviews` / `review_logs` row through cards, generation_jobs, sources and projects. Production `pg_stat_statements` before the fix: the three counts at 66–71k calls each, means 45–174 ms, worst 7.4–7.9 s against the 8 s limit for signed-in users.
- **Fix:** `20261211120000_study_counts_without_row_security`. All four run as their owner and check once, up front, what the owner-only policies checked per row (the caller is `p_user_id` and owns the deck and its sources). Anyone else gets nothing; the service role and direct connections get what they got; execute is revoked from `anon`. Signatures and results unchanged.

**Validation:** launch tests 129 (new `tests/launch/new-study-cards-access.test.mjs`). On staging inside rolled-back transactions: identical new counts, new-card lists, due counts and reviewed-today counts for all 31 decks of the test account; four calls on its 2,683-card deck 36 ms instead of 254 ms. PR CI was still running at the merge.

**Staging:** migration ledger `20261201175200`. Signed in with the test account: `/api/study/decks`, `/api/decks/{id}/stats`, `/api/decks/{id}/simulate` and `/api/decks/{id}/review` all 200 in 0.5–0.6 s with consistent numbers (14 due, 2,551 new, queue 24); a direct RPC asking about another user returns 0; a signed-out RPC gets `42501 permission denied`.

**Production:** migration ledger `20261201175318`, applied after staging on December 1. All four functions are `security definer` and byte-identical to staging (`pg_get_functiondef` md5); anon cannot execute, authenticated can. No Postgres ERROR/FATAL in the minutes after; `/api/health` ok with the database and both workers ok. Not measured on production: the speed-up on its large decks (reading user data there is blocked for Claude sessions); compare `pg_stat_statements` means for these functions after a few days.

Rollback reference: re-run the four function definitions from `20261019120000_per_ordinal_new_study_cards.sql` and `20260602120000_count_due_study_cards.sql` / `20260910163605_launch_active_review_metrics.sql` (security invoker).

## Web and worker release — December 1, 2026: large Anki imports no longer stall

Release source: `3ad0cba` on `main` (#126, merged on top of the #125 database release `6e2cf05`; live production before it was `380e7ab`). No migration, PowerSync, environment or phone change.
- **Problem:** an AnKing-sized package (about 41,000 images, 5.5 GB) could not finish importing. Production `anki_import_jobs` held six rows, all failed. The one run of that size (June 8) uploaded 40,930 images one at a time at about 200 ms each (2h17m, from `storage.objects` timestamps), then spent 34 minutes in the card phase before failing with `fetch failed`.
- **Filename cleanup** (`packages/apkg/src/anki-html.ts`): `rewriteMediaRefs` checked every card field against every image name in the package, compiling a regex per name per line. Measured 0.84 s per card at 41,000 images, roughly 8 hours for 35,000 cards. The names are now indexed once per import and only the end of each line is looked up: about 0.01 ms per card.
- **Image upload** (`packages/anki-import/src/index.ts`): 16 uploads at once (`ANKI_MEDIA_UPLOAD_CONCURRENCY` on the worker), media progress written every 2 seconds instead of after every 10 files.
- Behaviour changes: an upload that fails with a server error, rate limit or dropped connection is tried up to three times (before, the image was left off the card after one failure); a line ending in several image names loses all of them, and where one name is the tail of another the longer one is removed.

**Validation:** on the PR branch (`bb308ee`): package builds, web typecheck, web tests 1,039, launch tests 124 node + 421 vitest, anki-import 23 (18 new), typecheck for apkg, anki-import and the Anki worker. New cleanup output compared with a copy of the old logic on 300,000 random inputs: identical except the two cases above. Upload throughput on staging with a throwaway user and 2 KB files: 167 ms per file one at a time, 14.4 ms at 16 at once, 10.1 ms at 32, no failures (test data removed). PR CI was still running at the merge.

**Staging:** `dpl_7gWit4jXxZ5xraTouqX4JErPPTCR`, release ID `3ad0cba`.
- Scripts carry the release ID. `/api/health` reports the database ok.
- Signed in as the staging test account (bearer token): `POST /api/import/anki` with a 12-note package, one image per note and the filename left as text beside each image, returned 201 in 1.9 s with 12 cards and 12 images imported, none skipped. Every card front reads `Smoke front N ![image](…smoke-N.png)` with its own hosted image and no leftover filename; a hosted image loads as `image/png`. The test deck and its 12 images were removed afterwards.

**Web/API:** `dpl_HGb7y1vUAJ1oKdVo3LddGGeAq8hd`, release ID `3ad0cba`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 93 requests to the new deployment: 92 at 200 and one 307, no 5xx. Signed-in pages were not opened on production.

**Worker:** the Render Anki worker deployed `380e7ab` → `3ad0cba` from the dashboard (`dep-dc7h14uc6qcc73dbl4a0`, 53 s); no import or export job was pending or processing at the time. It logged its Supabase connection and polling line, and production `/api/health` reports both workers ok afterwards. The extraction worker is unchanged.

**Not tested:** a real AnKing-sized import end to end, on staging or production, and the resumable-upload job path (the staging check used the direct upload route, which runs the same import code). At the staging rate 40,930 images would take about 10 minutes; that is an extrapolation from small files.

**Known and left as it was:** the cleanup also removes an image's name without its extension from the end of a line, so with `heart.jpg` in a package a line ending in the word "heart" loses that word.

Rollback reference: web `dpl_6e1TUNSrgHpCBTtYhu8cbvyi3UQW` (source `380e7ab`); Anki worker: roll back to the `380e7ab` deploy in Render.

## Web and worker release — December 1, 2026: Anki import keeps words that match an image name

Release source: `03970fe` on `main` (#127, merged on top of the #126 release `3ad0cba`). No migration, PowerSync, environment or phone change.
- **Problem:** the cleanup that removes leftover media filenames from imported card text also treated each name without its extension as a leftover. With `heart.jpg` in a package, a line ending in the word "heart" lost that word, and a line that was only "Insulin" was dropped when `Insulin.png` existed. This was the item the #126 record listed as known and left.
- **Fix** (`packages/apkg/src/anki-html.ts`): only whole filenames count. A filename at the end of a line or alone on a line is still removed, as are UUID-style names with or without an extension.
- Behaviour change: a name written without its extension as stray text (`paste-7f3a1` for `paste-7f3a1.jpg`) now stays on the card. Cards imported earlier with a clipped word are not repaired; they need a re-import.

**Validation:** on the PR branch (`600d49f`): package builds, typecheck for web, apkg, anki-import and the Anki worker, web tests 1,039, launch tests 129 node + 421 vitest, anki-import 24. PR CI was still running at the merge.

**Staging:** `dpl_14G1FLfN4AxtTFpL3WUiUVTvRnTV`, release ID `03970fe`.
- Scripts carry the release ID. `/api/health` reports the database ok.
- Signed in as the staging test account (bearer token): `POST /api/import/anki` with a 12-note package returned 201 in 2.0 s with 12 cards and 12 images imported, none skipped. Each back reads `The answer for N is smoke-N` in full, where `smoke-N.png` is that note's image (the previous build would have dropped the last word). Each front still has its own hosted image with the leftover filename removed. The test deck and its 12 images were removed afterwards.

**Web/API:** `dpl_HxkWCoahGiM3P9As9Y28qybrjhiK`, release ID `03970fe`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 96 requests to the new deployment: 94 at 200, one 304 and one 307, no 5xx. Signed-in pages were not opened on production.

**Worker:** the Render Anki worker deployed `3ad0cba` → `03970fe` from the dashboard (`dep-dc7h7lifngtc738rci4g`, 43 s). Its log showed no import or export job since the previous restart. It logged its Supabase connection and polling line, and production `/api/health` reports both workers ok afterwards. The extraction worker is unchanged.

**Not tested:** a real AnKing-sized import end to end, and the resumable-upload job path, as for #126.

Rollback reference: web `dpl_HGb7y1vUAJ1oKdVo3LddGGeAq8hd` (source `3ad0cba`); Anki worker: roll back to the `3ad0cba` deploy in Render.

## Web release — December 1, 2026: faster bulk card actions, resizable and closable side panels

Release source: `2402eb8` on `main` (#128, merged on top of the #127 release `03970fe`). No migration, PowerSync, environment or worker change. The phone part needs a TestFlight build.
- **Bulk card actions** (Cards page), measured on the staging test account's 3,314 cards before the release:
  - Select all covers every card the filters match, not just the loaded pages (`GET /api/browse/cards?select_all=1`, capped at 20,000).
  - Online, bulk suspend/unsuspend/delete go to `POST /api/browse/batch` instead of one PowerSync write and upload per card (`lib/offline/local-api.ts`); offline, or with local writes still queued, they stay local. 3,314 cards: about 5 minutes of background uploads → 15.5 s.
  - Tagging runs its updates 12 at a time (3,314 cards: ~2 min → 30 s) and no longer sets `user_edited`, which adaptive generation reads as hand-edited.
  - Delete and suspend refresh the cached deck and dashboard counts.
  - Progress line and result notices; current deck hidden from Move; plain-text checkbox labels for cloze cards.
  - Phone (`apps/mobile/lib/offline-data.ts`): selections over 25 cards go to the server in requests of 200 while online with nothing queued; before the first sync, requests stay under the route's 500-card limit.
- **Side panels:** Decks, Cards and Community get an invisible drag handle to resize the right panel (saved per page), and Escape or an X closes it. Create's card panel and Study's side panel share one speed (`--motion-panel`, 180 ms). Create's splitters no longer highlight on hover.

**Validation:** after rebasing on `04a397a`: package builds, web typecheck, lint (no new warnings), web tests 309 across api/cards/offline/browse, phone tests 230 (6 new). On the dev site against staging: tag/untag/suspend/unsuspend on 3,314 cards, move of 2,683 and delete of 2,740 cards on throwaway deck copies (removed afterwards).

**Staging:** `dpl_2q3qsNvQ2DEZiyyFXiWxCetZeUXP`, release ID `2402eb8`.
- Scripts carry the release ID. `/api/health` reports the database and both workers ok.
- Signed in as the staging test account (bearer token): on the 57-card Chapter 1 deck, `select_all` returned 57; batch suspend 0.6 s and unsuspend 0.45 s, each `updated: 57` with the suspended count following; tag and untag 0.76 s and 0.62 s, `updated: 57`.
- Hosted UI sign-in was not used: the Turnstile widget keeps Sign in disabled in headless Chrome.

**Web/API:** `dpl_Az2pQZcHANKZtX7ztLE5XRg4hCNW`, release ID `2402eb8`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects. Only five log entries had arrived when checked, none of them errors. Signed-in pages were not opened on production.

**Found during staging checks, not caused by this release:** another session imported the AnKing deck (28,653 cards) into the staging test account at 18:59 UTC. With about 32,000 cards, `browse_cards` with no deck filter hits the 8 s statement timeout, so the Cards page list and `select_all` over the whole collection return 500 for that account. The RPC is unchanged by #128; large collections need a faster `browse_cards` (and a lighter id-only query for Select all).

**Not tested:** the phone change on a device; the hosted UI (panels, Escape, progress line) beyond the dev site.

Rollback reference: web `dpl_HxkWCoahGiM3P9As9Y28qybrjhiK` (source `03970fe`).

## Web and worker release — December 1, 2026: Anki imports no longer lose images to a brief network outage

Release source: `04abc42` on `main` (#129, merged on top of the #128 release `2402eb8`). No migration, PowerSync or environment change.
- **Found by:** the first real AnKing import on staging (below). It finished as ready but 38 of 41,011 images were missing: each upload gave up after three tries inside 1.5 seconds, a few seconds of network trouble outlasted that, the import still reported success, and 19 of the 38 had been stored with no card pointing at them.
- **Fix** (`packages/anki-import/src/index.ts`): six tries per image with doubling waits (about 15 seconds); an image that still fails is tried again for up to two more rounds after the rest have uploaded; every round uses the same storage path, so a file that landed while its reply was lost is recognised and used; anything left by a final failure is removed.
- **Reporting:** new result field `mediaFailed`, apart from `mediaSkipped`; the web and phone import summaries show how many images could not be uploaded.
- Limits: an outage longer than the retries cover still leaves images off cards (now reported, not silent); an upload that throws an unexpected error on its last try still fails the whole import.

**AnKing end-to-end run on staging (December 1, on the #127 build `03970fe`):** a 5.49 GB package with review history (28,654 notes, 41,011 referenced images), resumable upload under a throwaway account, queued through the hosted API, imported by the worker's job code run from a laptop against staging (staging has no worker).
- Times: upload 634 s; worker 1,362 s (download 630 s, parse 15 s, images 611 s at about 15 ms each, cards with schedules and history 109 s). The download and image phases were limited by a home connection. Peak worker memory about 1 GB.
- Result against a local parse of the same package: 28,654 cards with identical text on every card, 33,968 schedules with matching states and 30,307 suspended (all FSRS-7), 20,487 review-log rows, tags on every card, 150 sampled images all loading, the uploaded package removed afterwards. The hosted job API reported each phase and finished as ready.
- Also seen, not fixed here: the subdeck came in as `AnKing␟Instructions` (Anki's separator character kept in the name); on the 28,653-card deck staging answered slowly (deck stats 7–8 s, search 7–8 s, review queue about 5 s, forecast 22–26 s; not measured on production).

**Validation:** on the PR branch (`736bcdd`): package builds, typecheck for web, phone, the Anki worker and anki-import, web lint 0 errors, web tests 1,040, launch tests 129 node + 427 vitest, anki-import 28 (four new outage cases). Staging storage with a client that fails every upload for a window, half of them after the file was stored: with a 6 s outage and with a 25 s outage, 1,600 of 1,600 images imported, 0 failed, no unused objects (test data removed). PR CI was still running at the merge.

**Staging:** `dpl_6Avj9QWvjgDgmnSrRv9bpr8eZWGf`, release ID `04abc42`.
- Scripts carry the release ID. `/api/health` reports the database ok.
- Signed in as the staging test account (bearer token): `POST /api/import/anki` with a 12-note package returned 201 in 2.2 s with 12 cards, 12 images imported, 0 skipped and `mediaFailed: 0`; every card has its own hosted image and its full text. The test deck and images were removed afterwards.

**Web/API:** `dpl_Bc27rBijQsFKQRF1MVVVAcYykYpR`, release ID `04abc42`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 93 requests to the new deployment: 92 at 200 and one 307, no 5xx. Signed-in pages were not opened on production.

**Worker:** the Render Anki worker deployed `03970fe` → `04abc42` from the dashboard (`dep-dc7i5ss0916s73ag2cag`, 51 s). Its log showed no job since the previous restart. It logged its Supabase connection and polling line, and production `/api/health` reports both workers ok afterwards. The extraction worker is unchanged.

**Phone:** the summary line for failed images needs a TestFlight build; none was made.

**Not tested:** an AnKing-sized import on production or on the Render worker itself; an upload slower than the one-hour sign-in token.

Rollback reference: web `dpl_Az2pQZcHANKZtX7ztLE5XRg4hCNW` (source `2402eb8`); Anki worker: roll back to the `03970fe` deploy in Render.

## Database and web release — December 1, 2026: the Cards page on large collections

Release source: `fa21ac3` on `main` (#130, merged on top of the #129 release `04abc42`). Migration `20261212120000_browse_cards_large_collections.sql`, applied to staging and then production before the web deploys. No PowerSync, environment, worker or phone change.
- **Problem:** after another session imported the AnKing deck (28,653 cards) into the staging test account, `browse_cards` hit the 8 s statement timeout on its ~32,000 cards: the Cards list, the state filter and Select all returned 500. It ran as the caller, so row security re-proved ownership per card and per review row, and it carried every card's full text through the sort. Without row security the same call took 0.8 s.
- **Fix:**
  - `browse_cards` and `browse_card_tags` run as their owner with one up-front caller check, as #125 did for study counts. `browse_cards` sorts and counts narrow rows, then reads full cards only for the page, and takes `p_state`. The app no longer walks the collection in 1,000-card chunks to filter by state.
  - New `browse_card_targets` returns one row for Select all: up to 50,000 ids, the suspended count, the total and the top 300 tags. It reads the internal `browse_card_scope`, which clients can't call.
  - Earlier `browse_cards` arguments and results are unchanged; the `2402eb8` build worked against the new functions on staging.

**Validation:** after rebasing on `a8fd475`: package builds, web typecheck, lint, web tests 886. Old vs new `browse_cards` compared in rolled-back transactions returned identical rows and order: staging (31,968 cards, 11 cases covering all sorts, deck/tag/search filters, offset 20,000) and production's largest collection (9,844 cards, 9 cases). Access probes on staging: another user's cards come back empty from all three functions; anon and direct `browse_card_scope` calls are refused.

**Migration:** staging (applied during development, then corrected to the one-row `browse_card_targets` that is in the file), then production. Production functions are security definer, with `browse_card_scope` not granted to `authenticated` or `anon`. On production's largest collection: page 0.8 s (cold), suspended-only 18 ms, `browse_card_targets` 88 ms for 9,844 ids, tags 24 ms.

**Staging:** `dpl_FKM2iYqmYFRYrGuTQ6WFHvXXh9iK`, release ID `fa21ac3`.
- Scripts carry the release ID. `/api/health` reports the database and both workers ok.
- Signed in as the staging test account (bearer token, 31,968 cards): first page 1.4 s, A–Z 0.7 s, offset 30,000 0.6 s, suspended-only 0.5 s (24,742; was 26.8 s), active-only 0.4 s (7,226), Select all 2.4 s with all 31,968 ids and 300 tags. On the 57-card Chapter 1 deck, batch suspend 0.7 s and unsuspend 0.9 s with the suspended count following; it ended at 0, as before.

**Web/API:** `dpl_3utwagEuXBbky2EC8nCNner1p5NF`, release ID `fa21ac3`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects; `/api/browse/cards` returns 401. Signed-in pages were not opened on production.

**Still open:**
- The web offline layer delays the first Cards request by about 9 s on the 32,000-card account while its local sync database is busy.
- The Tag filter list is capped at 1,000 rows by the API; that account has 45,478 distinct tags.

Rollback reference: web `dpl_Bc27rBijQsFKQRF1MVVVAcYykYpR` (source `04abc42`). The `04abc42` build also works with the new functions, so the migration can stay in place.

## Web, database and worker release — December 1, 2026: very large decks answer quickly; imported subdecks named properly

Release source: `e7f941d` on `main` (#133, merged on top of the #130 release `fa21ac3`). No PowerSync, environment or phone change.
- **Found by:** the AnKing import on staging recorded with #129 (28,653 cards, 33,968 schedules, 20,487 review logs in one deck). Deck stats and search took 7–8 s, the study queue about 5 s, the forecast 22–26 s, and the subdeck came in as `AnKing␟Instructions`. Production's database is the same size as staging's (`shared_buffers` 224 MB against 256 MB).
- **Deck summaries:** `get_study_deck_summaries` ran as the caller, so row security re-proved ownership for every card, schedule and log row. It now runs as its owner and checks once that the caller is `p_user_id` and owns the sources, as #125 did for the per-deck counts. 5 s → 0.9 s as called by the app.
- **Forecast:** new `get_deck_scheduled_reviews(p_deck_id, p_user_id)` returns a deck's scheduled reviews as one JSON array; the route used to page through every schedule, 1,000 per request. About 20 s → 0.3 s for the read.
- **Study queue:** due rows are selected without card content (1,000 AnKing cards are about 5 MB of it) and content is loaded only for the cards a response returns.
- **New-card check:** `count_new_study_cards`, `fetch_new_study_cards` and the summaries' `new_cards_spaced` now ask whether a card is suspended before reading its text, and lower-case the text once. 0.7 s → 0.14 s as called. The predicate is unchanged and still mirrored by `packages/local-db`.
- **Import:** a subdeck stored as `Parent␟Child` is named `Parent::Child`. Decks already imported keep their name.

**Database:** `20261213120000_study_reads_without_row_security` (renumbered from `20261212120000` before the merge, because #130's migration took that version). Same names, arguments and results for the three existing functions, so earlier builds work against it. Execute is revoked from `public` and `anon` on all four.

| | Staging | Production |
|---|---|---|
| Ledger version | `20261201200447` | `20261201202249` |
| Applied | before the staging deploy | after staging passed, before the production deploy |

Both were applied by patching the live definitions and then comparing `md5(prosrc)` with the migration file; production's step was one `DO` block that raises unless all four match. Both databases: `get_study_deck_summaries` `33bbbd0a…`, `count_new_study_cards` `009e9381…`, `fetch_new_study_cards` `db50c156…`, `get_deck_scheduled_reviews` `96a31eaa…`, all `security definer`; anon cannot execute, authenticated and the service role can.

**Validation:** on the PR branch (`bd6c9fe`, with `main` merged in): package builds, web typecheck, web tests 1,042, launch tests 136 node (seven new in `study-reads-access.test.mjs`: owner, another user, service role, signed out) + 427 vitest, anki-import 29, local-db 69, web lint 0 errors. On staging, before and after the migration: summaries, new-card counts and new-card lists identical for the AnKing account and the trial account (65 decks). PR CI was still running at the merge.

**Staging:** `dpl_FYUYwovZAppJ9chPe1NuTcqsfQKk`, release ID `e7f941d`.
- Scripts carry the release ID. `/api/health` reports the database ok.
- Signed-in import of a 12-note package whose deck is stored as `Import smoke␟e7f941d`: 201, deck named `Import smoke::e7f941d`, 12 cards and 12 images, 0 skipped, 0 failed. The test deck and images were removed afterwards.
- AnKing deck, three runs each, signed in as its owner: deck stats 1.3–1.5 s (was 7–8), search 1.7–2.7 s (was 7–8), study queue 1.9–2.1 s (was about 5; 50 cards, all with their text), forecast 3.2–5.1 s (was 22–26; 3,661 scheduled reviews), Cards list 0.4–0.5 s. Counts unchanged (2,694 due, 1,002 new, 28,653 cards).

**Web/API:** `dpl_DyvWt3P18vzuQbuoq2DtmNhpRQkb`, release ID `e7f941d`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 95 requests to the new deployment: 94 at 200 and one 307, no 5xx. No Postgres ERROR or FATAL after the migration. Signed-in pages were not opened on production by the release checks.

**Worker:** the Render Anki worker deployed `04abc42` → `405f411` from the dashboard (`dep-dc7iqv40916s73ai0l20`, 57 s). `405f411` is #135, merged by another session minutes after this release; it contains `e7f941d` and changes no worker or package code. The worker log showed no job since the previous restart.

**Left for later:** `get_study_deck_summaries` still takes about 0.9 s on a 28,000-card deck (its card list is materialised with each card's text); the forecast's remaining seconds on hosted are the simulation itself.

Rollback reference: web `dpl_3utwagEuXBbky2EC8nCNner1p5NF` (source `fa21ac3`), which works against the migrated functions except that nothing needs `get_deck_scheduled_reviews`. Database: re-run the definitions from `20261211120000_study_counts_without_row_security.sql` and `20261112150000_review_order_settings.sql`.

## Web release — December 1, 2026: page reads no longer wait on the local sync database

Release source: `405f411` on `main` (#135, merged on top of the #133 release `e7f941d`, whose migration was already on production). No migration, PowerSync, environment, worker or phone change.
- **Problem:** every `apiFetch` call first ran `tryLocalApi`, which awaited the PowerSync replica before deciding that an online read should go to the server anyway. That meant `waitForReady`, the owner check and the upload-queue count. While sync was busy with a large collection, or another tab held the database, every page read waited. On the staging test account (~32,000 cards, dev site against staging), the Cards request started about 9 s into the load with one other tab open; a background second tab hadn't loaded after 30 s; and on a fresh browser profile the Cards page didn't load within 90 s.
- **Fix** (`lib/offline/local-api.ts`): an online read gives the replica 300 ms to open and say whether local writes are queued, the only reason to read locally while online, and otherwise asks the server. A replica that fails to open also falls through to the server for online reads. Offline reads and all writes still wait for it.

**Validation:** dev site against staging: a fresh profile reached a loaded Cards page in 2.6 s (reloads during the initial sync 2.8–2.9 s); a second tab took 3.0 s. The same headless test with the old waiting behaviour timed out at 90 s. 5 new tests; web typecheck, lint, 1,047 web tests; after rebasing on `e7f941d`, package builds, typecheck and the offline/api/browse/study tests.

**Staging:** `dpl_FJYPqR8fNbhC5esF3BYT3eKtVbLX`, release ID `405f411`.
- Scripts carry the release ID. `/api/health` reports the database and both workers ok.
- Signed in as the staging test account (bearer token, 31,968 cards): first page 1.1 s, A–Z 0.6 s, offset 30,000 0.7 s, suspended-only 0.8 s, active-only 0.5 s, Select all 2.1 s with all 31,968 ids. Chapter 1 batch suspend 0.7 s and unsuspend 0.4 s; it ended at 0 suspended, as before.
- The browser-side change was not exercised on hosted staging: Turnstile keeps Sign in disabled in headless Chrome.

**Web/API:** `dpl_7uu6KjrCMhfs1uViZRm3V3vkueYv`, release ID `405f411`, offline media disabled, promoted to https://www.deephaus.ai on December 1. It was deployed after #133's production deploy was ready and its record was on `main`.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects; `/api/browse/cards` returns 401. Signed-in pages were not opened on production.

**Still open:** the Tag filter list is capped at 1,000 rows by the API; the staging test account has 45,478 distinct tags.

Rollback reference: web `dpl_DyvWt3P18vzuQbuoq2DtmNhpRQkb` (source `e7f941d`, the #133 release).

## Web, database and Anki worker release — December 1, 2026: import shutdown and cleanup, fresh upload tokens, true "not started" count

Release source: `f4d112a` on `main` (#132, on top of #133 `e7f941d` and #135 `405f411`). Migration `20261214120000_deck_summaries_count_new_cards` applied to staging (`deck_summaries_count_new_cards`) and production before the deploy. No PowerSync or environment change. The phone change ships in the next TestFlight build.
- **Found by** importing the full AnKing deck (5.4 GB, 28,654 notes, 41,011 images, review history) into the staging test account.
- **Anki worker:** SIGTERM stops the running import (download, media or card batches), removes its partial decks and media, and puts the job back to `pending` with its package still stored. Before, it tried to finish an hours-long job past the host's grace period. Tested live on staging: stopped within seconds, requeued, no decks left. `render.yaml` sets `maxShutdownDelaySeconds: 120`, which only applies on a Blueprint sync (not confirmed; the dashboard has no field for it).
- **anki-import:** a failed or stopped import removes the media it uploaded. The first AnKing run had left 6,538 images (979 MB).
- **Web upload:** the TUS upload reads the current access token for every request (tokens last an hour).
- **Import job status:** a queued job fails, and its package is removed, when the `anki-worker` heartbeat is more than 5 minutes stale. The progress label names the stage (waiting, reading, copying images, adding cards). The job response no longer includes `storage_path`.
- **Deck counts:** `get_study_deck_summaries.new_card_count` counted state-0 review rows (one per cloze gap, suspended included): AnKing showed "0 on track · 2,694 due · 28,653 not started". It now uses `count_new_study_cards`' rule, with new `suspended_card_count` and `due_card_count` columns, and the panel adds a suspended share. AnKing now reads 217 on track · 2,694 due · 1,002 not started · 24,740 suspended. Offline summaries (local-db) and the phone's seen share count the same way.

**Validation:** web tests 1,056, phone 231, local-db 70, anki-import 34; web, worker and phone typecheck; lint clean. Migration, as a temporary copy on staging called as the signed-in test user: `new_card_count` equal to `count_new_study_cards` on all 29 decks, other counts unchanged, 1.2 s; another user or anon gets no rows. Production after applying: owner rights, anon cannot execute, `new_card_count` equal to `count_new_study_cards` on 160 decks across 7 users, none above its card total; 1.1 s for the largest account (132 decks) as a signed-in user.

**Staging:** `dpl_8VkqHAz1CZoW2Xy3275oPzoVg3P5`, release ID `f4d112a`.
- Scripts carry the release ID. `/api/health` reports the database and both workers ok.
- Signed in as the staging test account: `/api/stats/dashboard` 2.2 s, with AnKing at 28,653 total, 1,002 new, 24,740 suspended, 2,694 due cards; forecast 3.5 s (3,661 scheduled, 1,002 new remaining); `/api/study/decks` 1.5 s, 29 decks; the AnKing import job reads `ready` with no `storage_path`.

**Web/API:** `dpl_C1SrDqwxS7K8t5HsTdrGv5M7CnJB`, release ID `f4d112a`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/api/study/decks` and the import job route return 401. The first 94 requests: 92 at 200, 2 at 401, no 5xx. Signed-in pages were not opened on production.

**Worker:** the Render Anki worker deployed `405f411` → `f4d112a` from the dashboard (`dep-dc7jhn95efls739rn53g`, 1 min 18 s), with no import or export job pending or processing. Its heartbeat resumed within a minute.

**Left for later:** `get_dashboard_metrics`' own per-deck `new_card_count` (used only when the summaries call fails) still counts rows. Re-imports store their images again.

Rollback reference: web `dpl_7uu6KjrCMhfs1uViZRm3V3vkueYv` (source `405f411`), which reads the summaries' columns by name and ignores the new ones. Database: re-run `get_study_deck_summaries` from `20261213120000_study_reads_without_row_security.sql` (drop the four-argument function first; its columns differ). Worker: Render rollback to `405f411`.

## Database and web release — December 1, 2026: a searchable Tag filter on the Cards page

Release source: `ea98273` on `main` (#136, merged on top of the #132 release `f4d112a`). Migration `20261215120000_browse_tag_search.sql` was applied to staging and then production before the web deploys; it was renumbered from `20261214120000` after #132 took that number. No PowerSync, environment, worker or phone change.
- **Problem:** the Tag filter listed every tag from `browse_card_tags` in one dropdown, and the API returns at most 1,000 rows. On the staging test account (45,478 tags, mostly AnKing `#AK_…::` tags), only the alphabetically first 1,000 were offered, so a tag like "Cardiology" couldn't be chosen. The page also cleared any chosen tag missing from that list.
- **Fix:**
  - `browse_tag_options` (owner-run, same caller check as `browse_card_tags`) returns tags containing a query, with card counts: exact match first, then prefix matches, then the most used. It returns at most 500, plus the total number of matches.
  - `GET /api/browse/tags` searches it, 200 per call.
  - The Tag menu (`components/browse/tag-filter-menu.tsx`) has a search box and shows the most used tags before typing, with counts, an "N more" note, and Enter for the best match.
  - After a deck change, the chosen tag is checked against the server.

**Validation:** dev site against staging: the menu opened in 1.4 s with the top tags; "cardio" + Enter filtered to 139 cards and stayed selected; switching to Chapter 1 kept the tag, and to Boneology (which doesn't have it) cleared it. As the signed-in user, the function took about 1 s across the whole collection and 3 ms within a deck. An exact match came first and `%_` was treated literally; another user's tags came back empty. After rebasing on `f4d112a`: package builds, web typecheck, lint, 1,058 web tests.

**Migration:** production `browse_tag_options` is security definer, granted to `authenticated` and `service_role` only. On production's largest collection (1,635 tags): 55 ms without a query, 48 ms with one.

**Staging:** `dpl_BSpuEw2mb8ThxuHZTKtQiLu9Z6QE`, release ID `ea98273`.
- Scripts carry the release ID. `/api/health` reports the database and both workers ok.
- Signed in as the staging test account (bearer token):
  - `/api/browse/tags` returned the top 200 of 45,478 in 0.7 s; "cardio" returned Cardiology (139) first in 1.2 s; the Chapter 1 deck returned 25 in 0.13 s; a query with no matches returned empty.
  - `/api/browse/cards?tag=Cardiology` returned 139 cards.
  - The #130 checks still pass: pages 0.4–1.0 s, Select all 1.5 s for 31,968, and a Chapter 1 suspend/unsuspend round trip that ended at 0.
- Signed out, `/api/browse/tags` returns 401.

**Web/API:** `dpl_2juLr4aAyKFnPawRfaiYBwGLcBc3`, release ID `ea98273`, offline media disabled, promoted to https://www.deephaus.ai on December 1.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects; `/api/browse/tags` returns 401. Signed-in pages were not opened on production.

Rollback reference: web `dpl_C1SrDqwxS7K8t5HsTdrGv5M7CnJB` (source `f4d112a`, the #132 release). The migration only adds a function, so it can stay in place.

## Web and worker release — December 1, 2026: one slow database write no longer fails a large Anki import

Release source: `83bb0af` on `main` (#137, merged on top of the #136 release `ea98273`). No migration, PowerSync, environment or phone change.
- **Found by:** the first AnKing import on production (5.49 GB, 28,654 notes, 20:30–20:57 UTC, into the owner's account through the web app). Browser upload 10 min 47 s; the Render worker claimed the job in 4 s, downloaded and parsed in 3 min 5 s, and uploaded 40,974 images in 11 min 14 s (14–16 ms each, as on staging). In the card phase the 35th `insert into cards` (500 rows) was cancelled, "canceling statement due to statement timeout", inside `private.prevent_deleted_account_writes`: PostgREST's `authenticator` role has `statement_timeout=8s` and `service_role` sets none. The 34 batches before it took about 2.5 s each. The importer's cleanup (`delete from projects`, cascading through 17,000 cards) hit the same limit.
- **Left in the account and removed by hand the same evening, at the owner's say-so:** a partial deck (17,000 cards, 22,094 schedules, 14,560 review logs) with one `delete from projects` over a direct connection, and 40,974 images (5.3 GB) through the Storage API. The account's review count returned to its real value.
- **Cause:** nothing about that batch. Staging's run of the same package had 5–9 s gaps between some batches; the database stalls for seconds now and then under this load and the importer had no tolerance for it.
- **Fix** (`packages/anki-import/src/index.ts`): cards go 200 per request; a write that times out is split in half and sent again (down to 25 rows), and one that fails on a dropped connection or a busy database is tried again, five tries in all; decks, sources, generation jobs, cards and review logs carry ids chosen by the importer and schedules their natural key, so a resend is `upsert … ignoreDuplicates` and cannot duplicate rows; a failed import's cards are deleted 100 at a time before its decks, including any batch whose outcome is unknown.

**Validation:** on the PR branch (`ea124bf`): anki-import 40 tests (six new in `write-retries.test.ts`), typecheck for web, the Anki worker and anki-import, web tests 1,058, launch tests 136 node + 428 vitest. Staging, real writes through PostgREST with trouble injected at the HTTP layer (throwaway user, removed afterwards): a card batch stored but answered with a timeout and a schedule batch refused with a timeout ended with exactly 1,000 cards, 2,000 schedules and 1,000 review logs; a 3,000-card import refused after 1,400 cards left nothing behind. PR CI was still running at the merge.

**Staging:** `dpl_9zUmtQW7RpGyiUvWzWiFA36jsqtP`, release ID `83bb0af`.
- Scripts carry the release ID. `/api/health` reports the database ok.
- Signed-in import of a 12-note package through `POST /api/import/anki` (the signed-in user's own database rights, ids chosen by the importer): 201, 12 cards, 12 images, 0 skipped, 0 failed, subdeck named `Import smoke::83bb0af`. The test deck and images were removed afterwards.

**Web/API:** `dpl_27Y1oz7hzrM38eUrKtyS2WqfYv53`, release ID `83bb0af`, offline media disabled, promoted to https://www.deephaus.ai on December 1, after another session's #136 deploy (`dpl_2juLr4aAyKFnPawRfaiYBwGLcBc3`) finished.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects.
- The first 93 requests to the new deployment: 92 at 200 and one 307, no 5xx.

**Worker:** the Render Anki worker deployed to `83bb0af` with "Deploy a specific commit" (`dep-dc7kgep7lnhs73c2do00`, 1 min 15 s), because `main` had moved on to another session's #131. Its log showed no job in the hour before; production `/api/health` reports both workers ok afterwards.

**Not tested:** real 8-second stalls (the staging timeouts were injected); a worker killed outright still leaves its partial deck and images. The production AnKing import is to be run again on this build.

Rollback reference: web `dpl_2juLr4aAyKFnPawRfaiYBwGLcBc3` (source `ea98273`); Anki worker: the previous deploy in Render.

## Web release — December 1, 2026: the desktop app's local copy works on a large collection

Release source: `e09dae0` on `main` (#131, merged on top of another session's #137 release `83bb0af`). No migration, no PowerSync, environment, worker or phone-build change. The desktop shell's own changes (`apps/desktop`) reach users only with the next desktop release; everything below that runs in the web app reaches the desktop app with this deploy.
- **Problem:** the desktop app keeps the whole collection on disk, but on the staging test account (31,968 cards, 40,836 images) nothing could be read from it. After a reload with no connection, Home, Decks and Cards stayed on loading skeletons: the local deck counts joined cards to reviews with a `LEFT JOIN`, which SQLite cannot index on a replicated table (still running after 8 minutes), and local queries run one at a time. Images downloaded one at a time (about 4.5 hours for this library), a failed image was never retried, and the window used about 1 GB.
- **Fix:**
  - Local deck counts and the card state breakdown (`packages/local-db`, shared with the phone) use indexed shapes: inner joins on the review rows plus `NOT EXISTS` for cards without one, today's grades looked up through the review log's card index, and the new-card rule worked out once per card in a materialized CTE. They count what #132 made them count.
  - The desktop app gives SQLite a 256 MB page cache (128 MB at 4 GB of memory; browsers keep 50 MB), so passes over the cards stop re-reading them from IndexedDB.
  - Image downloads: four at a time on desktop, a failed file retried on later passes after 30 s (up to four tries), a run of eight failures ends the pass. Each image is checked with `createImageBitmap` and released, instead of an `<img>` whose decoded copy stayed in Chromium's 512 MB image cache.
  - The sidebar no longer says "Your decks will show up here" while decks load; Downloads settings say "this computer" in the desktop app.

**Validation:** on the merge commit in a clean checkout: package builds, web, phone and desktop typecheck, 1,065 web tests, 77 local-db tests (including a comparison of the rewritten queries with #132's versions on mixed collections), media and Anki import tests. PR CI passed on the branch. In the unpackaged desktop shell against a local production build on the 32k-card account: local deck list 7.0 → 1.1 s, dashboard 8.0 → 1.4 s, a 28,653-card deck's study queue 9.1 → 0.7 s; window footprint (vmmap, no tooling attached) 1,024 → 393 MB; image downloads 2.5 → 9.6 a second.

**Staging:** `dpl_HtWdgshmkUHV8GM2zp9M2ZF1oob4`, release ID `e09dae0`.
- Scripts carry the release ID. `/api/health` reports the database and extraction worker ok (no Anki worker runs against staging).
- Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/api/study/decks` returns 401.
- In the desktop shell itself (staging variant, session cookie for the staging test account): the full collection (31,968 cards) synced in 30 s; `PRAGMA cache_size` -262144; local `/api/study/decks` 1.1 s, `/api/stats/dashboard` 1.4 s, `/api/study/finish` 1.1 s; local and server agree on 2,923 cards waiting; Downloads read "this computer" and were downloading; with the connection cut, Home reloaded in 4.6 s and Decks in 4.9 s; no page errors.

**Web/API:** `dpl_C6X9ymegwuCg66D3288HK7cAEDvg`, release ID `e09dae0`, offline media disabled, promoted to https://www.deephaus.ai on December 1, after #137's production deploy (`dpl_27Y1oz7hzrM38eUrKtyS2WqfYv53`) finished.
- Scripts carry the release ID. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/community` redirects; `/api/study/decks` returns 401.
- The first 99 requests to the new deployment: 97 at 200, one 307, one 401, no 5xx. Signed-in pages were not opened on production.

**Not tested:** the phone (the shared query and retry changes were typechecked only); the image check in a browser tab (measured in the desktop shell only); local reads in a browser tab on a collection this size still take about 7 s with the 50 MB cache.

Rollback reference: web `dpl_27Y1oz7hzrM38eUrKtyS2WqfYv53` (source `83bb0af`, the #137 release). No database change to undo.

## Desktop release — December 1, 2026: 1.0.3

Release source: `9f917f8` on `main` (the version bump on top of #131's shell changes, the Exams menu item and the Dekki icon), tag `desktop-v1.0.3` (electron-builder also made `v1.0.3`), GitHub release `v1.0.3`, workflow run 46783401817, published 01:09 UTC on December 2.

- **What changed in the shell.** A window reopened from the Dock, by launching the app again or from a notification click now loads the app instead of staying empty, and the session is set up once, so the user agent is tagged once. Permission checks accept the app's workers (storage, notifications) by their origin. The bundled offline page is the only `file:` page the window may navigate to, so its Retry works. `⌘4` opens Exams. New Dekki icon; the product name stays DeepHaus.
- **Process.** The first draft request was rejected (a short SHA is not a valid target); the draft was created again with target `main` 13 seconds after the tag push, while the build was still queued, so `releases/latest` never moved early. It was published after the files were checked.
- **Checked on the release files.** 15 assets, the same set as 1.0.2. The macOS app in the `.zip` is 1.0.3, universal, passes `codesign --deep --strict`, is accepted by `spctl` as Notarized Developer ID and is stapled, and its `app.asar` contains the new window code. The packaged app, launched with a throwaway profile, opened `www.deephaus.ai/login` with the desktop bridge and one `DeepHausDesktop/1.0.3` user-agent tag. The Windows x64 installer has an empty certificate table and no Apple certificate name. After publishing, all seven `/download` links return 200 and all three update feeds report 1.0.3. Desktop tests (14) and typecheck pass.

**Not tested:** the staging pre-release step was skipped; Windows and Linux were built but not run; Windows stays unsigned, so SmartScreen may warn; sign-in and an update from an installed 1.0.2 were not tried.

Rollback reference: unpublish `v1.0.3`, which makes `v1.0.2` latest again. Updaters that already installed 1.0.3 stay on it; to move them back, publish the 1.0.2 build under a higher version.

## Database and web release — December 1, 2026: a large deck's pages ask the database for far less

Release source: `0f16d3d` on `main` (#139). Migration first, then web. No PowerSync, environment, worker or phone-build change.

- **Problem:** after the production AnKing import (28,654 cards in one deck) the deck endpoints were slow and uneven: deck stats 1.6–2.3 s, study queue 2.3–10.8 s with one 500, forecast 3.1–8.9 s, search 2.1–6.1 s, and eight statement timeouts in three minutes. The same queries alone took 0.09–1.2 s.
- **Fix (queries):** `get_study_deck_summaries` reads the deck's cards, the user's schedules and the user's review logs once each, stacked with `UNION ALL` and grouped by card (it looked each card up six times: 529,000 buffer reads for one deck). Deck stats come from that one call instead of five. The study queue gets due cards from the new `get_deck_due_reviews` in one call (was four paged requests through row security) and new cards with their count from the new `get_new_study_cards` in one pass. `get_deck_scheduled_reviews` and `count_new_reviews_today_for_deck` start from the user's rows. `browse_cards` folds case byte by byte for all-ASCII searches. The forecast simulation runs in 12 ms slices so it no longer holds up other requests in the same process. Global search counts due cards only for decks that matched.

**Validation:** on the merge commit in a clean checkout: package builds, web typecheck, 1,068 web tests, 141 database tests, including `deck-counts-one-pass.test.mjs`, which rebuilds the previous functions and compares them with the new ones on three random multi-user data sets. PR CI passed. Before the merge, hosted staging (old code) and the branch returned identical deck stats, study queues, overview, searches and card lists for the staging AnKing deck.

**Database:** `20261217120000_deck_counts_in_one_pass` (renumbered from `20261216120000` before the merge, because #138 uses that version). Applied to staging earlier in the day and to production before the web deploy, as two ledger entries (`deck_counts_in_one_pass`, `deck_counts_in_one_pass_browse_search`); the migration itself raised unless every function body's `md5(prosrc)` matched the file. `browse_cards` was applied by patching the deployed function, which differs from its own migration file by a comment. Same names, arguments and results, except `get_deck_scheduled_reviews` now answers in `json` (was `jsonb`), which callers read the same way, so the previous build worked against it. On production the new functions return the known counts for the AnKing 2 deck (28,654 cards, 3,343 due, 2,694 due cards, 1,003 new, 24,740 suspended).

**Staging:** `dpl_FYf4ELGeRVHc9t2UNHNLtGx2rJDs`, release ID `0f16d3d`.
- `/api/health` reports the database and extraction worker ok (no Anki worker runs against staging). Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/api/study/decks` returns 401.
- Signed in as the staging AnKing account, each request alone (four runs, new build / previous build `dpl_HtWdgshmkUHV8GM2zp9M2ZF1oob4`, both against the new functions): deck stats 0.39–0.54 s / 0.64–0.75 s, study queue 0.71–0.88 s / 1.2–1.6 s, search 0.52–0.58 s / 0.76–1.1 s, card list 0.33–0.39 s / 0.32–0.50 s, forecast 3.2–3.4 s / 3.0–3.7 s.
- The six deck requests fired together (four rounds, median, new / previous): deck stats 1.1 s / 1.7 s, study queue 1.3 s / 2.6 s, search 1.3 s / 1.9 s, card list 0.8 s / 1.6 s, forecast 4.5 s / 4.4 s.

**Web/API:** `dpl_4Td4ySJDtn2KRdUeYZwWNKZz9hnE`, release ID `0f16d3d`, offline media disabled, promoted to https://www.deephaus.ai on December 1 (04:15 UTC on December 2).
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/community` redirects; `/api/study/decks` returns 401.
- Signed in as Luke on the AnKing 2 deck: deck stats returns the right counts in 1.05–1.09 s when the deck's rows are in memory.

**Production is still slow, and why.** The same requests on production, one at a time, took: deck stats 2.3–5.3 s, study queue 1.9–3.0 s, forecast 4.2–7.1 s, search 3.0–6.4 s; fired six at once, most returned 500 after 10–29 s (20 statement timeouts in two minutes, all from this test). The cause is the database server, not the queries: production runs on Supabase's Nano compute (408 MB of RAM), and its dashboard showed 700 MB in swap and memory commitment of 1.8 GB, flagged severe, for the whole hour before the test. Postgres reports every block as a cache hit, yet the first read of the deck's rows after about a minute idle takes 3–10 s while the kernel reads them back from swap, and 13 ms straight afterwards. A deck stats call touches about 82 MB of table pages and a search about 50 MB more, which no longer fit. Staging, where the numbers above come from, has settings that match a 1 GB server. Compute size is a billing setting and was not changed.

**Compute changed to Small, same evening.** Luke approved moving production from Nano to Small (2 GB; the dashboard's review showed $9.68 to $14.83 a month). Postgres restarted at 04:47:31 UTC on December 2 with `shared_buffers` 512 MB, `effective_cache_size` 1.5 GB and 90 connections. The restart interrupted #138's shared-image upload at 19,511 files (a 521 from the API); the upload can be run again and skips what is stored. Afterwards PowerSync replication was streaming on its slot, `/api/health` ok, and the function bodies unchanged. The same signed-in requests on the AnKing 2 deck, one at a time (four runs): deck stats 0.48–0.66 s, study queue 0.85–1.03 s, search 0.66–0.92 s, card list 0.37–0.42 s, deck list 0.11–0.61 s, forecast 3.3–3.9 s. Six at once (two rounds): all 200, deck stats 0.55–1.1 s, study queue 1.3–1.6 s, search 1.2–1.3 s, forecast 4.5–5.8 s.

**Not tested:** the phone (no phone change); the forecast slicing under real concurrent load. The forecast's own simulation takes about 3 s on the hosted servers for 3,661 scheduled cards and is now the slowest deck request on staging. When the summaries call fails, deck stats falls back to the four older counts, which makes a timeout slower; that fallback was for the release window and can go.

Rollback reference: web `dpl_C6X9ymegwuCg66D3288HK7cAEDvg` (source `e09dae0`), which works against the new functions. Database: re-run the functions from `20261214120000_deck_summaries_count_new_cards.sql`, `20261213120000_study_reads_without_row_security.sql` and `20261215120000_browse_tag_search.sql` (drop `get_deck_scheduled_reviews` first; its return type differs).

## Database, worker and web release — December 2, 2026 (UTC): Anki import images are stored once

Release source: `2fae4c3` on `main` (#138, merged on top of another session's #139 release `0f16d3d`). Migration first, then the Anki worker, then web; the order matters, because a worker without this change would treat the images a slim package leaves out as missing. No PowerSync, environment or phone-build change.

- **Problem:** every Anki import stored every image again under a random path. A production AnKing import (5.76 GB, 41,017 media entries) took about 40 minutes (24 uploading the package, 16 on the worker) and added 5.6 GB of storage, every time.
- **Fix:**
  - Import media is named by its content (`<sha256>.<ext>`): a user's own copy in `<userId>/anki/sha256/`, or a shared pool (`shared/`) for decks that are already public. `anki_media_blobs` records what is stored. The importer hashes its files, looks them up and uploads only the missing ones.
  - For packages over 50 MB the web app reads the zip's file list from the file, hashes the media, asks `POST /api/import/anki/media/known` which keys the server has, and uploads a slim package without them. `ANKI_SLIM_UPLOADS=0` turns this off.
  - A failed or stopped import keeps the images it stored (an earlier deck may use them; the retry finds them). Files of a type or size the bucket refuses are skipped before upload.
  - The phone still uploads the whole file; the server then skips what it already has.

**Validation:** on the merged branch: package builds, typecheck for web and the Anki worker, anki-import 55 tests, web 1,080 tests, launch 432 tests. PR CI passed. The launch-staging trial with the real AnKing package is in `docs/anki-upload-acceptance.md` ("Media stored once").

**Database:** `20261216120000_anki_media_blobs` (table plus `lookup_anki_media` and `record_anki_media`, `service_role` only; it only adds). Applied to staging on December 1 during the trial and to production before the merge. Function bodies match on both (md5 `1d77ccc8…` and `aff039ee…`); row security is on with no policies.

**Worker:** the Render Anki worker deployed `83bb0af` → `2fae4c3` with "Deploy a specific commit" (`dep-dc7pp4p7lnhs73futbog`, 1 min 26 s), with no import or export pending or processing. Production `/api/health` reported both workers ok afterwards.

**Staging:** `dpl_Bg4QdAKZQSiXWkkppbpVXTpXxPNR`, release ID `2fae4c3`.
- Scripts carry the deployment. `/api/health` reports the database and extraction worker ok (no Anki worker runs against staging; one was run on a Mac for these checks).
- Signed in through the API as a new synthetic account, with the staging pool seeded: `prepare` returns `slimUploads: true`; `media/known` recognised 40,967 of 40,967 AnKing keys in 5.8 s, answers 400 for a malformed key and 401 signed out; a slim AnKing package (22 MB, built in Chrome from the real file) imported on the worker in 111 s: 28,654 cards, 40,974 images all reused, 0 failed, nothing stored in the account.
- The hosted sign-in page has a Turnstile check that an automated browser does not pass, so the browser flow was run against a local production build of the same commit pointed at staging: 20 s checking images, 22.4 MB uploaded in 5 s, worker 108 s, 2 min 18 s in all.
- The synthetic account was removed afterwards.

**Web/API:** `dpl_HwtZvoMwpDqEKuggsTDSmXk71sHj`, release ID `2fae4c3`, offline media disabled, promoted to https://www.deephaus.ai at about 04:35 UTC on December 2, after checking that the live release (`0f16d3d`) is an ancestor.
- Scripts carry the deployment. `/api/health` is ok, with the database and both workers ok.
- Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects; `POST /api/import/anki/media/known` and `/prepare` return 401.

**Shared pool:** production seeded from the AnKing package with `scripts/media/seed-shared-anki-media.mjs --production`: 40,967 files, 5.64 GB, 40,967 index rows, none without a file. The first run (8 at a time) stopped at about 19,500 files when Postgres restarted for the move to Small compute at 04:47 UTC; the second run (16 at a time) added the other 21,967 in 575 s. The script now carries on past a record or upload it cannot make and says to run it again.

**Production import** (05:01 UTC, the owner's account, his Chrome, the real AnKing package, scheduling kept, deck "AnKing dedup test"): the worker claimed the job 4 s after it was queued and finished in 53 s: 28,654 cards, 33,968 schedules, 20,487 past reviews, 40,974 images all reused from the pool, 37 skipped, 0 failed, nothing stored in the account. Every card but one equals the same position in the "AnKing 2" deck imported on December 1 (text with image addresses reduced, tags and type); the one that differs was edited in that deck at 04:55 UTC. A sampled image loads from `shared/` and hashes to its name. The time the browser spent checking and uploading was not recorded, because the import was started by hand. The test deck was removed afterwards with one `delete from projects` over a direct connection; the account is back to 10 decks and its review count to the value before plus the 11 reviews made in between.

**Not tested:** the phone (no phone build; it gets the server-side part only); a first-time import of a deck that is not in the pool on production (no faster than before); a real 4 GB slim upload over the network (built and read back locally only).

Rollback reference: web `dpl_4Td4ySJDtn2KRdUeYZwWNKZz9hnE` (source `0f16d3d`), which uploads whole packages; the new worker handles those as before, so the worker can stay. If the worker is rolled back too, roll the web app back first. The migration only adds a table and two functions and can stay. Cards imported since point at `anki/sha256/` and `shared/` files, which nothing deletes.

## Web release — December 2, 2026: the forecast grades one rating at a time

Release source: `c54c06c` on `main` (#140, merged on top of #138's release `2fae4c3`). No migration, no PowerSync, environment or worker change. The scheduling change reaches the phone with its next build.

- **Problem:** after #139 and the move to Small compute, the forecast was the slowest deck request: 3.2–3.9 s for the AnKing deck, nearly all of it the simulation on the web server. It grades about 23,500 simulated reviews over 90 days, and each one worked out all four ratings and kept one.
- **Fix:** `grade()` in `@deephaus/scheduling` asks ts-fsrs for the chosen rating only (`scheduler.review`); the library runs the same per-rating code from the same prepared card for a preview and a review, so the result is the same. With easy days active it still computes all four, because easy days adjust a rating's interval against its neighbours'. New `advance()` returns only the next state, for simulations. Real grading on web, phone and desktop goes through `grade()` and so takes the one-rating path.
- **Also:** deck stats reports a failed summary call instead of retrying with the four older counts, which had turned a database timeout into a 20 s wait.

**Validation:** on the commit in a clean checkout: package builds, web typecheck, 1,080 web tests, 77 local-db tests and 136 scheduling tests, including the new `grade-one-rating.test.ts`: `grade()` and `advance()` equal the preview's entry for every rating on 400 random cards (new, learning, review, relearning; FSRS-6 and FSRS-7) with fuzz off, fuzz on, 85% retention and easy days, plus a card rebuilt from a complete history. PR CI passed. The simulation on the staging AnKing deck's data (3,661 scheduled cards, 1,002 new, 90 days) on a Mac: 515 ms before, about 205 ms after, with an identical result.

**Staging:** `dpl_Bd6LCnMLHxkd4Xj8EzMKtzj62Wi5`, release ID `c54c06c`.
- `/api/health` reports the database and extraction worker ok (no Anki worker runs against staging). Signed out, `/` and `/login` return 200; `/api/study/decks` returns 401.
- Signed in as the staging AnKing account: forecast alone 1.5–2.0 s after a first 2.4 s (was 3.2–3.4 s); with the six deck requests fired together 2.7–3.2 s (was about 4.5 s). Deck stats 0.46–0.56 s, study queue 0.73–0.79 s, card list 0.37–0.50 s, as before.

**Web/API:** `dpl_7UBoJewZXXvKjF63vtbZJFpJ3anW`, release ID `c54c06c`, offline media disabled, promoted to https://www.deephaus.ai on December 2.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/community` redirects; `/api/study/decks` returns 401.
- Signed in as Luke on the AnKing 2 deck (four runs, one at a time): forecast 1.5–2.2 s (was 3.3–3.9 s on Small before this release), deck stats 0.42–0.52 s, study queue 0.81–0.93 s, search 0.64–0.72 s after a first 2.1 s, card list 0.31–0.45 s. Six at once (two rounds): all 200, every request done in 2.3–2.4 s (was 4.5–5.8 s). The forecast answers for 3,661 scheduled cards: 20,823 reviews and 900 new cards over 90 days.

**Not tested:** grading a real card on production after the deploy (covered by the comparison test only); the phone and desktop builds, which take the change with their next release; the forecast chart in a browser (its data is unchanged).

Rollback reference: web `dpl_HwtZvoMwpDqEKuggsTDSmXk71sHj` (source `2fae4c3`, the #138 release). No database change to undo.

## Web release — December 2, 2026: Select all on the Cards page no longer crashes

Release source: `ee1cdf0` on `main` (#141, merged on top of #140's release `c54c06c`). No migration, no PowerSync, environment or worker change. Web and desktop only; the phone doesn't use Select all's `select_all=1` request.

- **Problem:** Select all on `/cards?deck=…` showed "This screen could not load" (PostHog `$exception` 2026-12-02 05:07 UTC on release `2fae4c3`, and twice on `/cards` on 2026-12-01: `Cannot read properties of undefined (reading 'length')` at `allMatching.ids.length`). `apiFetch` serves `/api/browse/cards?select_all=1` from the PowerSync replica when offline, when uploads are still queued, or after a failed server request; the local route ignored `select_all` and returned a page of cards, which the page stored as the selection.
- **Fix:** `browseLocalCardTargets` in `@deephaus/local-db` mirrors the `browse_card_targets` RPC (ids in deck order up to 50,000, suspended count, top 300 tags, `truncated`, same deck/tag/search/state filters; suspended is a correlated `EXISTS` per card, no join onto `card_reviews`). The local route answers `select_all=1` with it. The Cards page reports a response without `ids` as "Couldn't select every card: …" instead of storing it.

**Validation:** 80 local-db tests, including the new `browse-select-all.test.mjs`; web typecheck and lint (no errors); PR CI passed. Against staging with `pnpm dev:web` in headed Chrome, the test account's 57-card deck taken offline: the old code showed the error screen with the same TypeError, the fix selected all 57. Offline, the local answer took about 17 s in the dev build both before and after (the replica answering slowly; not changed here).

**Staging:** `dpl_FfsfKDyGAfRGgfZXcjPpLtSvxJrH`, release ID `ee1cdf0` (in `main-app-*.js`).
- `/api/health` returns 503 only because no Anki worker runs against staging (the previous staging deploy returns the same); the database and extraction worker are ok.
- Signed in with a bearer token as the staging test account: card page 50 of 57; `select_all=1` for the deck returns 57 ids of 57 in 262 ms (25 tags, not truncated); `select_all=1` across every deck returns 31,968 ids of 31,968.

**Web/API:** `dpl_CGq8Qb819KKia1dyHazQLJkqW2AK`, release ID `ee1cdf0`, offline media disabled, promoted to https://www.deephaus.ai on December 2.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/` and `/login` return 200 and `/cards` redirects. The first runtime log records show no 5xx.

**Not tested:** Select all signed in on production (no production test account was used); the offline path on a deck the size of the one that crashed; the desktop app, which loads the hosted site and takes the fix with it.

Rollback reference: web `dpl_7UBoJewZXXvKjF63vtbZJFpJ3anW` (source `c54c06c`, the #140 release). No database change to undo.

## Web release — December 2, 2026: card images load again

Release source: `030b36f` on `main` (#142, merged on top of another session's #141 release `ee1cdf0`). No migration, PowerSync, environment, worker or phone-build change.

- **Problem:** card images stopped loading everywhere (review, card lists, image occlusion) on production and staging. The app showed every card image through Storage's image resizing service (`/storage/v1/render/image/public/card-media/…`). The organization's Pro plan includes 100 distinct resized images per billing period; with the spend cap on, the service then answers every request with "Too many requests". Studying the imported AnKing deck (41,000 images) used the allowance up. The stored files themselves were fine.
- **Fix** (`packages/shared/src/card-media-url.ts`): `cardMediaDisplayUrl` and `cardMediaDisplayUrlSized`, which every web and phone surface goes through, return the stored file's address; a resizing address saved in a card is turned back into the file's address. Images are no longer downscaled or converted to WebP on the way out.

**Validation:** new `tests/launch/card-media-url.test.ts`; web typecheck and 1,080 web tests, launch suite 436 tests, phone typecheck; PR CI passed. Local web app against staging: 25 cards of an imported image deck reviewed in Chrome, 214 image requests, all for stored files, none failed.

**Staging:** `dpl_FZExuoggr1FoV6R4zFighVMudiQ1`, release ID `030b36f`. The page scripts build stored-file addresses and no resizing addresses (production's previous scripts built resizing addresses).

**Web/API:** `dpl_Gi66YDjnjNbTxzA1GwKSR3Zv1wmZ`, release ID `030b36f`, offline media disabled, promoted to https://www.deephaus.ai on December 2, after checking that the live release (`ee1cdf0`) is an ancestor.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login` and `/pricing` return 200; `/community` redirects. Page scripts build stored-file addresses only.
- Signed in as the owner in his Chrome: an AnKing heart-sound card in Cards shows its image (loaded from `…/anki/…`), every card-media image on the page answers 200, and none is requested through the resizing service. Nothing was edited or graded.

**Not fixed by this release:** phone builds already installed keep asking the resizing service until a new build ships (or until the spend cap is turned off).

Rollback reference: web `dpl_CGq8Qb819KKia1dyHazQLJkqW2AK` (source `ee1cdf0`), which brings the broken images back while the allowance is used up.

## Web release — December 2, 2026: the offline image library scans in short batches

Release source: `ff64ac3` on `main` (#143, merged on top of #142's release `030b36f`). No migration, no PowerSync, environment or worker change. It takes effect where offline images are on: the desktop app (which loads the hosted site) and hosted staging. Production web keeps offline images off (`NEXT_PUBLIC_OFFLINE_MEDIA_ENABLED=false`), so browsers there see no change. The phone shares the code and needs a new build.

- **Problem:** the offline image library listed its images with one query over every card's text, sorted by due date. On a 32k-card replica that held the single local database connection for about 2.5 s, and it reran at startup, every 60 s, on focus, on each online/offline change and after every sync. Any local read made meanwhile waited: offline Select all took 5.2 s with a fully synced replica, though its own query takes 1–2 ms.
- **Fix:** `getLibraryMedia` walks cards by id 500 at a time and sorts by due date in JS (the same order). The due lookup uses `+cr.user_id` so it stays on the `card_id` index. `createLibraryMediaSource` keeps the last list until a card, deck, source or job row changes (PowerSync `onChange`), a Retry, or 15 minutes; web and phone libraries use it.

**Validation:** on a synced 32k-card staging replica in headed Chrome (dev build, offline images on): the longest wait for any local read during the startup scan went from ~2 s to 67 ms; in the 15 s after going offline from ~2 s to 2 ms (no rescan); offline Select all from 5.2 s to 63 ms. The batched scan returned the same order as the old query for all 31,968 cards. GitHub never started the PR's `pull_request` run (also not after a push), so the full Launch checks job was run locally on the merged branch with freshly built packages: every step passed (1,080 web, 86 local-db, 141 launch, desktop and extraction-worker tests; all typechecks; lint without errors).

**Staging:** `dpl_GEM2arP2BDS8xjriPMSXzELBKKp9`, release ID `ff64ac3`.
- `/api/health` returns 503 only for the missing staging Anki worker, as before.
- Signed in with a bearer token as the staging test account: `select_all=1` returns 57 of 57 ids for its deck (297 ms) and 31,968 of 31,968 across every deck.
- Signed-in `/dashboard`, `/cards` and `/decks` (session cookie) load the batched scan (`CROSS JOIN generation_jobs g CROSS JOIN sources s`, `+cr.user_id`); the old single query is in none of their chunks.

**Web/API:** `dpl_DiNs4tJtcwYQedGJYkXjvs4WiZHf`, release ID `ff64ac3`, offline media disabled, promoted to https://www.deephaus.ai on December 2.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200, `/cards` redirects and `/api/study/decks` returns 401. The first runtime log records show no 5xx.

**Not tested:** the desktop app itself on this release (it uses the code measured in the browser); the phone, which needs a TestFlight build; signed in on production.

Rollback reference: web `dpl_Gi66YDjnjNbTxzA1GwKSR3Zv1wmZ` (source `030b36f`, the #142 release). No database change to undo.

## Web, worker and database release — December 2, 2026: reuse a finished PDF extraction within an account

Release source: `460a0a5` on `main` (#144, merged on top of #143's release `ff64ac3`). Migration first, then the Render extraction worker, then web. No PowerSync or environment change. The phone shares nothing new beyond the server side: it still uploads the whole file and gets the worker-side reuse.

- **What changes:** adding a PDF the same person already added (any deck) no longer uploads it again or runs OCR again. The worker records each downloaded file's SHA-256 (`source_extraction_jobs.file_sha256`); a finished job of the same owner with the same hash, `EXTRACTION_VERSION` and `extract_images` is copied instead of extracted — page rows, images (server-side copies into the new source's own `source-media/<sourceId>/`), and `source_figures` rows — with no OCR credits reserved and `reused_from_job_id` set. The browser hashes the PDF and calls `POST /api/sources/file/enqueue` with `copy_from_sha256`; the route copies the person's stored file with their own client or answers 409 `PDF_NOT_STORED`, and the browser then uploads as before. Matches never cross accounts. Any failure falls back to a normal extraction.
- **Also fixed:** deleting a deck removed only the first 1,000 files of each storage folder, so textbook sources with more pictures left the rest behind; the listing now pages (cap 20,000).

**Migration:** `20261218120000_source_extraction_reuse` (two nullable columns, one partial index) — staging `20261202175421`, production `20261202182909`, verified columns and index on production.

**Validation:** the Launch checks job (GitHub started no `pull_request` run) was run locally on the merged branch: all 13 steps passed. Before release, on staging with the dev server and the staging worker: the 1,713-page Tintinalli book was reused in 54 s (vs ~25 min first time) with 0 OCR credits, 1,329 images and 684 figure rows copied; deleting its deck removed every copied file and left the original book's files; the real Create page (Playwright, Chrome) added a PDF once with upload (409, then upload) and a second time in another deck with no upload, reusing the first job.

**Render extraction worker:** `380e7ab` → `460a0a5` (`dep-dc867tfb9u1s73folvk0`, 1m 34s), deployed from the owner's Chrome after checking no extraction job was pending or processing.

**Staging:** `dpl_4JxrjCn887G8Mdfod1W5yMLVjuMH`, release ID `460a0a5`. Bearer-token check against the hosted site as the staging test account: an unknown hash answers 409 `PDF_NOT_STORED`; first add uploads and uses OCR (4 credits); second add in another deck is copied by hash and reuses the first job (same pages and text, images in its own folder, 0 credits); its images still load after the first source is deleted; a third add finds the copy. Test decks removed.

**Web/API:** `dpl_6VaxXJUC7HbaiehZKY4Xa5GY9TSi`, release ID `460a0a5`, offline media disabled, promoted to https://www.deephaus.ai on December 2 after checking that the live release (`ff64ac3`) is an ancestor.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/api/sources/file/enqueue` returns 401. Production database and API logs since the release show no errors or 5xx.

**Not tested:** reuse signed in on production (no production test account was used); the phone path, which needs no new build. Only books extracted after this worker deploy carry a hash; older extractions are not backfilled.

Rollback reference: web `dpl_DiNs4tJtcwYQedGJYkXjvs4WiZHf` (source `ff64ac3`, the #143 release); Render extraction worker `380e7ab`. The migration can stay: old code ignores the new columns.

## Web release — December 2, 2026: game controller support in study sessions

Release source: `c4e4eff` on `main` (#146, merged on top of #144's release `460a0a5`). No migration, no PowerSync, environment or worker change. Web and the desktop app (which loads the hosted site) get it with this deploy; the phone part is a new native module and reaches testers only with a new TestFlight build.

- **What changes:** a game controller can drive study sessions, as in Anki. Buttons are named by position (`south` = A / Cross) so one map fits Xbox, PlayStation and Switch pads; it is kept per device. Defaults: A shows the answer then grades Good, X/Y/B grade Again/Hard/Easy, bumpers and D-pad left/right undo/redo, D-pad up opens Hint/Explain, triggers change text size, View closes the panel. The web polls the Gamepad API while a study session is open and turns each new press into the session's own keyboard shortcut, so the deck, combined and exam reviewers, the finish page and Look over all respond. New Settings › Controller tab to turn it off and reassign buttons.
- **Phone:** local Expo module `apps/mobile/modules/dekki-game-controller` (Apple GameController framework) and a Game controller section in iOS Settings. Older native builds load without it.

**Validation:** GitHub started no `pull_request` Launch checks run, so the job was run locally on the branch rebased onto `b8b8d2d`: all 13 steps passed (1,096 web tests including 9 new controller tests, local-db, desktop, extraction-worker and launch suites; all typechecks; lint). The desktop shell's Electron (Chrome 156) exposes `navigator.getGamepads` on the app page. A local Release Staging phone build with the module was installed on the owner's iPhone; not yet tried with a physical controller.

**Staging:** `dpl_8Qc6iCNK8raEYdVhnmDpMvVQ7zNz`, release ID `c4e4eff` (found in the served chunks). Signed in in the built-in browser with a simulated gamepad: the Controller tab renders; in a real study session South showed the answer, West graded Again and LB undid it (the review was restored). No console errors.

**Web/API:** `dpl_4cEJpby9AmKm1fFuuZUtMJEhMEet`, release ID `c4e4eff`, offline media disabled, promoted to https://www.deephaus.ai on December 2 from the same snapshot after checking the live release (`460a0a5`) is an ancestor.
- `/api/health` is ok, with the database and both workers ok. Release ID and controller code are in the served chunks. The first 82 requests on the new deployment were all 200.

**Not tested:** a physical controller on any platform; signed in on production; the phone app beyond the local build.

Rollback reference: web `dpl_6VaxXJUC7HbaiehZKY4Xa5GY9TSi` (source `460a0a5`, the #144 release). No database change to undo.

## Web, worker and database release — December 2, 2026: AI usage limits replace credits

Release source: `0fed5ed` on `main` (#145, merged on top of #146's release `c4e4eff`). Migration first, then web, then the Render extraction worker. No PowerSync or environment change. The phone part needs a TestFlight build.

- **What changes:** no screen shows credit amounts or what an AI action costs. Settings (web and phone) shows "N% used" of the usage limit and when it resets; a reached limit says "You've reached your usage limit", when it resets, and offers an upgrade below Pro. Plans are described as 20× (Plus) and 50× (Pro) Basic's usage. `/api/billing/status` gains `usage { percentUsed, resetsAt, limitReached }`; its old `credits` field is percent-scaled (allowance 100) for older phone builds. 402 bodies carry the message and `resetsAt`, no amounts. The window stays the UTC calendar month.
- **Limits:** monthly allowances 250 / 3,000 / 8,000 → **150 / 3,000 / 7,500** (Basic / Plus / Pro).

**Migration:** `20261219120000_usage_limit_plan_sizes` (replaces `private.plan_credit_allowance`) — staging `20261202190841`, production `20261202193252`. Verified on production: no account defaults to 150, Pro returns 7,500; no Basic period this month was above 150, so nobody is newly blocked.

**Validation:** web typecheck and 1,105 web tests, phone typecheck and 231 phone tests, extraction worker 23 tests, launch suite (node 141); Launch checks on `0fed5ed` passed. Local dev against staging: Settings meter showed "1% used · Resets on Dec 31 at 7:00 PM".

**Staging:** `dpl_H3Nb9R3UerWfqbXLjNUjZtZpgsMT`, release ID `0fed5ed`. Bearer-token check as the staging test account: billing status returns `usage {percentUsed: 1, resetsAt: 2027-01-01T00:00:00Z}` and percent-only `credits`; `/pricing` and `/` show 20×/50× and no credit amounts. `/api/health` 503 only for the missing staging Anki worker, as before.

**Web/API:** `dpl_GgMTPQRUTDRoBnXt9GfoBooAPyVq`, release ID `0fed5ed`, offline media disabled, promoted to https://www.deephaus.ai on December 2 after checking that the live release (`c4e4eff`) is an ancestor.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/api/billing/status` returns 401. `/pricing` shows 20×/50× and no credit amounts.

**Render extraction worker:** `460a0a5` → `dd3cd64` (same worker code as `0fed5ed`; `dep-dc87846q1p3s73cs0sfg`), deployed from the owner's Chrome after checking no extraction job was pending or processing. Only its limit-reached wording changed.

**Not tested:** signed in on production; a reached limit end to end on hosted staging (covered by unit tests); the phone, which needs a TestFlight build (older builds show the percent under their old "Monthly AI credits" label).

Rollback reference: web `dpl_4cEJpby9AmKm1fFuuZUtMJEhMEet` (source `c4e4eff`, the #146 release); Render extraction worker `460a0a5`. To restore the old limits, re-run `private.plan_credit_allowance` from `20260721215335_billing_and_ai_credits.sql` (8000 / 3000 / 250).

## Web release — December 2, 2026: no focus ring around the Create page card list

Release source: `2215d99` on `main` (#148, merged on top of #145's release `0fed5ed`). Web only: no migration, worker, PowerSync or environment change, and nothing for the phone.

- **What changes:** the Create page card list no longer draws a 2px light-green inset ring when it has keyboard focus (it looked like a stray highlight along the top and left of the cards). The `.dh-create-cards-list:focus-visible` rule is removed from `apps/web/src/app/globals.css`; the cursor row (`.dhc-row.is-cursor`) still shows where keyboard focus is.

**Validation:** CSS-only change (4 lines removed). The repository's stylesheets were rendered in Chrome with the list focused by Tab (no box-shadow, no outline), and the change was looked at on the local dev site. GitHub ran no PR Launch checks (one skipped check), as with recent PRs.

**Staging:** `dpl_7qv6LvV542DPJ2JtTvv6wuGP1Myu`, release ID `2215d99` (found in the served chunks); the served CSS has the card list styles and no `dh-create-cards-list:focus-visible` rule. `/api/health` 503 only for the missing staging Anki worker, as before.

**Web/API:** `dpl_GMacsrpce5FhUSsLkR7ApXva7RZ3`, release ID `2215d99`, offline media disabled, promoted to https://www.deephaus.ai on December 2 from the same snapshot after checking that the live release (`0fed5ed`) is an ancestor.
- `/api/health` is 200. Release ID in the served chunks, focus-ring rule absent from the served CSS. The first 55 requests on the new deployment were all 200.

**Not tested:** signed in on hosted staging or production.

Rollback reference: web `dpl_GgMTPQRUTDRoBnXt9GfoBooAPyVq` (source `0fed5ed`, the #145 release). No database change to undo.

## Web and database release — December 2, 2026: subtags as a hierarchy in the Cards filter and Exams

Release source: `81d5273` on `main` (#149, merged on top of #148's release `2215d99`). Migration first, then web. No worker, PowerSync or environment change. The phone part needs a TestFlight build.

- **What changes:** Anki-style subtags (`Cardiology::Arrhythmia`) work as a hierarchy wherever cards are chosen by tag. Choosing a tag also takes its subtags (`Cardiology` matches `Cardiology::Arrhythmia::AF`, not `Cardiology II`); a tag without subtags matches exactly as before, and stored tags are unchanged. The web Cards Tag filter opens as a tree loaded one level at a time (search as before); the web exam picker's Tags tab is a checkbox tree whose counts include subtags; the phone Cards Tag filter uses native submenus. Same matching in the local replica (phone, web offline). `GET /api/browse/tags?tree=1&parent=…` is new, with an offline local route.

**Migration:** `20261220120000_tag_hierarchy` (`browse_cards`, `browse_card_scope`, `exam_units` with only the tag condition changed; new `browse_tag_children`) — staging `20261202194308` + `20261202194426` (`tag_hierarchy_tree_speed`, the faster tree query now in the file), production `20261202201442`. On both, md5 of all four function bodies matches the file. Production database logs after it: only 200/204 and LOG lines.

**Validation:** on the branch merged with main: web typecheck and 1,110 web tests, phone typecheck and 436 phone tests, local-db 90 tests (new real-SQLite subtag tests). GitHub ran no PR Launch checks (one skipped check), as with recent PRs. Local dev against staging as the test account (AnKing tags): Cards tree, `#Costanzo` filter "50 of 2,209", exam on `#AK_Step3_v12` previews 4,092 units (it said "No cards match" before the migration). On staging's 32k-card account the tree takes 0.6 s (top) / 1.1 s (child), parent-tag filter 0.35 s, `exam_units` for a parent tag 0.85 s.

**Staging:** `dpl_DdafwAkgVABJLAGPDLVRDQxSQnyq`, release ID `81d5273` (found in the served chunks). Bearer-token check as the staging test account: tree top level 200 (1,192 tags, `#AK_Step1_v12` 25,748 cards), child level 200 (29 tags, `#Costanzo` 2,209), Cards filter on `#AK_Step1_v12::#Costanzo` 2,209, tag search 200, exam preview on `#AK_Step3_v12` 200 covering 4,092 units (21.7 s, almost all in the exam planner; the database part is 0.85 s). `/api/health` 503 only for the missing staging Anki worker, as before.

**Web/API:** `dpl_FmCnLmM9ZM2nfjZQixEbN5nJmanj`, release ID `81d5273`, offline media disabled, promoted to https://www.deephaus.ai on December 2 from a fresh snapshot after checking that the live release (`2215d99`) is an ancestor.
- `/api/health` is ok, with the database and both workers ok. Signed out, `/`, `/login`, `/pricing` and `/download` return 200; `/api/browse/tags?tree=1` returns 401. Release ID in the served chunks.

**Not tested:** signed in on production; the phone, which needs a TestFlight build (older builds keep exact tag matching locally, while server results include subtags). Tags differing only in case (`#AK_Step1_v12` / `_V12`) show as separate entries.

Rollback reference: web `dpl_GMacsrpce5FhUSsLkR7ApXva7RZ3` (source `2215d99`, the #148 release). The migration is additive in effect (a tag without subtags matches as before) and can stay with the old web; to undo it, re-run the three functions from `20261217120000_deck_counts_in_one_pass.sql` (`browse_cards`), `20261212120000_browse_cards_large_collections.sql` (`browse_card_scope`) and `20261109130000_exams.sql` (`exam_units`), and drop `browse_tag_children`.

## Web release — December 2, 2026: long subtag paths in exams (+ phone exam tag picker)

Release source: `d381d91` on `main` (#151, on top of #149's release `81d5273`; #150 in between is phone-only). Web only on the server side: no migration, worker, PowerSync or environment change. The phone tag picker needs a TestFlight build.

- **What changes:** exam requests take tag paths up to 500 characters (was 100; still at most 100 tags). On staging's AnKing test account 6,177 of 48,844 offered tags were over 100 characters (longest 211), so an exam on any of them was refused, on web and phone. The phone's New exam screen gets a Tags picker (tree with subtags, search); decks and tags narrow each other as on the web.

**Validation:** web typecheck and exam schema tests (a 200+ character path accepted, 501 refused); phone typecheck and 245 phone tests, including new picker logic tests. GitHub ran no PR checks (one skipped).

**Staging:** `dpl_HbYaSWAXJtf6axGtBW3UXLFpqUdU`, release ID `d381d91`. Bearer-token check as the staging test account: exam preview on 202–211 character subtags returns 200 (10 and 7 cards for two of them), a 501-character tag returns 400.

**Production:** `dpl_EJgKN3DaM35SsNk8dyq9MPxCJxFJ`, release ID `d381d91` found in `main-app-*.js`. `/api/health` ok, database and both workers ok; `/`, `/login`, `/pricing`, `/download` return 200; `/api/exams/preview` signed out returns 401. The live release `81d5273` was an ancestor of `d381d91` before deploying.

**Found, not fixed:** exam options' tag and deck counts include suspended cards when an account has more than 1,000 suspended review rows (`loadExamSelectorOptions` reads the suspended list without paging; the AnKing test account has 30,307). The exam itself leaves suspended cards out, so the preview can show fewer cards, or none, where a tag's count says some. Pre-existing.

**Not tested:** signed in on production; the phone picker on a device beyond install and launch.

Rollback reference: web `dpl_FmCnLmM9ZM2nfjZQixEbN5nJmanj` (source `81d5273`, the #149 release).

## Web release — December 2, 2026: exam picker counts leave out every suspended card

Release source: `3844ed9` on `main` (#153, on top of #151's release `d381d91`). Server only: no migration, worker, PowerSync or environment change; no phone build needed (the phone reads the same counts). #152, merged after, is phone-only and not part of this deploy.

- **What changes:** `/api/exams/options` reads the suspended list page by page. One request stopped at the API's 1,000-row cap, so in accounts with more suspended review rows (the AnKing test account has 30,307) most suspended cards were still in the deck, source and tag counts, and a tag could show "7 cards" while the exam found none.

**Validation:** web typecheck; exam tests including new `options.test.ts` (reads 2,500 rows over three requests; one request when there are few).

**Staging:** `dpl_PfTwDEomnwDhaD4VYr2br4xD2o4i`, release ID `3844ed9`. As the staging test account: offered tags went from 48,844 to 28,318 (tags whose cards are all suspended are gone, e.g. the `*Metachromatic_Leukodystrophy` subtags); `#AK_Step1_v12` shows 3,325 cards, and `exam_units` for it has exactly 3,325 distinct cards (4,122 units: the preview's "Cards" counts cloze blanks one by one, so it reads higher than the picker).

**Production:** `dpl_AS6v5NhbpcpJkzTTyoFzH3KHwfoB`, release ID `3844ed9` found in `main-app-*.js`. `/api/health` ok, database and both workers ok; `/`, `/login`, `/pricing`, `/download` return 200; `/api/exams/options` signed out returns 401. The live release `d381d91` was an ancestor of `3844ed9` before deploying.

**Not tested:** signed in on production.

Rollback reference: web `dpl_EJgKN3DaM35SsNk8dyq9MPxCJxFJ` (source `d381d91`, the #151 release).

## Web release — December 2, 2026: study and card polish

Release source: `21d5207` on `main` (#155, on top of #153's release `3844ed9`; #152 phone-only came with it). No migration, worker, PowerSync or environment change. The phone side of #155 (inline cloze blanks, upright hints, new cards after reviews) needs a TestFlight or local build.

- **What changes:** reviews come before new cards in combined and exam sessions; undo returns to the question without a stutter; study view centred with edge blur on the bars; the Edit/Explain/Hint panel can be resized (width kept per browser) and stays open across a batch refill; "Study both" on the finish page studies exactly those decks (`/review?decks=a,b`); revealed cloze answers bold and underlined like the phone, hints on blanks upright; card menu changes; the top Select all buttons removed; the sidebar opens in the study view; a 401 with an ended session sends the person to `/login?next=…` instead of "couldn't load".

**Validation:** at the merge commit in a clean worktree: web typecheck, 1,123 web tests (179 files). Earlier on the branch: 245 phone tests, 90 local-db tests, phone typecheck. GitHub Launch checks passed on the PR head.

**Staging:** `dpl_9xkzs3jFSfAw5UTtRyTh7WcXPoxL`, release ID `21d5207` found in `app/error-*.js`. Signed in (built-in browser): `/review` loads a card, the new cloze and resizer CSS is served, opening Edit shows the panel (408 px) with the "Resize panel" handle at 1440 px.

**Production:** `dpl_jmLe7vN3RxcHu8ic5ddaNdbkhZLs`, release ID `21d5207` found in `app/error-*.js`, alias `www.deephaus.ai`. `/api/health` and `/login` 200; 76 requests on the new deployment in the first minutes, all 200. The live release `3844ed9` was an ancestor of `21d5207` before deploying.

**Not tested:** signed in on production; the panel surviving a real batch boundary and "Study both" on a real finish page (both need grading).

Rollback reference: web `dpl_AS6v5NhbpcpJkzTTyoFzH3KHwfoB` (source `3844ed9`, the #153 release).

## Web release — December 2, 2026: web mic voice prompts

Release source: `7ae09ed` on `main` (#157, on top of #155's release `21d5207`). No migration, worker, PowerSync or environment change; web only (the phone records through its own path). #154, merged after as `274e509`, is not part of this deploy.

- **What changes:** voice prompts on Home and Create kept failing with "We couldn't hear anything". The mic dot now scales with the live input level (Web Audio meter, `lib/voice/level-meter.ts`); a recording whose loudest moment stays below about -66 dBFS is not uploaded, and the message names the input device; `transcribeDictation` retries once without the spelling prompt when the first pass is empty; the transcribe route logs `[voice transcribe] empty transcript` (type, bytes, extension) before its 422.

**Validation:** at the PR head, the Launch checks steps run locally (GitHub skipped the PR run): package build, web/mobile/desktop/extraction-worker typecheck, web lint, 1,128 web tests (180 files, including 5 new level-meter tests; the motion-token test caught a hardcoded transition duration, fixed in `eebe605`), extraction-worker and local-db tests, `test:launch`, `typecheck:e2e`. Desktop tests skipped (no desktop change). Local dev against staging: Playwright with fake-audio speech clips transcribed on Home and Create; Luke's real mic in Chrome transcribed on the first try.

**Staging:** `dpl_2haBB627ymKKPUiEszmFQGXNVMew`, release ID `7ae09ed` found in `main-app-*.js`; the `--dh-voice-level` CSS is served. Signed in (built-in browser), a spoken m4a clip sent to `/api/voice/transcribe` returned 200 `"Krebs cycle cards."` in 1.5 s.

**Production:** `dpl_9L9RfPWZkfByfLpdos3KbZDcECoz`, release ID `7ae09ed` found in the served chunks, alias `www.deephaus.ai`; the mic CSS is served. `/api/health` 200; `/api/voice/transcribe` signed out returns 401. The live release `21d5207` was an ancestor of `7ae09ed` before deploying.

**Not tested:** a signed-in voice prompt on production. If one still comes back empty, the new log line shows what the server received.

Rollback reference: web `dpl_jmLe7vN3RxcHu8ic5ddaNdbkhZLs` (source `21d5207`, the #155 release).

## Web release — December 2, 2026: offline Cards tag cap

Release source: `274e509` on `main` (#154, on top of #157's release `7ae09ed`). No migration, worker, PowerSync or environment change. The phone side (the fix for the Cards screen wedging and crashing offline) needs a TestFlight or local build.

- **What changes:** the on-device filter list (`getLocalBrowseFilters` in `packages/local-db`) returns at most 1,000 tags, the same as the server's `browse_card_tags`. Before, it returned all of them (45,478 in the AnKing test account), and the phone Tag menu built about 60,000 native views, then hung and crashed. On web this only affects the offline `/api/browse/filters` (desktop app and offline browsers). The phone filter pill and native menu are also memoized.

**Validation:** at the merge commit in a clean worktree: web typecheck, 1,128 web tests (180 files), 92 local-db tests. On the branch: mobile typecheck, plus an offline simulator run on the staging test account (Cards loads in about 1 s, 1,000 tags in the menu, "Purkinje" search returns 41 cards, no crash reports in a 7-minute watch). GitHub `checks` passed on the PR.

**Staging:** `dpl_Dxyn2kz6hgKxyyhkoEid2Y9NxNev`, release ID `274e509` found in `main-app-*.js` and `app/error-*.js`. Signed in (built-in browser): `/cards` loads on the new deployment with its deck, tag and state filters. `/api/health` 503 as usual on staging (no Anki worker).

**Production:** `dpl_8damtUA5TDq1G8iMNEnv55msaCwo`, release ID `274e509` found in `main-app-*.js` and `app/error-*.js`, alias `www.deephaus.ai`. `/api/health` 200 (database and both workers ok); `/`, `/login`, `/pricing` 200; `/api/browse/filters` signed out returns 401. The live release `7ae09ed` was an ancestor of `274e509` before deploying.

**Not tested:** signed in on production; the web offline Tag filter with more than 1,000 tags.

Rollback reference: web `dpl_9L9RfPWZkfByfLpdos3KbZDcECoz` (source `7ae09ed`, the #157 release).

## Web + Anki worker release — December 2, 2026: large Anki export and Quizlet import fixes

Release source: `0b08346` on `main` (#156, on top of #154's release `274e509`). No migration, PowerSync or environment change. Web and the Render Anki worker (export). The phone's Quizlet size check needs a TestFlight or local build.

- **What changes:** the web Quizlet import gzips its request body (`application/gzip`), so 4.5–5 MB exports fit under Vercel's 4.5 MB request limit (they got `413 FUNCTION_PAYLOAD_TOO_LARGE`); the route gunzips with an output cap (413 for oversize, 400 for bad gzip). The phone checks the body size first. Anki export downloads images 16 at a time instead of 4 (`ANKI_EXPORT_MEDIA_CONCURRENCY`), loads schedules and logs 4 chunks at a time, writes progress only when the percent or phase changes (plus a 30 s keepalive) instead of once per image, finishes upload progress writes before completing the job, and sends a User-Agent on media fetches (Wikimedia answered 403). Test results: `docs/anki-upload-acceptance.md`, "Large exports and Quizlet imports (December 2, 2026)".

**Validation:** GitHub `checks` passed on the PR (4m 21s). On the branch: web tests (43 files, 306 tests), export stream/audio/IO launch tests, typechecks for anki-export, worker, web and mobile; AnKing export (28,653 cards, 40,828 images, 5.62 GB) with the worker code on a Mac against staging, counts re-read identical.

**Staging:** `dpl_G6NaQeMCL4cq1cKpQC35zYbDC2nD`, release ID `0b08346` found in `main-app-*.js`. As the staging test account: a 4.87 MB Quizlet export sent gzipped returned 201 with 20,000 cards in 9.9 s (the same file got 413 before); a plain-JSON 2 MB export returned 201 with 10,000 cards in 4.5 s. Both test decks deleted.

**Production:** `dpl_AHkKN1MxGjvWzkJY2AfBzGoKS85v`, release ID `0b08346` found in `main-app-*.js`, alias `www.deephaus.ai`. `/` and `/login` 200; 99 of 101 requests on the new deployment in the first minutes were 200 (one 401). The live release `274e509` was an ancestor of `0b08346` before deploying. Render Anki worker `2fae4c3` → `0b08346` (`dep-dc8ci38m7kps73dq2uug`, 58.5 s; no import or export job was pending or processing). `/api/health` 200 with both workers ok.

**Not tested:** an export on production or on the Render worker (the 16-at-a-time speed was measured on a Mac); a Quizlet import signed in on production.

Rollback reference: web `dpl_8damtUA5TDq1G8iMNEnv55msaCwo` (source `274e509`, the #154 release); Anki worker `2fae4c3`.

## Web release — December 2, 2026: leaderboard categories and Insights deck menu

Release source: `0adc7ee` on `main` (#158, on top of #156's release `0b08346`). Migration `20261221120000_leaderboard_categories.sql` applied to staging (`20261203014048`) and production (`20261203014821`) before the web deploys. No worker, PowerSync or environment change; the phone leaderboard is unchanged.

- **What changes:** the Insights leaderboard gets four categories (Reviews, Streak, Retention, Cards learned), a "Your standing" panel (rank of total, top-half percentile, who to pass next, who is closing in, bar against first place), a top-three podium and the rows around you. New `get_leaderboard` RPC (security definer, service role only); `get_review_leaderboard` stays for phone builds, and requests without `category` still get 25 reviews rows. The Insights deck dropdown now uses the app's own menu instead of the browser's select.

**Validation:** at the PR head after merging main: web typecheck, lint, 1,138 web tests (181 files), `test:launch` (450), `typecheck:e2e`, package build (GitHub skipped the PR Launch checks run). SQL tested in PGlite with sample data, then on each database: `md5(prosrc)` = `e784a170…` matches the file, anon/authenticated cannot execute, each category under 75 ms on staging's 43k review rows (production has 21k).

**Staging:** `dpl_12DnBFkFjEjhQPvG2zUNQ7aHwwxr`, release ID `0adc7ee` found in the served chunks. Signed in (built-in browser): all four categories return 200 with totals and neighbours, Streak tab renders, no console errors.

**Production:** `dpl_xxfYhGiTUHDsie5MYuFAtWRiiUMf`, release ID `0adc7ee` found in the served chunks, alias `www.deephaus.ai`. `/api/health` 200; `/api/stats/leaderboard` signed out returns 401; 98 requests in the first 15 minutes, no 5xx. The live release `0b08346` was an ancestor of `0adc7ee` before deploying.

**Not tested:** signed in on production.

Rollback reference: web `dpl_AHkKN1MxGjvWzkJY2AfBzGoKS85v` (source `0b08346`, the #156 release). The migration is additive and can stay on a rollback.

## Web release — December 2, 2026: phone deck page parity

Release source: `76628f8` on `main` (#160, on top of #158's release `0adc7ee`). No migration, worker, PowerSync or environment change. The change is in `apps/mobile` plus new `packages/api-client` methods. The web snapshot carries that package code but serves the same pages. The phone side needs a TestFlight or local build.

- **What changes:**
  - The phone deck page matches the web Decks panel: progress, next 30 days, three sample cards with See all → Cards, sources, Community rating and settings. Study and Add cards sit in a smaller pinned bottom bar.
  - Sources open in a new screen. PDF, Word, PowerPoint and video files load in a web view from the signed `/api/sources/:id/file` link. Text sources load from `/api/sources/:id/document` and render with the shared `sourceDocToHtml` in an Expo DOM view.
  - The study settings sheet adds the FSRS parameters row, Clear deck preset and a link to the global study settings.
  - api-client adds `getDeckSummary`, `getDeckForecast`, `getSourceFile` and `getSourceDocument`.

**Validation:** at the PR head after merging main, all ran locally because GitHub skipped the PR Launch checks run:
- package build;
- typechecks for web, mobile, desktop and extraction worker;
- web lint and web tests;
- extraction-worker and local-db tests;
- `test:launch` and `typecheck:e2e`.

Before the PR, checked in the iOS simulator against staging:
- three sample cards, aligned with the Cards title;
- two PDFs, a .docx and a text source opened;
- all study settings fields shown.

**Staging:** `dpl_GUDP112i6xyRwyp6bBXLiktgygpg`, release ID `76628f8` found in the served chunks. As the staging test account (bearer token):
- `/api/decks/:id/summary`, `/api/decks/:id/simulate?days=30` and `/api/projects/:id` returned 200;
- `/api/sources/:id/file` returned 200 with a URL for a PDF and a .docx;
- `/api/sources/:id/document` returned 200 for the PDF (744 blocks), the .docx and a text source.

**Production:** `dpl_8gdWWdWP1gnE66i3AWgP9MKuWorU`, release ID `76628f8` found in the served chunks, alias `www.deephaus.ai`. `/api/health` returned 200, and `/api/sources/:id/document` signed out returned 401. Before deploying, the live release `0adc7ee` was confirmed to be an ancestor of `76628f8`.

**Not tested:** signed in on production; the phone screens on a TestFlight build.

Rollback reference: web `dpl_xxfYhGiTUHDsie5MYuFAtWRiiUMf` (source `0adc7ee`, the #158 release).

## Web release — December 2, 2026: phone leaderboard

Release source: `db14f73` on `main` (#159, on top of #160's release `76628f8`). No migration, worker, PowerSync or environment change. The change is in `apps/mobile`, plus optional leaderboard fields and a `category` argument in `packages/api-client`. The web snapshot carries that package code but serves the same pages. The phone side needs a TestFlight or local build.

- **What changes:**
  - The phone Insights leaderboard gets the web board's categories: Reviews, Streak, Retention and Learned. Streak hides the period control.
  - It adds the "your standing" card, a top-three podium and the next rows.
  - A late response for an earlier category is ignored, and the old board dims while the new one loads.
  - `getLeaderboard(period, category?)` sends `category` only when given. Older phone builds keep calling without it and still get 25 review rows.

**Validation:** with #159 merged into main locally, the package build and the mobile and web typechecks passed. GitHub skipped the PR Launch checks run. Before the PR, checked in the iOS simulator against a local API:
- all four categories;
- the period switch;
- dark mode;
- podiums with two and three people.

**Staging:** `dpl_6oe1Xaeme7metN91M4xZVhxh4ddN`, release ID `db14f73` found in the served chunks. As the staging test account (bearer token), `/api/stats/leaderboard` returned 200 with the caller's standing for each of these:
- no category, answered as reviews;
- reviews;
- retention;
- streak;
- learned.

**Production:** `dpl_Bbj1zC74PpY2WapsPQuUTcvdfiCr`, release ID `db14f73` found in the served chunks, alias `www.deephaus.ai`. `/api/health` returned 200, and `/api/stats/leaderboard` signed out returned 401. Before deploying, the live release `76628f8` was confirmed to be an ancestor of `db14f73`.

**Not tested:** signed in on production; the phone screen on a TestFlight build; the "around you" gap with a board larger than six people.

Rollback reference: web `dpl_8gdWWdWP1gnE66i3AWgP9MKuWorU` (source `76628f8`, the #160 release).

## Web release — December 3, 2026: one-by-one clozes, Anki export history, Quizlet export

Release source: `29227ed` on `main` (#162, on top of #159's release `db14f73`). Migration `20261222120000_card_one_by_one.sql` (additive `cards.one_by_one boolean not null default false`) was applied to staging and production on 2026-12-02, before this release; the column was confirmed in production before deploying. PowerSync already syncs `cards.*`, so no sync change. The Render Anki worker was redeployed (import reads AnKing's "One by one" field; export writes it and the history fixes). No environment change. The phone side needs a TestFlight or local build.

- **What changes:**
  - c1–c9 clozes, and a per-card "Reveal one by one" switch for clozes: study reveals the asked blanks one at a time (Space, click or Reveal next; "," shows all) on web and phone. Generation has a "One-by-one lists" setting (off by default); Anki import reads AnKing's "One by one" field.
  - Anki export: one-by-one cards go to a "Cloze (one by one)" note type (fixed id 1732000000007) whose front reveals Anki's blanks one at a time. Note GUIDs are `dekki:<card id>` and Basic/Cloze note types have fixed ids, so a re-export updates notes instead of duplicating them. Review log answer times come from `review_logs.response_ms`. Empty-front basic cards export with "(No front)" instead of being dropped with their history. Suspended learning cards get an exact (epoch) due, which Anki's import leaves alone. The finished export says to tick "Import any learning progress" (off by default in Anki) and stays on screen.
  - Export for Quizlet, words only: `GET /api/export/quizlet` (gzipped JSON), a web deck-menu dialog (Copy cards / Download .txt) and a phone deck-menu item that shares a .txt. One row per cloze number; image occlusion and picture-only cards are left out.

**Validation:** with main merged into the branch, every Launch checks step ran locally (desktop Electron test skipped, no desktop change): web 1143 tests, launch 472, phone 246, all typechecks and lint. GitHub started no PR Launch checks run. The staging AnKing deck (28,653 cards) was exported and imported with Anki 25.09's own library; card by card, all dues, intervals, reps, lapses, suspensions and 20,620 review logs matched (3 suspended-new schedules for cloze numbers missing from the text have no card).

**Staging:** `dpl_Fs7jCPeg3bPoFFXVHtMeSy1ugXom`, release ID `29227ed` found in the served chunks. Signed in (built-in browser, Luke's staging account): `/api/export/quizlet` returned 19 rows for the 8-card one-by-one test deck; an Anki export job ran inline to ready (8 cards, 1 schedule, 1 review log); the study page showed "Reveal next 1 of 3" with no new console errors. As the staging test account (bearer token), `/api/export/quizlet` on the AnKing deck returned 200 gzipped in 25 s: 35,065 rows, 14.65 MB of text, under Vercel's response limit only because of the gzip.

**Production:** `dpl_BfSMVHtizAaLefzVy6UAFGvFWq4N`, release ID `29227ed` found in the served chunks, alias `www.deephaus.ai`. `/api/health` returned 200 and `/api/export/quizlet` signed out returned 401. Request logs for the new deployment over its first minutes: 83 × 200 and the one 401, no 5xx. Before deploying, the live release `db14f73` was confirmed to be an ancestor of `29227ed`.

**Render Anki worker:** `0b08346` → `29227ed` (`dep-dc8gb03rjlhs73f905m0`, 2m 20s) from the built-in browser, after confirming no import or export job was pending or processing. Production `/api/health` afterwards: database, extraction worker and Anki worker all ok.

**Not tested:** signed in on production; pasting into Quizlet itself (needs a Quizlet login); the phone screens on a TestFlight build. Production's "AnKing 2" deck predates the One by one import and needs a re-import to pick up the flag.

Rollback reference: web `dpl_Bbj1zC74PpY2WapsPQuUTcvdfiCr` (source `db14f73`, the #159 release).

## Web release — December 3, 2026: cross-device sync and offline fixes

Release source: `48d1a74` on `main` (#163, on top of #162's release `29227ed`). Migration `20261224120000_review_suspend_and_clock_fixes.sql` (create or replace of `apply_card_review`, `apply_card_review_legacy` and `restore_card_review`, same signatures, grants unchanged) was applied to staging (`20261203060737`) and production (`20261203061332`) before this release. Before each apply, the three functions' `md5(prosrc)` on that database was checked against the repo migrations replayed in PGlite without this file: both databases matched, so the migration changes only what was tested. Afterwards both matched the replay with it. No PowerSync change, no worker change, no environment change. The phone side needs a TestFlight or local build.

- **What changes:**
  - **Syncing:** writes the server will never accept no longer freeze the upload queue. An undone answer no longer makes the open session skip the card. Server deck stats and study decks are recomputed once older than their TTL instead of being served stale. Raw `fetch` writes mark a server write.
  - **Review functions:** undoing a first review keeps a suspended card suspended; new cloze rows inherit an all-suspended card; a first review dated in the future is clamped to server time, with its due moved back by the same amount.
  - **Offline (web and desktop):** `/review?decks=`, study ahead and learning-only links start the right session from cached HTML. The service worker keeps one copy per page and refreshes saved pages after an update. The deck pane works offline. "Sync failed" no longer shows just for being offline. Sign-out clears saved pages and the media manifest. The desktop warm-up retries when the connection returns.
  - **Phone:** an open study session follows other devices (answered, deleted, suspended, edited, deck deleted). Deck and exam pages refresh on synced data, on resume and at rollover. Job retries check for a finished job first.

**Validation:** with main merged into the branch, every Launch checks step ran locally: web 1148 tests, launch 582, phone 356, local-db 125, extraction worker, desktop (Electron), all typechecks, lint and e2e types. GitHub skipped the PR Launch checks run. Live suites before the merge, on a production-mode staging build: review sync 67/68 (the open case is a same-field offline edit conflict), study screen 9/9, local versus server routing 25/25, desktop shell 26/26, offline pages 15/15 rendered. Phone simulator checks against a second device also passed. After the staging migration: stuck-queue suite 22/22 (the 3 suspend cases that failed before now pass), and a first review dated tomorrow sent through `apply_card_review` was stored at server time.

**Staging:** `dpl_CEFZ7xNJkWFjdPUYE5XwRNgBoPT9`, release ID `48d1a74` found in the served chunks. As the staging test account, all of these returned 200: tokens, search, browse, study decks, dashboard stats, advanced stats, notifications, FSRS settings, and the heatmap (with `today`). Session cookie in headless Chrome: 13 signed-in pages loaded with no page errors or hydration warnings, including `/review`, `/review?ahead=1` and `/settings/downloads`. The new service worker was registered and in control. With the browser then offline, `/decks`, `/cards`, `/review`, `/review?ahead=1` and `/insights` opened from saved pages. The login redirect guard stayed on the host.

**Production:** `dpl_CfkgCHLkPKg9kytnTqGeFwHN9xAs`, release ID `48d1a74` found in the served chunks, alias `www.deephaus.ai`. `/api/health` returned 200 (database, extraction and Anki workers ok). Request logs for the new deployment over its first minutes: 72 × 200 and one expected 401, no 5xx. No Postgres errors since the migration. Before deploying, the live release `29227ed` was confirmed to be an ancestor of `48d1a74`.

**Not tested:** signed in on production; the new review functions under production traffic (no reviews had happened there yet when this was written); the phone on a TestFlight build; real airplane mode on a device.

Rollback reference: web `dpl_BfSMVHtizAaLefzVy6UAFGvFWq4N` (source `29227ed`, the #162 release). The migration is backward compatible with that build: same signatures, and older clients send the same payloads.

## Web release — December 3, 2026: Insights speed, phone See all deck filter

Release source: `99f81c2` on `main` (#165, on top of #161 `9f8d58e` and #163's release `48d1a74`). #161's migration `20261223120000_advanced_stats_card_summary.sql` (`get_advanced_card_stats`) was applied to staging and production by the #161 session before this release, and the route falls back to the old path if the function is missing. No PowerSync change, no worker change, no environment change. #164 (`1f70d23`, phone only) merged on top afterwards; its session deploys it next.

- **What changes:**
  - **Insights (#161):** `/api/stats/advanced` takes one database call instead of listing every card in pages (17–20 s → about 1–2.5 s on a 32k-card account). The phone draws Insights without waiting for its deck list.
  - **Phone See all (#165):** See all on the deck page and Browse cards in the deck menu open Cards showing only that deck, like `/cards?deck=` on the web. Search, tag, state and selection are cleared, and the iOS search bar closes. Phone only: it needs a TestFlight or local build.

**Validation:** phone typecheck passed with main merged in. On the iPhone 18 Pro simulator against staging, after a search in the psych deck (9 cards), tapping See all brought Cards back with the bar closed, only the deck filter set and all 2,683 cards. GitHub skipped the PR Launch checks run.

**Staging:** `dpl_4gmcVgyGim5CBKakPQcMK9bNBJJP`, release ID `99f81c2` found in the served chunks. As the staging test account, all of these returned 200: deck summary, 30-day forecast, project, PDF and DOCX source file URLs, and the PDF, DOCX and text source documents. The #161 session checked Insights on this build: `/api/stats/advanced` returned 200 in 2.5 s cold and 1.0 s warm, and the leaderboard returned 200 in 125–320 ms for every period and category tried.

**Production:** `dpl_HRaexGee3FxKXrWDmTKW5shwmzyM`, release ID `99f81c2` found in the served chunks, alias `www.deephaus.ai`. `/` and `/login` returned 200, and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `48d1a74` was confirmed to be an ancestor of `99f81c2`.

**Not tested:** signed in on production; the phone on a TestFlight build.

Rollback reference: web `dpl_CfkgCHLkPKg9kytnTqGeFwHN9xAs` (source `48d1a74`, the #163 release).

## Web release — December 3, 2026: phone Create page

Release source: `1f70d23` on `main` (#164, on top of #165's release `99f81c2`). #164 changes only `apps/mobile`, so this web build is the same code as `99f81c2` under a new release ID. It went out so production matches `main`. No migration, no PowerSync change, no worker change, no environment change. The phone side needs a TestFlight or local build.

- **What changes (phone only):**
  - **Create page:** the phone has its own Create section, like `/create` on the web. Sending from Home's composer hands the message to Create, where it shows as a chat-style turn: cards being made, then "Made N cards in Deck" with three sample cards, See all, Study now and Check cards. Failed runs offer Try again and Dismiss.
  - **Links:** the sidebar's New cards button, Add cards on the deck page and in the deck menu, Make cards on Decks, and "Add more cards" after a study session all open Create, aimed at the right deck.
  - **Shared composer:** `useCreateComposer` and the keyboard lift are shared by Home and Create. #163's protections moved into it: a failed run is re-checked with the server before retrying, making a new deck needs a connection, errors use friendly messages, the deck menu refreshes on resume, and a failed load no longer shows the first-run page. The deck menu lists every deck again, recent ones first.

**Validation:** with main (#163) merged in, the phone typecheck passed and 356 phone tests passed. PR checks passed. On the iPhone 17 simulator (signed out): the sidebar entry, Create's empty page, the importer in Create's stack, deck deep links, the keyboard layout, the Home → Create hand-off and the send-error path that restores the text all worked. A local Release Staging build with this code is on Luke's iPhone.

**Staging:** `dpl_FADjdA2Tzu4dpdAjqmmi7dz2haGg`, release ID `1f70d233` found in the served chunks. `/` returned 200, and `/create` and `/decks` redirected to sign-in as expected. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac, not hosted) was down; the database and extraction worker were ok. Signed-in checks were not repeated, because the web code is the same as `99f81c2`, which the #165 session had just checked signed in on staging.

**Production:** `dpl_vjzWcwnyZtTaYkbzEu1x7TgRstit`, release ID `1f70d233` found in the served chunks, alias `www.deephaus.ai`. `/` and `/login` returned 200, and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `99f81c2` was confirmed to be an ancestor of `1f70d23`.

**Not tested:** a real generation run on the phone through to the finished-cards block; dark mode; Android; the phone on a TestFlight build.

Rollback reference: web `dpl_HRaexGee3FxKXrWDmTKW5shwmzyM` (source `99f81c2`, the #165 release).

## Web release — December 3, 2026: phone loading skeletons

Release source: `74c1fca` on `main` (#166, on top of #164's release `1f70d23`). #166 changes only `apps/mobile`, so this web build is the same code as `1f70d23` under a new release ID. It went out so production matches `main`. No migration, no PowerSync change, no worker change, no environment change. The phone side needs a TestFlight or local build.

- **What changes (phone only):**
  - **Skeletons:** first loads on the phone show placeholder bars shaped like the page, with a highlight sweeping across every 1.4 s like the web's `.skeleton-bar`, instead of a spinner. This covers Decks, the deck page and its forecast, sources, Cards, Exams and exam pages, Community and its deck and review pages, the inbox, Home's overview, Insights' advanced stats and leaderboard, search results, profile, the card editor, the study card, the session finish and Review new cards. With Reduce Motion on, the bars hold still.
  - **AI status lines:** Explain, Hint and Create's "Starting…" show a shimmering status line like the web's `.dh-shimmer-text`, with skeleton lines beneath where the answer will appear.
  - **Insights:** the teal spinner under the deck tabs while saved numbers refresh is gone. Pull to refresh keeps its own spinner.
  - Spinners stay on buttons, inline saves and uploads, pull to refresh, per-row actions and the Cards load-more footer, as on the web.

**Validation:** phone typecheck passed and 356 phone tests passed. On the iPhone Air simulator, every skeleton was checked in light and dark mode through a temporary signed-out preview route (since removed): the sweep animates and the shimmer highlight stays lined up with its text. The Insights change was checked on the same simulator.

**Staging:** `dpl_6uHLjj3KZZWb5m2gpZa5erLCtJ2M`, release ID `74c1fca3` found in the served chunks. `/` and `/login` returned 200, and `/create` and `/decks` redirected to sign-in as expected. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac, not hosted) was down; the database and extraction worker were ok.

**Production:** `dpl_B4AJDct1jUks4KMkcR1vk3wJ9vfM`, release ID `74c1fca3` found in the served chunks, alias `www.deephaus.ai`. `/`, `/login` and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `1f70d23` was confirmed to be an ancestor of `74c1fca`.

**Not tested:** skeletons against real slow loads while signed in; Android; the phone on a TestFlight build.

Rollback reference: web `dpl_vjzWcwnyZtTaYkbzEu1x7TgRstit` (source `1f70d23`, the #164 release).

## Web release — December 3, 2026: Create agent chat on web and phone

Release source: `566c077` on `main` (#167, on top of #166's release `74c1fca`). One additive migration (`20261226120000_reply_feedback`, applied to staging and then production before each deploy). No PowerSync change, no worker change, no environment change. The phone side needs a TestFlight or local build, which includes a native patch.

- **What changes:**
  - **Create agent (web):** a plain-language chat with a per-deck style guide, plus audit, leech doctor, outline checklist, reply chips, researched cards and Ask on selection. Each reply shows a steps line and has Stop, Undo, copy and thumbs up/down. A thumbs down asks what went wrong.
  - **Web search:** Create chat and Explain follow-ups can search the web (at most 3 searches per reply, $0.01 each) and show a sources pill. Explain follow-ups now return a suggested card change through a tool call, because citations can't be combined with structured output.
  - **Thumbs feed adaptive generation:** a rating is stored in `card_style_signals` with the new kind `feedback`.
  - **Phone Create:** the same agent chat as the web: a shared conversation, streamed replies, Stop, Undo, copy, thumbs, a progress card, sidebar Recents, and it reopens the last deck. An expo-ui `TextField` patch (`patches/@expo__ui@57.0.26.patch`) stops fast typing from dropping the last letter.
- **Migration:** `reply_feedback` widens the `card_style_signals_kind_check` constraint to `('edited', 'deleted', 'instruction', 'feedback')`. Before applying, both databases had the expected constraint without `feedback`.

**Validation:** every Launch checks step was run locally on the merged branch: install, package build, typecheck (web, mobile, desktop, extraction worker, e2e), web lint, and the web, extraction worker, local-db and launch tests (598). Phone tests passed (372). `tests/launch/card-tutor.test.ts` was updated for the follow-up's beta call with the suggestion tool. A merge conflict with #166 in the phone Explain sheet kept #166's skeleton loading together with this branch's scroll pinning and Thinking row. A local Release Staging build with this code (`test/phone-integration-1203-chat`) is on Luke's iPhone.

**Staging:** `dpl_DSg7pJAWG7t8JoGE2TCNWVkrFLKb`, release ID `566c0777` found in the served chunks. Signed-in bearer check on the test account's psych deck: one agent question answered from a web search, with a source, suggestion chips and no card changes, in about 5 s; a thumbs up and then taking it back both returned `recorded: true`. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac) was down.

**Production:** `dpl_2sUFEbzCzHai4pRmSkJjTa2SS2aA`, release ID `566c0777` found in the served chunks, alias `www.deephaus.ai`. `/` and `/login` returned 200, and `/api/health` returned 200 (database, extraction and Anki workers ok). All 49 requests to the new deployment in its first minutes returned 200. Before deploying, the live release `74c1fca` was confirmed to be an ancestor of `566c077`. #168 (`025e5efa`) merged on top during the release and is released separately by its own session.

**Not tested:** a signed-in agent run on production; the outline checklist, style guide and leech doctor on hosted builds; the phone on a TestFlight build.

Rollback reference: web `dpl_B4AJDct1jUks4KMkcR1vk3wJ9vfM` (source `74c1fca`, the #166 release). The migration is additive and can stay in place on rollback.

## Web release — December 3, 2026: collapsing bench titles, Insights scroll fix

Release source: `025e5efa` on `main` (#168, merged on top of #167's release `566c077`, so it carries #167 unchanged). Web only. No migration, no PowerSync change, no worker change, no environment change. Released after #167's session confirmed its production deploy and pushed its record (agreed by message).

- **What changes (web and desktop):**
  - **Collapsing title row:** on Cards, Decks and Community, scrolling the list down folds the serif title row away, including New deck / Publish a deck, leaving search and filters above the list with a hairline under them. Back at the top it reopens. The list gains about 76px (header 174px → 98px). `useCollapsingHead` (`components/workbench`) folds the row past 24px and reopens it at 4px or less. It only folds when the list overflows by more than 120px, so a short list never flickers. The fold is scoped to `.dh-bench-top[data-head]`, so other bench pages (Inbox, shared deck) are unchanged. The heading stays readable to screen readers, and the button leaves the tab order while folded.
  - **Cards bulk-action spinner:** the progress spinner was matched by `.dh-bench-notice > span { flex: 1 }` and spun as a flat, stretched ellipse. It is a 13px ring again.
  - **Insights scroll:** the page scrolled about 400px past its last chart (more on 1y). The hidden screen-reader chart tables use 1px width/height with `overflow: hidden`, which tables ignore, so they kept their full height. The hiding styles now sit on a wrapper `<div>`.

**Validation:** web vitest 191 files and 1,210 tests passed on the branch merged with `566c077`. That covers the new hook tests and the motion-token test. Web `tsc` and `eslint` were clean. On the local dev site (against staging), the row folded and reopened with real wheel scrolling on Cards and Community, and Insights ended at its 96px bottom padding on 30d and 1y.

**Staging:** `dpl_2GbphDxx7hFD6P4FcoUKFdgbxZcd`, release ID `025e5efa` found in the served chunks. `/` and `/login` returned 200. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac) was down; the database and extraction worker were ok. Signed in as Luke on staging:
- Cards and Decks folded the header from 174px to 98px and reopened it at the top.
- On Decks, the New deck button was hidden while folded.
- The progress spinner measured 13×13px.
- Insights ended at its bottom padding on 30d and 1y, with every chart table 1px tall.

The built-in browser's background tab delivered no scroll events and did not run transitions, so the Decks check fired the scroll event by hand and read the end state with transitions off.

**Production:** `dpl_9hdQdzcum2Q142n3aJM3gVzziNWh`, release ID `025e5efa` found in the served chunks, alias `www.deephaus.ai`. `/`, `/login` and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `566c077` was confirmed to be an ancestor of `025e5ef`.

**Not tested:** signed-in checks on production (same build as staging); Safari, where `transition-behavior: allow-discrete` falls back to flipping `overflow` at once; narrow windows under 900px.

Rollback reference: web `dpl_2sUFEbzCzHai4pRmSkJjTa2SS2aA` (source `566c077`, the #167 release).

## Web release — December 3, 2026: study top bar without the "1 of 10" counter

Release source: `ab1e31c8` on `main` (#169, merged on top of #168's release `025e5efa`, so it carries #167 and #168 unchanged). Web only. No migration, no PowerSync change, no worker change, no environment change. Peer sessions were told before the deploy and held theirs.

- **What changes (web and desktop):** the study header no longer shows the "N of M" position under the deck title. The progress bar stays, and the counts under the grades already show what is left. `StudyHeader` lost its `position` prop. The missed-card look-over screen keeps its own counter.

**Validation:** web vitest 191 files and 1,210 tests passed; web `tsc` and `eslint` clean; PR CI passed.

**Staging:** `dpl_BgSogFYsRcPSyUAmnCG1QFB3mpaR`, release ID `ab1e31c8` found in the served chunks. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac) was down; the database and extraction worker were ok.

**Production:** `dpl_7hfnTftcemoEVM8Eqzzdzsxbx9Sg`, release ID `ab1e31c8` found in the served chunks, alias `www.deephaus.ai`. `/`, `/login` and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `025e5efa` was confirmed to be an ancestor of `ab1e31c8`, and no deployment was building.

**Not tested:** a signed-in study session on staging or production (the change only removes one line of text).

Rollback reference: web `dpl_9hdQdzcum2Q142n3aJM3gVzziNWh` (source `025e5efa`, the #168 release).

## Release — December 3, 2026: phone study progress bar like the web review page

Release source: `48060b34` on `main` (#170, merged on top of #169's release `ab1e31c8` and its record `21c5d14f`). Phone only: the web deploy carries no web change and keeps the hosted release in step with `main`. No migration, no PowerSync change, no worker change, no environment change. Released after the #169 session finished and handed over the lane.

- **What changes (phone):** the study screen's 2px edge-to-edge line under the header becomes the web review page's bar: a rounded 6px bar on a soft track, inset 16px, whose accent fill animates (220 ms, web's `--motion-slow` curve; no animation with Reduce Motion) as cards are answered. No "N of M" beside it, matching #169. The finish page and look-over use the same component, `apps/mobile/components/study/study-progress.tsx`.

**Validation:** mobile `tsc` clean and mobile tests (372) passed; PR CI passed. iPhone Air simulator against staging: Mitosis phases deck showed an empty bar, 20% fill after two grades and empty again after undo (the two grades were undone); the finish page showed the full bar.

**Staging:** `dpl_BVT57hK8YhgsKRs7vSWZzKFQJjsu`, release ID `48060b34` found in the served chunks. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac) was down; the database and extraction worker were ok.

**Production:** `dpl_HKHsbqLy5zMYgAhnoqX5tiBf7R4w`, release ID `48060b34` found in the served chunks, alias `www.deephaus.ai`. `/`, `/login` and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `ab1e31c8` was confirmed to be an ancestor of `48060b34`, and no deployment was building.

**Phone delivery:** needs a TestFlight build or a local device build; none was made. **Not tested:** dark mode and look-over on the phone.

Rollback reference: web `dpl_7hfnTftcemoEVM8Eqzzdzsxbx9Sg` (source `ab1e31c8`, the #169 release).

## Web release — December 3, 2026: hyperlinks in cards

Release source: `3cf90576` on `main` (#147, merged on top of #170's release `48060b34`, so it carries #167–#170 unchanged). Web, desktop and phone code; the phone part needs a native build (TestFlight). No migration, no PowerSync change, no worker change, no environment change.

- **What changes:** links can be added to card fields (editor toolbar on web/desktop and phone keyboard toolbar) and open safely: `packages/shared/src/safe-link.ts` allows only http(s)/mailto, the sanitizer and Markdown/Anki HTML round-trips keep links, web clicks on a link don't flip or grade the card, Enter on a focused link opens it instead of grading, and desktop opens links in the system browser (`apps/desktop/src/main/external-links.ts`). Phone cards render links and open them via `open-card-link.ts`.
- **Merge with main:** two web conflicts resolved keeping both sides: `card-content-renderer.tsx` keeps #147's link click guards plus main's `is-stepping` class (one-by-one clozes), and `use-study-shortcuts.test.tsx` keeps both the link Enter test and the one-by-one comma test.

**Validation:** on the merged branch: web vitest 1,215 tests, phone 386 tests, `test:launch` 656 tests passed; web, phone and desktop `tsc` and web `eslint` clean; PR CI passed.

**Staging:** `dpl_HyRK2yxNjCpaUcSG8WvuZfx31Bt9`, release ID `3cf90576` found in the served chunks, `/login` 200. `/api/health` returned 503 only because the staging Anki worker (run on Luke's Mac) was down; the database and extraction worker were ok.

**Production:** `dpl_5CL3cJW1WswnVs2Z6TdiD6vUpomY`, release ID `3cf90576` found in the served chunks, alias `www.deephaus.ai`. `/`, `/login` and `/api/health` returned 200 (database, extraction and Anki workers ok). Before deploying, the live release `48060b34` was confirmed to be an ancestor of `3cf90576`, and no deployment was building.

**Not tested:** adding and clicking a link signed in on the hosted builds; the desktop app (needs a desktop release); the phone outside Luke's local build.

Rollback reference: web `dpl_HKHsbqLy5zMYgAhnoqX5tiBf7R4w` (source `48060b34`, the #170 release).

## Web release — December 3, 2026: Create page source viewer, agent toolset, card list sort and filters

Release source: `25f39357` on `main` (#171, merged on top of #147's release `3cf90576`). Web only; no phone code beyond what main already had. No migration, no PowerSync change, no worker change, no environment change.

- **What changes:** an in-app source viewer for PDFs, slides and documents (PDF.js pages, find, Make cards and Ask on a selection, card marks with counts; worker and fonts copied to `public/pdfjs/<version>` by `next.config.ts`); the Create agent's full toolset (review cards with Accept/Skip, tick lists, question cards, task checklist, restructure, duplicates, find and replace, scan source, coverage, tags, move, suspend, study overview, missed cards, exams, reorder, audio, occlusion cards, add web/YouTube sources, edit and resend); image sources; the Create cards pane with always-visible sort and Source/Tag/State filters, the Cards page selection bar, Select all over every matching card, arrow keys between open cards, and no source heading rows; text boxes grow with their text app-wide.
- **Merge with main:** this branch started from a copy of #167's work, so 18 files conflicted with #167's shipped version; each conflict was resolved keeping this branch's newer code (main's side was a subset), phone `explain-sheet.tsx` and `pnpm-lock.yaml` took main's version, and `create-deck-view.tsx` took the branch's version after the automatic merge duplicated two blocks.

**Validation:** on the merged branch: web vitest 1,423 tests, `test:launch`, extraction-worker and local-db tests passed; web, phone, desktop, extraction-worker and e2e typechecks clean; web `eslint` no errors (copied PDF.js files are now ignored). GitHub started no PR Launch checks run.

**Staging:** `dpl_BWCKfciFqaSaPBJCEPeiMGb5saDd`, release ID `25f39357` found in the served chunks. Bearer checks with the kept test account: an agent web-search question answered with a source and changed no cards, thumbs up then taken back; `/api/browse/cards` newest, A–Z and suspended filters, Select all of 2,683 cards, and the scoped source path (679 cards, A–Z and Select all) all 200; `/api/sources/:id/sections` 200; PDF.js worker and fonts served. `/api/health` 503 only because the Mac-hosted staging Anki worker was off.

**Production:** `dpl_CdKPytdW5Xj6eKcJ8LSSm3SBMKqG`, release ID `25f39357` found in the served chunks, alias `www.deephaus.ai`. `/login`, `/api/health` and the PDF.js worker returned 200. Before deploying, the live release `3cf90576` was confirmed to be an ancestor of `25f39357`, no deployment was building, and no other session was running.

**Not tested:** the source viewer and the new agent tools signed in on the hosted builds; the desktop app.

Rollback reference: web `dpl_5CL3cJW1WswnVs2Z6TdiD6vUpomY` (source `3cf90576`, the #147 release).

## Web release — December 4, 2026: standard search and filter styling

Release source: `fbf94ca0` on `main` (#172, merged on top of #171's release `25f39357`). Web only; CSS and markup order. No migration, no PowerSync change, no worker change, no environment change.

- **What changes:** every search bar uses the Create page's 32px box (shared `.untitled-search`), and every sort and filter pill uses the Create page's 28px hairline pill, tinted with the accent once set (`.dh-bench-filter`); filter chips and buttons in a filter row match (Decks, Cards, Community, Inbox, shared-deck Suggestions and Discussions), and the Decks, Cards and Community skeletons use the new sizes. Decks moves its sort menu to the right like Cards; Community shows sort then count. The Create page's card panel resize strip sits on the card's left edge (4px outside, 8px over), like the Cards and Decks panel handle.

**Validation:** web vitest 205 files, 1,423 tests passed; ESLint clean on the changed files; web tsc clean in source (only stale local `.next/types`). GitHub Launch checks passed on the PR and on the merge commit. Checked on the local dev server against staging: sizes measured on Create, Decks, Cards, Community and Inbox, active filter tint, Create's card panel handle measured against Decks' and dragged in a 1600px viewport, no sideways scroll with the panel closed.

**Staging:** `dpl_89C2bByryRzg7MoPGsiMBkNzqMGB` (`dpl` id found in the served scripts). Signed in through the built-in browser: `/login` redirected to Home; Decks, Cards, Community and Create showed the 32px search and 28px pills; Decks' sort sits right of the spacer; Community's row reads spacer, sort, count; Create's card panel handle has the new grab strip. One 404 on Create was a source's `/api/sources/:id/extraction` lookup (test data, seen before this change).

**Production:** `dpl_BzGCLv45mRG8xTxBWYFKmvRXRxVK`, aliases `deephaus.ai` and `www.deephaus.ai`. `/login` 200 serving the new `dpl` id and the 32px `.untitled-search` rule; `/api/health` 200 (database, extraction and Anki workers ok). Before deploying, the live release `25f39357` was confirmed to be an ancestor of `fbf94ca0`, no deployment was building, and no other session was releasing.

**Not tested:** signed-in pages on the production build; the desktop app.

Rollback reference: web `dpl_CdKPytdW5Xj6eKcJ8LSSm3SBMKqG` (source `25f39357`, the #171 release).

## Web release — December 7, 2026: Home deck picker no longer overlaps the exam link

Release source: `42738241` on `main` (#173, merged on top of #172's release `fbf94ca0`). Web only; one CSS file (`home.css`). No migration, no PowerSync change, no worker change, no environment change.

- **What changes:** on the Home review card, a long selected deck name now ends in an ellipsis inside the deck picker instead of running under the exam link: the picker's button is held to its shrinking anchor (`max-width: 100%`) and its icons keep their size.

**Validation:** web vitest 205 files, 1,423 tests passed; GitHub Launch checks passed on the PR before merging. Local dev server against staging: with "Add more cards on the US constitution" selected, the button ended at 488px and the exam link started at 494px (before: the button ran 68px into it).

**Staging:** `dpl_9ED8j7K77Z1qF9NWZjJAR3ahrUSn` (`dpl` id in the served scripts). Signed in through the built-in browser: with the same long deck selected, the button ended at 362px and the exam link started at 368px, label truncated; the picker was set back to "Choose a deck" afterwards.

**Production:** `dpl_2cmaUGWYYbSkSDUSRBVovyxf9Nrr`, aliases `deephaus.ai` and `www.deephaus.ai`. `/login` 200 serving the new `dpl` id; `/api/health` 200 (database, extraction and Anki workers ok); the Home stylesheet served on production contains the new `.dh-home-composer__anchor>.dh-home-tool` rules. Before deploying, the live release `fbf94ca0` was confirmed to be an ancestor of `42738241` and no deployment was building; the Create page development session agreed by message to wait for this record before merging its own release.

**Not tested:** the signed-in Home page on the production build; the desktop app.

Rollback reference: web `dpl_BzGCLv45mRG8xTxBWYFKmvRXRxVK` (source `fbf94ca0`, the #172 release).

## Web release — December 7, 2026: agent card pictures, 99 clozes, occlusion editor restyle

Release source: `7bfd716a` on `main` (#174, merged on top of #173's release `42738241`). Web plus the phone side (which reaches testers only in a new TestFlight build). Migration `20261227120000_cloze_deletions_up_to_99` on staging (`20261204193516`) and production (`20261207170811`) before the deploys. No PowerSync change, no worker change, no environment change (production and staging already have `OPENAI_API_KEY`; `gpt-image-2` is the default image model).

- **Pictures on cards:** the Create agent's new `find_images` / `add_images` tools put a picture on a card's front or back (Extra for cloze cards). Sources, in this order: the deck's source figures, then Wikipedia lead pictures and Wikimedia Commons (free licences only, with a credit line), then a `gpt-image-2` drawing at low quality for 3 credits each. The agent draws only after searching, or when asked to draw. Pictures are copied into `card-media/<user>/<card>/`; the chat's Undo removes them.
- **Leaving mid-turn:** a reopened Create page refreshes its cards for up to five minutes after a turn that was still running.
- **99 clozes and occlusion groups:** study gaps are `bit(100)` instead of an int mask. `get_study_deck_summaries`, `get_new_study_cards`, `exam_units` and `apply_card_review` are replaced; the `*_ord_mask` helpers are dropped. Names, arguments and results the app calls are unchanged, so older builds keep working. Editors, Anki import, generation and the offline study queries follow.
- **Also:** image occlusion editor restyle; the Blanks card style makes fill-in-the-blank cards; moved-into decks show in the deck dropdown.

**Validation:** `pnpm typecheck` and `pnpm lint` (warnings only). Web vitest 206 files, 1,444 tests; mobile 386; anki-import 56; local-db 125; rich-text 115; scheduling 136. Launch suite 142 node + 656 vitest tests; three launch tests that encoded the 9-gap limit were updated, and a new PGlite test covers c10–c99, groups 10–99 and the c100 limit. GitHub Launch checks passed on the PR.

**Migration:** before applying it to production, `md5(prosrc)` of the seven functions it replaces or drops matched the repo's latest definitions, and `apply_card_review_legacy` plus the review tables' check constraints matched staging, which already holds 37 reviews past gap 9. After applying it, the eight functions' fingerprints are identical on staging and production. Deck counts for the largest production account (29,094 cards) took 0.3 s, and Postgres logged no ERROR or FATAL afterwards.

**Staging:** `dpl_5UDKSeoa8iw2nkKHFHum1XANu52A`, serving release ID `7bfd716a…`; `/login` 200. `/api/health` 503 with both workers down (they run on Luke's Mac and were off; the database is ok). A signed-in agent request with the kept test account ("Add a picture of pepsin to the back of the open card") searched first, added the Pepsin article's Wikipedia lead picture with its Commons credit line in 9 s, and the stored picture served as a 200 PNG. The card was set back to its text afterwards.

**Production:** `dpl_BheAtT5u14VvyBVvhyLKVLVbPkTH`, aliases `deephaus.ai` and `www.deephaus.ai`. `/login` 200 serving the new `dpl` id and release ID; `/api/health` 200 (database, extraction and Anki workers ok). The Web app UI fixes session held its releases by agreement until this record.

**Not tested:** signed-in pages and a drawn picture on the production build; the phone; the desktop app.

Rollback reference: web `dpl_2cmaUGWYYbSkSDUSRBVovyxf9Nrr` (source `42738241`, the #173 release). Rolling back the web leaves the migration in place, which older builds work with.

## Web release — December 8, 2026: generation keeps going when people leave the app

Release source: `047ff690` on `main` (#177, merged on top of #174's release `7bfd716a`). Web plus the phone side (which reaches testers only in a new TestFlight build). Migration `20261228120000_durable_agent_turns` on staging (`durable_agent_turns`) and production (`20261208061658 durable_agent_turns`) before the deploy, plus `durable_agent_turns_grants` on both: Supabase's older defaults had granted every privilege on the new tables, so they were revoked to `select` and `update (cancel_requested_at)` for signed-in users (service role keeps full access). The migration file in the repo now includes that revoke.

- **Assistant replies survive leaving:** a Create message carries a client-made `turnId`; the server saves the reply as it runs (`agent_turns`, `agent_turn_events`). Clients read live, then carry on from the saved turn when the stream stalls, drops or the app wakes (`GET /api/projects/:id/agent/turns/:turnId?after=N`). Pages and the phone pick running replies back up on return, including ones sent just before closing or from another device (`GET .../agent/turns`). Stop is `POST .../turns/:turnId/cancel`, from any device.
- **Server starts the card runs replies ask for** (`generation_started`) and makes the deletes a departed client never saw.
- **Runs over several sources are chained on the server** (`generation_jobs.queued_source_ids` / `next_job_id`, HMAC-signed self-call to `/api/internal/generation/run`, in-process fallback). The web starts them with `POST /api/generate/sources`; stopping a job stops the rest of its run.
- **Web keeps running tasks across reloads** (localStorage per user); saved conversations on web and phone hand back running turns and jobs.

**Validation:** web vitest 208 files, 1,466 tests; mobile 44 files, 388 tests; web and mobile typecheck clean; CI `checks` passed on the PR. Before merging, on a local dev server against staging: a reply cut off after 4 of 60 events finished on the server; a Create page reloaded 3 s after sending showed the whole reply; cancel gave `stopped` in ~1 s; resending a turn gave 409.

**Staging:** `dpl_54RRbtP9qVb4ZYssqabT3x4uwRhp` (its `releaseSource` meta was mistyped as `047ff69087`; the build's release ID is `047ff690`). Deployed after the Create page development session confirmed its staging test had ended. `/login` 200; turn, internal and sources routes 401 without a session or signature. Signed in: the agent request answered 402 (the account's monthly AI limit on staging is used up, the same for requests without a turn), and the saved turn was recorded as `error`, read back, listed, and the stop route ran under the narrowed grants (`{"stopping":false}`).

**Production:** `dpl_3kDa2qGd512jrYrCSQUzn6zH4vZY`, aliases `www.deephaus.ai`, `deephaus.ai` (307 to www) and `beta.dekki.ai` (not resolving yet). `/login` 200 serving the new `dpl` id; `/api/health` 200 (database, extraction and Anki workers ok); turn, internal and sources routes 401 without a session or signature. The login page logs React error #418 (hydration mismatch); #177 does not touch that page, and whether it predates this release was not checked.

**Not tested:** a full reply and a chained multi-source run on the hosted builds (staging AI limit, no signed-in production session); the phone; the desktop app.

Rollback reference: web `dpl_BheAtT5u14VvyBVvhyLKVLVbPkTH` (source `7bfd716a`, the #174 release). Rolling back the web leaves the migration in place, which older builds ignore; replies already running when rolled back end as they would have before.

## Web release — December 8, 2026: every quality level on OpenAI, and new pricing

Release source: `968a2dd0` on `main` (#176 and #178, merged on top of #177's release `047ff690`). Web, the extraction worker and the phone side (which reaches testers only in a new TestFlight build). Migration `20261229120000_pricing_allowances_1208` on staging and production before the production deploy. No PowerSync change, no environment change.

- **Models (#176):** Low runs on GPT-6 Luna @medium, Medium on GPT-6.1 Terra @medium, High on GPT-6.2 Sol @medium. Each falls back to a Claude model (Haiku 5.5, Sonnet 5.5, Opus 5.5 @low) when there is no OpenAI key or a request throws. Card pictures use `gpt-image-2.6-flare`. Own-plan generation in the desktop app is removed.
- **Pricing (#178):** prices listed in US dollars (Plus US$9.99 / US$99.99, Pro US$19.99 / US$199.99). Monthly credits 100 / 2,000 / 5,000 (was 150 / 3,000 / 7,500; still 1× / 20× / 50×). Generation is charged for the cards written, capped at 4 / 10 / 20 per 1,000 words, at 0.25 / 1 / 2 credits per card for Low / Medium / High (was 0.5 / 1 / 10). Create chat turn 2 + 1 per 10 changed cards (max 5); Explain follow-up 1 + 1 per web search; automatic occlusion 4; drawn picture 4; photo to text 3; scanned PDF page 2 (worker); transcription 3 per minute.
- **Web checkout** asks RevenueCat for USD offerings and falls back to the CAD ones, because the Stripe/RevenueCat and App Store products still carry only CAD prices.

**Validation:** on the release commit in a clean worktree: web tsc clean; web vitest 206 files, 1,449 tests; launch suite 82 files, 665 tests; extraction worker 23 tests. GitHub `checks` passed on both PRs.

**Migration:** before applying it, `md5(pg_get_functiondef)` of `private.plan_credit_allowance` matched the repo's previous definition on staging and production (`beefa037…`). Afterwards both databases give `d3fab93f…`, Basic 100 and Pro 5,000. No production account had used more than 80% of its new limit this month.

**Staging:** `dpl_3NuTYwL3GAeMnEbgM6xy97m7Be12`, deployed after the Create page development session ended its test on staging. `/login` 200 serving release ID `968a2dd0…`; `/pricing` shows the US$ prices and no C$. Signed in with the kept test account: `/api/billing/status` 200 (Pro, 2% used). A Medium card run on a 270-word passage ran on Terra, wrote 8 cards and settled at its 3-credit cap; the smoke project was deleted afterwards. Staging's Anthropic key answers 401 (reported by the Create page session on its earlier build), so Claude backups and Claude-first helpers fail on staging until it is replaced. The Create page session then deployed its own test build over staging.

**Production:** `dpl_6ETZPPV69skWqcn9EyKSodY6htru`, aliases `www.deephaus.ai`, `deephaus.ai` and `beta.dekki.ai` (not resolving yet). `/login` 200 serving the release ID; `/pricing` shows US$ prices and no C$; `/api/health` 200 (database, extraction and Anki workers ok); 73 requests on the new deployment in the first minutes, all 200.

**Extraction worker:** `srv-d9eomddaeets73bkpk0g` deployed `dd3cd64` → `968a2dd0` (`dep-dcbqhr5g1s2s73ae2s1g`, live in 1m 13s) from the built-in browser, with no extraction job running.

**Still to do (Luke):** add USD prices in Stripe (live and the staging sandbox) and import them into RevenueCat web billing; set App Store Connect base prices in USD; replace the staging Anthropic key.

**Not tested:** a signed-in production session, a High or Low run on a hosted build, the phone, the desktop app.

Rollback reference: web `dpl_3kDa2qGd512jrYrCSQUzn6zH4vZY` (source `047ff690`, the #177 release). Rolling back the web leaves the lower allowances in place; revert them with the `20261219120000` definition of `private.plan_credit_allowance` if needed.

## Web release — December 8, 2026: whole books into cards, Image Occlusion card type, extraction pdf-v2.3.0

Release source: `f57bf895` on `main` (#179, merged as `a724f962` on top of the models and pricing release `968a2dd0`, plus #180, a test-only fix). Web and the extraction worker. No migration, no PowerSync change, no environment change.

- **Whole books finish:** a generation runs in steps so no server call outlives its 300 s limit. Each step writes the sections it has time for and hands the rest to `POST /api/internal/generation/continue`; the trim to 1,000 cards, the coverage note and the usage settlement happen in the last step. In a run over several sources (#177), the next source is started by whichever call ends the job.
- **Image Occlusion under Card types:** a run also makes occlusion cards from a source's labelled diagrams, up to 40 a run, 4 credits each, held and settled apart from the text cards.
- **Extraction `pdf-v2.3.0`:** sharper figures placed where they sit on the page, inline maths with dollar signs, no running heads or page numbers, OCR in batches of 16 pages.
- **Fixed on the way:** the OCR engine's files now ship with every route that can start a generation (without them a picture read never answered on Vercel and the run hung until it was killed); each picture read and the occlusion step have time limits; a run that was cut off gives back the usage it held for picture cards.

**Validation:** web tsc and lint clean; web vitest 211 files, 1,502 tests; PDF extraction 63 tests; launch suite 82 files, 665 tests. #179 was merged while GitHub `checks` was still running, and it then failed on one launch test that still expected four sections written at once (this release writes eight). #180 updates that test; `checks` passed on #180 before the production deploy.

**Staging:** the 503-page Costanzo Physiology book (400 sections, Medium quality and detail, Image Occlusion on) on the merged branch build `dpl_2gpoKuNvyaNpr8Fr5DUfJgGh7wSW`: `ready` in 11 min 38 s across several server calls, 1,000 text cards after the trim, 40 occlusion cards, 399 sections covered, no duplicate fronts, cards in book order, usage settled once (1,000 + 160). Then `a724f962` as `dpl_74We24vJfvVoUGbDspFT2Ap7YqX9`: `/login` 200, both internal generation routes answer 401 unsigned, and a signed-in text run wrote 2 cards and settled. `f57bf895` differs from `a724f962` only in `tests/launch`, which is not part of the deployed snapshot, so it was not deployed to staging again. For the book run the staging test account's December usage was set from 4,741 to 0 with Luke's approval.

**Production:** `dpl_Hj1M8wxsSRQtd4hLdEqY7R3RGevP`, aliases `www.deephaus.ai`, `deephaus.ai` and `beta.dekki.ai` (not resolving yet). `/login` 200; `/api/health` 200 (database, extraction and Anki workers ok); both internal generation routes answer 401 unsigned; no error rows in the runtime log in the first minutes. The site's public OAuth metadata names `https://www.deephaus.ai` as its own address, which is where a run asks for its next step.

**Extraction worker:** `srv-d9eomddaeets73bkpk0g` deployed `968a2dd0` → `f57bf895` (`dep-dcbr4m3rjlhs73ceviug`, live in 1m 46s) from the built-in browser, with no extraction job waiting or running.

**Not tested:** a stepped run on production, a run over several sources whose first source needs several steps (unit test only), a run stopped part-way on Vercel, the new extraction on the production worker, a signed-in production session.

**Left on staging:** test decks "Full book on hosted staging" 1 to 3, "Occlusion check on hosted staging" and "Release smoke a724f962" in the test account; a 40-credit hold from a run killed before the fix.

Rollback reference: web `dpl_6ETZPPV69skWqcn9EyKSodY6htru` (source `968a2dd0`); extraction worker `dep-dcbqhr5g1s2s73ae2s1g` (`968a2dd0`).

## Web release — December 8, 2026: production monitoring (crash reports, monitor sign-in for scheduled checks)

Release source: `4c39f54a` on `main` (#181, on top of `f57bf895` and two record-only commits). Web only. No migration, no PowerSync change. Phone, desktop and worker parts of #181 reach users with their own builds and deploys.

- **Monitor sign-in:** `POST /api/internal/monitor/sign-in` gives the scheduled Checkly journey a one-time `/auth/callback` link for `monitor@dekki.ai`, past the Turnstile CAPTCHA. Off (404) without the secret.
- **Crash reports** for phone (uncaught JS errors), desktop (main process, crashed pages) and workers (crashes, jobs that fail for good) go to PostHog error tracking. Not live until the next phone build, desktop release and worker deploy.
- **Environment:** production gained `MONITOR_ACCOUNT_EMAIL` (config) and `MONITOR_SIGN_IN_SECRET` (secret; the value is kept in Luke's `~/.dekki/monitor-sign-in-secret`).

**Validation:** on the release tree: web tsc clean, lint 0 errors; web vitest 212 files, 1,509 tests; launch suite 82 files, 665 tests; desktop 8 tests; extraction worker 23 tests; phone, desktop, worker, e2e and Checkly type checks. GitHub `checks` passed on #181 before the merge.

**Staging:** `dpl_8XZDuWPNjrULFbDQPaNtmN2zraw1`: `/login` 200 serving release ID `4c39f54a`; the monitor route answers 404 (not configured on staging); `/api/health` 503 only because staging has no workers running (database ok), as before.

**Production:** `dpl_BbThZtYahGw4BZnLG6Sh6QFzUaqx`: `/login` 200 serving `4c39f54a`; `/api/health` 200 (database, extraction and Anki workers ok); monitor route 404 without the secret. The first call with the secret made `monitor@dekki.ai` and then refused it (a clock-order bug in the new-account check, fixed in #183); the account, with no sign-ins and no decks, was marked `synthetic_monitor` + `onboarding_completed` by hand. After that the journey (`pnpm monitor:journey`) signed in through `/auth/callback` and opened Dashboard, Decks, Review, Cards, Create and Insights with no error screen and no page errors.

**Found:** every Render Blueprint sync since `3ffeb78c` (2026-12-01) has failed ("max shutdown delay is not supported for services with a disk" on the Anki worker), so `render.yaml` changes, including #181's `POSTHOG_KEY`, haven't reached the workers. #183 removes the setting.

Rollback reference: web `dpl_Hj1M8wxsSRQtd4hLdEqY7R3RGevP` (source `f57bf895`). Rolling back only removes the monitor route; the Checkly journey would then fail.

## Web release — December 8, 2026: formula clozes and dollar amounts (22-subject card test)

Release source: `0b0a1bde` on `main` (#182, on top of the #181 release `4c39f54a` and two record-only commits). Web and the Anki worker; the phone parser change reaches testers only in a new TestFlight build. No migration, no PowerSync change, no environment change.

- **Formula clozes:** the "missing closing brace" repair in `normalizeClozeText` also fired inside LaTeX, so `{{c1::\frac{dy}{dx}}}` became `{{c1::\frac{dy}}{dx}}}` (about 1 in 15 science cards at every level, and on card edits and regeneration). It now repairs only deletions with no braces of their own. `stripClozeHints`, `ensureClozeHints` and `stripClozeMarkup` find a deletion's end by matching braces.
- **Dollar amounts:** `$12,000 a year and $5,000` was drawn as one formula on web, phone, Anki export and in the editor. A `$` before a digit now opens a formula only when its closing `$` has no space before it and no digit after it; `\$` is a dollar sign everywhere.
- **Smaller:** `&lt;` / `&gt;` / `&amp;` inside generated maths are decoded; generated cards with control characters are dropped.
- **Reusable test:** 22 subject passages in `tests/fixtures/subjects/` (rerun steps in `README.txt`) and `packages/rich-text/scripts/check-card-rendering.mjs`.

**Validation:** launch suite 83 files, 673 tests; `tests/launch/*.test.mjs` 142; rich-text 119; typecheck clean for rich-text, shared, llm, apkg and mobile. On the 22-subject rerun, rendering problems went from 29 of 448 cards to 0 of 737. GitHub `checks` passed on #182 (6m 5s) before the merge.

**Staging:** `dpl_FqRQrRxURMQkeszYDmpj3Au5qDRP`: `/login` 200; `/api/health` 503 only because staging has no workers (as before); monitor route 404; internal generation continue route 401 unsigned. Signed in with the kept test account, a basic + cloze text run on a calculus and depreciation passage wrote 5 correct cards, and a cloze-only run wrote 5 cards including `{{c1::\frac{f'g-fg'}{g^2}}}` intact and the dollar amounts as text.

**Production:** `dpl_HXNCNgNNuo4Ua3NUC6dZa52z34NT`, aliases `www.deephaus.ai`, `deephaus.ai` and `beta.dekki.ai`. `/login` 200; `/api/health` 200 (database, extraction and Anki workers ok); monitor route 404 without the secret; continue route 401 unsigned; no error rows in the runtime log in the first minutes. The extraction worker uses none of the changed packages and was not redeployed.

**Anki worker:** `srv-d8i35pnlk1mc73fnuqig` deployed `29227ed` → `0b0a1bde` (`dep-dcc3s4jl550s73etflig`, live in 1m 17s) from the built-in browser, for the Anki export dollar-amount fix. Production `/api/health` still reports the Anki worker ok afterwards. This also brings the worker #181's crash reporting code, which stays quiet until `POSTHOG_KEY` reaches the worker (#183).

**Not tested:** a signed-in production run; the phone; an Anki export containing dollar amounts on a hosted worker (unit test only).

**Left on staging:** test decks "Release smoke 0b0a1bde" (two) in the test account.

**Seen by another session:** production's `ANTHROPIC_API_KEY` answers 401, so Claude backups and Claude-first helpers fall back or fail on production too, not only on staging.

Rollback reference: web `dpl_BbThZtYahGw4BZnLG6Sh6QFzUaqx` (source `4c39f54a`); Anki worker `dep-dc8gb03rjlhs73f905m0` (`29227ed`).

## Web release — December 8, 2026: a long generation run closes cleanly when its next step can't be reached

Release source: `e3013907` on `main` (#184, on top of the #182 release `0b0a1bde` and its record `794235ac`). Web only. No migration, no PowerSync change, no environment change, no worker redeploy.

**Why:** the first whole-book run on production (Costanzo, 503 pages; job `4e4a6683` in Luke's account, deck "Full book on production (Costanzo)") handed off five steps (16:39:56 → 16:43:25, 16:46:11, 16:48:59, 16:51:55 UTC, all 202). The sixth hand-off never reached Vercel: there is no request record, so it failed at the network level three times in about 3 s. The step then wrote the rest itself with about 2 minutes left and was killed at 300 s. The job was stuck at 86% with 1,809 cards and no trim, until the stuck-job check marked it failed at 17:11:53 and released its 1,000-credit hold (cards kept, text cards not charged; picture cards charged 120). Extraction in that run was fine: 62 s on the Render worker, 501 OCR pages, 1.74M characters, 324 pictures, 1,002 credits.

- **Hand-off:** retries for up to 40 s with doubling pauses (0.5 s up to 8 s) and logs each failure's status or error cause. It returns handed / unavailable / failed; only "unavailable" (no address or secret, as on local and test runs) still does every step in the same call.
- **Closing step:** after a failed hand-off, `processGenerationJob(..., { finish: true })` writes no new sections, trims and charges the cards written once, and ends the job ready with "The run stopped before N of M sections. Generate again to cover them."

**Validation:** web vitest 212 files, 1,513 tests; launch suite 83 files, 673 tests; web `tsc` and `typecheck:e2e` clean, all on the tree merged with #182. GitHub `checks` passed on the merged head `2529b952` (5m 5s) before the merge. Local dev against staging data, with 8 s steps and the hand-off temporarily pointed at a closed port: 9 tries over about 35 s, each logged, then the job closed ready with 54 cards from 8 sections, the note above, and usage settled once (54). An unforced local run of 30 sections handed off three times and finished normally (181 cards).

**Staging:** `dpl_EuToknUw5w2V1CQgLfhPFVbVkNgU`: `/login` 200; `/api/health` 503 only because staging has no workers (as before); continue route 401 unsigned. A signed-in run of 3 sections at Low in "Full book on hosted staging 3 (Costanzo)" ended ready with 18 cards, settled once (5).

**Production:** `dpl_ENwiPSw9YQUXqkqDLwct7sj2ULGp`, aliases `www.deephaus.ai`, `deephaus.ai` and `beta.dekki.ai`. `/login` 200; `/api/health` 200 (database, extraction and Anki workers ok); continue route 401 unsigned; no error rows on the new deployment in the first minutes.

**Not tested:** a failed hand-off on Vercel itself (it can't be forced there); a second whole-book run on production.

**Also found in the production test:** production's `ANTHROPIC_API_KEY` answers 401 "invalid x-api-key" (30 Claude Sonnet 5.5 picture-card checks fell back to GPT-6.1 Terra, one Claude Haiku 5.5 call to GPT-6 Luna). Replacing it is Luke's call.

**Left on production:** deck "Full book on production (Costanzo)" with 1,809 cards in Luke's account. **Left on staging:** extra cards from the test runs in "Full book on hosted staging 3 (Costanzo)".

Rollback reference: web `dpl_HXNCNgNNuo4Ua3NUC6dZa52z34NT` (source `0b0a1bde`).

## Web release — December 8, 2026: review records for Dekki's own memory model (aids used, wording history, reviews of deleted cards)

Release source: `562b7c47` on `main` (#185, on top of the #184 release `e3013907` and its record `ac84af2b`). Four migrations (applied before the web deploy, on staging then production), web, and the Anki worker. The phone part reaches testers only in a new build. No PowerSync dashboard change (review logs sync with `SELECT *`), no environment change.

- **What each review records:** `review_logs` gains `hint_used`, `explain_used`, `surface` (web / desktop / ios / android / mcp / import) and `desired_retention`. They ride in `p_log` to `apply_card_review` like `response_ms`; a value that can't be used is dropped, never a reason to refuse a review. Web, desktop, phone and MCP send them; the offline path stores and uploads them.
- **Wording history:** `card_content_versions` keeps the earlier wording of a card that has reviews when its text changes. Server only, not synced.
- **Card content record:** `card_anki_notes` keeps the Anki note guid and note type of imported cards (the importer used to drop them; cards imported earlier have none). Server-only view `private.card_content` and `private.card_content_hash()` give one row per card with a wording fingerprint, sizes, blanks and media flags.
- **Deleted cards:** deleting a card, source or deck still deletes the card's text, images, tags and earlier wordings. The reviews made on it are now kept in `private.deleted_card_reviews` (the log as JSON, without the stored reply to the app) with one row in `private.deleted_cards` (wording fingerprint, type, run, Anki note, shared-deck card; no text). Written by triggers, because a deletion arrives three ways (card delete, deck cascade, a device deleting the logs before the card). Deleting an account keeps nothing and removes what was kept. Counts, streaks and charts are unchanged.
- **Anki import:** keeps each review's answer time, marks imported reviews `surface: "import"`, and stores note guid and note type.
- **Evaluation harness:** `packages/scheduling/src/eval/` (`memoryEval`): calibration and discrimination metrics, baselines including FSRS-7, paired comparison over learners. Not used by any app yet.
- **Terms and Privacy** (effective December 8, 2026): learning content and study activity are used to develop, train and evaluate Dekki's own models, for every account by default, with opt-out by email; reviews of deleted cards are kept without the card's text until the account is deleted or on request.

**Validation:** on the merged tree, web vitest 212 files, 1,515 tests; launch suite 83 files, 675 tests; `tests/launch/*.test.mjs` 153 (every migration applied in PGlite, including the three deletion paths and account deletion); local-db 125; extraction worker 23; every typecheck including e2e and monitor; lint 0 errors. GitHub `checks` passed on #185 (6m 17s) before the merge. Before each `apply_card_review` replacement the live function body matched the one the migration was written from (`e5654cf9…`), and each migration was applied with a guard that fails unless the new function bodies match the PGlite build (`apply_card_review` `0dd99023…`).

**Staging:** migrations `20261208175213`, `175228`, `175247`, `175306`. Web `dpl_GfnQGnhqDkQ1f7fuuTuLKUXE5kUd`: `/login` 200, Terms and Privacy text present, `/api/health` 503 only because staging has no workers (as before). Signed in with the kept test account: a review with a hint recorded `hint_used` true, `explain_used` false, `surface` web, `desired_retention` 0.9 and the answer time; editing the card kept its earlier wording; deleting it kept the review without the stored reply or any wording, and one card row. The Anki import and export acceptance run against hosted staging passed except "Scheduling state import", which compares stability with a value from before imports rebuilt FSRS-7 memory from review history (#162); this release does not touch stability.

**Production:** migrations `20261208180318`, `180331`, `180350`, `180410`; function bodies and grants checked afterwards; no import job was pending. Web `dpl_3SG5BHqoKwaKM6TnmPyxU49Hxq4L`, aliases `www.deephaus.ai` and `deephaus.ai` (`beta.dekki.ai` does not resolve yet, DNS pending). `/login` 200; Terms and Privacy text present; `/api/health` 200 (database, extraction and Anki workers ok); every request on the new deployment in the first minutes answered 200; no error rows in the Postgres log after the migrations.

**Anki worker:** `srv-d8i35pnlk1mc73fnuqig` deployed `0b0a1bde` → `562b7c47` (`dep-dcc4fdl9fdbs739dsa80`, live in 58 s) from the built-in browser. Production `/api/health` reports the Anki worker ok afterwards. The extraction worker uses none of the changed code and was not redeployed.

**Not tested:** a signed-in production review (none had been recorded on production by the time of this record, so the new columns are unobserved there); a card deletion on production; an Anki import on the hosted production worker; the phone (type-checked only).

**Left on staging:** in the test account, four test reviews on its AnKing deck, and one kept review and one kept card row from the deleted smoke-test card.

Rollback reference: web `dpl_ENwiPSw9YQUXqkqDLwct7sj2ULGp` (source `e3013907`); Anki worker `dep-dcc3s4jl550s73etflig` (`0b0a1bde`). The migrations only add columns, tables, triggers and a wider `apply_card_review`, and the older web build runs against them; an older Anki worker build also runs against them.

## Environment change — December 8, 2026: new Anthropic API keys (redeploy of 562b7c47)

No code change. Luke replaced `ANTHROPIC_API_KEY` (Production) in both Vercel projects: the old keys answered 401, so every Claude call failed or fell back to GPT, and the Create agent (no backup) failed outright. The first replacements, saved at 17:44 and 17:46 UTC, were organisation-level keys. Anthropic refused them with 400 "This API key is not scoped to a workspace…", so they were replaced again with workspace-scoped keys: staging at 18:09:22 UTC, production at 18:09:58 UTC. Staging and production use separate keys.

- **Staging:** `dpl_BpkMhzmPA5hDuziyQmwppYHx8gE5`, a fresh snapshot of `562b7c47` (the #185 release). With the kept test account, a rewritten Hint (Haiku 5.5 via `/api/cards/{id}/explain`) answered 200 with no `retrying on gpt-6-luna` warning in the log. On the org-level key the same request had logged the workspace error and fallen back. (Earlier, `dpl_XKZbjDeeU9dSocYndVKX92FvwYhx` from `e3013907` carried the org-level key.)
- **Production:** `dpl_6d9hFpJaKd1agVBmgbVRw7JUo7ce`, a fresh snapshot of `562b7c47`, aliases `www.deephaus.ai`, `deephaus.ai` and `beta.dekki.ai`. `/login` 200; `/api/health` 200 (database, extraction and Anki workers ok); no Anthropic errors in the log in the first minutes.

**Production Claude check (Create page development session):** a Create chat turn on `dpl_6d9hFpJaKd1agVBmgbVRw7JUo7ce` ran on the Claude conductor, answered with two suggestion chips, and logged no warnings or errors (no 400, no fallback).

**Still to do (Luke):** revoke the two organisation-level keys made at 17:44 and 17:46 in the Claude Console.

Rollback reference: web `dpl_3SG5BHqoKwaKM6TnmPyxU49Hxq4L` (same source; it has the org-level key, so rolling back brings back the 400s).

## Web release — December 8, 2026: intermittent React #418 on page load (root layout head)

Release source: `8ae227f6` on `main` (#188, on top of the `562b7c47` release and its key-change redeploy). Web only: no migration, no PowerSync change, no environment change, no worker redeploy.

- **What was wrong:** Checkly's production journey sometimes recorded React #418 (`args[]=HTML`) on `/create`, after which React re-rendered the whole page in the browser. The root layout took its theme and card-font pre-paint scripts from "use client" modules (so it got client references, not strings) and rendered them through `next/script` in `<head>`. When one of the root layout's chunks arrived after hydration started, React suspended inside `<head>`, lost its place and could not match the app shell in `<body>`. Any page could hit it; it depended on chunk arrival order.
- **Fix:** the scripts and their settings moved to server-safe modules (`lib/ui/theme-init.ts`, `lib/ui/card-font-config.ts`) and are rendered as plain inline `<script>` tags, which now run while the HTML is parsed. A unit test fails if the root layout takes a non-component value from a client module or uses `next/script`.

**Validation:** GitHub `checks` passed on #188 (6m 15s) before the merge; `pnpm typecheck:e2e` locally; web typecheck; web vitest on `src/lib/ui`, `src/app`, `src/components` (494 tests). On a local production build, delaying each of `/create`'s 35 chunks in turn by 1.5 s and 3 s gave no hydration error (every root-layout chunk gave #418 before the fix).

**Staging:** `dpl_HBrrJZXYR1EAUbGSaJaTzjbmy9hP`. `/login` 200 with both inline scripts in the HTML. Signed in with the kept test account, four runs over `/dashboard`, `/decks`, `/review`, `/cards`, `/create`, `/insights` (two with every numbered chunk delayed 1.5 s): 0 page errors. The Create page development session deployed its own test build to staging right after (`dpl_9W7Lnqmr…`, branch `claude/generation-workflow`), so staging no longer serves this deployment alone.

**Production:** `dpl_2ArAzMDj35xyfibQsVXfC45yvh9k`, aliases `www.deephaus.ai` and `deephaus.ai` (`beta.dekki.ai` is listed but did not resolve from this Mac). `/login` 200 with both inline scripts; `/api/health` 200 (database, extraction and Anki workers ok); `/login` and `/` in headless Chrome, four loads with and without chunk delays: 0 page errors.

**Monitoring:** the Checkly production journey still records #418/#423/#425 instead of failing on them. Switch it to failing once a few days of runs show none.

**Not tested:** a signed-in production session.

Rollback reference: web `dpl_6d9hFpJaKd1agVBmgbVRw7JUo7ce` (source `562b7c47`, carries the workspace-scoped Anthropic key).

## Environment change — December 8, 2026: Turnstile test key on staging (redeploy of 562b7c47)

No code change. `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (Production) on `deephaus-staging` is now Cloudflare's always-pass test key `1x00000000000000000000AA`, so the nightly staging journeys in GitHub Actions can sign in: the real widget asked headless Chrome to "Verify you are human" and the sign-in button stays disabled until it answers. Staging's Supabase CAPTCHA was already off, so the real widget protected nothing there. Production keeps the real key; to restore staging, copy `deephaus-web`'s value back and redeploy. Phone staging builds' `/captcha` sheet now returns Cloudflare's dummy token, which staging Supabase ignores.

- **Staging:** `dpl_J6i44dea1x7f2eitVCNZomMR84Cf`, a fresh snapshot of `562b7c47` (still the #185 release), aliases `deephaus-staging.vercel.app`. `/login` 200 and the test key is in the served bundle.
- **Production:** unchanged.
- The key is a project setting, so later staging deployments keep it: the #188 release and the Create page test build that followed both still serve it.

Rollback reference: staging `dpl_BpkMhzmPA5hDuziyQmwppYHx8gE5` (same source, real key).

## Web release — December 8, 2026: card runs as Vercel Workflows (whole books past Vercel's self-call limit)

Release source: `62964cfa` on `main` (#189, on top of the `8ae227f6` release). Web only: no migration, no PowerSync change, no environment change, no worker redeploy.

- **What was wrong:** a long card run wrote ~150 s slices and handed each next slice to its own deployment with an HTTP self-call. On Vercel production the 6th chained self-call is refused with HTTP 508 (loop detection), so a whole book stopped about 84% through (the second production book run, earlier today, closed at 330 of 393 sections).
- **Fix:** a card run is now one Vercel Workflow (`workflow` 5.9.0, `apps/web/src/workflows/generation-run.ts`). Each ~150 s slice is a step (`writeGenerationStep`, 2 retries); a step that fails every try closes the job with the cards it has; the next source of a multi-source run is a step of the same run. Vercel queues the steps, so there are no self-calls. `startGenerationRun` writes the run in-process if the workflow cannot be started. The old `/api/internal/generation/continue` and `/run` routes stay only for runs started by older deployments. `next dev --turbopack` (Next 15.5) cannot load the Workflow build plugin, so `pnpm dev:web` writes runs in-process; real workflows run in `next build` and on Vercel.

**Validation:** GitHub `checks` passed on #189; `pnpm test:launch` (83 files, 675 tests); web typecheck; 1,517 web unit tests. Local production build with 5 s slices: 48 sections in 6 write steps, 409 cards, 0 duplicates.

**Staging (branch build `c5b3aa91`, `dpl_9W7Lnqmr3q4uA5VNHH1JiMrkGwMy`):** whole Costanzo book in a fresh deck, one workflow run: ready in 13 min 42 s, 1,040 cards (893 basic, 107 cloze, 40 occlusion), 399 of 400 sections, 0 duplicates, 1,000 + 160 credits settled, no warnings. Eight text sources in one run: 23 steps, all 8 jobs ready, 68 cards. **Staging (release `62964cfa`):** `dpl_Fh34dXS8RQ6ycbN3YBLMznYbRewN`; a two-source run as a workflow, both ready, 10 cards. `/api/health` there is 503 only because the staging workers (run on the Mac) were stopped.

**Production:** `dpl_EQom1qnrEaePAhxPd73MGSZDW5H3`, aliased to `www.deephaus.ai` and `beta.dekki.ai` (`deephaus.ai` redirects to www). `/login` 200; `/api/health` 200 (database, extraction and Anki workers ok). Whole book: in a fresh deck ("Full book on production 3, workflow (Costanzo)"), started 21:06 UTC from the extraction-complete call on this deployment: one workflow run (`wrun_41M9BQP55J0GR1SP730TMHP1DA`), 6 write steps (past the 5th, where the self-call chain was refused) + the next-source step, no retries, ready in 14 min 48 s; 1,037 cards (918 basic, 82 cloze, 37 occlusion), 392 of 393 sections (only section 0, the front matter, has none), 0 duplicate questions; credits settled (1,000 generation; occlusion 148 of 160 reserved). No warnings or errors on the deployment during the run. The release-testing session held its #190 production deploy until the run ended.

Rollback reference: web `dpl_2ArAzMDj35xyfibQsVXfC45yvh9k` (source `8ae227f6`). Runs started on this release keep running on its deployment after a rollback (workflow runs are pinned to the deployment that started them).

## Web release — December 8, 2026: offline page reloads when the connection returns

Release source: `ab806e23` on `main` (#190, plus #187's staging-journeys workflow, e2e and docs changes, which carry no app code; on top of the `62964cfa` release). Web only: no migration, no PowerSync change, no environment change, no worker redeploy.

- **What was wrong:** the offline fallback (`/~offline`), served for pages never downloaded, did not reload when the connection came back, and its "Try again" did nothing. Its `online` listener and button handler lived in a client component, and offline the page's own route chunk fails to load, so they never attached. Found by the nightly staging journeys (`e2e/web/service-worker.spec.ts`).
- **Fix:** `OfflineReconnect` renders a plain button and a small inline script that reloads on `online` and on "Try again", so it works without React. Unit tests in `apps/web/src/components/__tests__/offline-reconnect.test.tsx`.

**Validation:** GitHub `checks` passed on #190; web typecheck; `service-worker.spec.ts` (both tests) in Chrome against a local production build.

**Staging:** `dpl_9oGDa38NUkWGi8HSjBniw1FBmx7c`, aliased to `deephaus-staging.vercel.app`. Both inline pieces in the `/~offline` HTML. In Chrome: open an uncached page offline, then reconnect; the page reloads (the previous staging build, `dpl_Fh34dXS8…`, stayed on the offline screen).

**Production:** `dpl_GXfsgcLq2zrXJyLn4CPWe5X8bXUP`, aliased to `www.deephaus.ai` and `beta.dekki.ai` (`deephaus.ai` redirects to www). `/login` 200 and serves the release id; `/api/health` 200 (database, extraction and Anki workers ok); the same offline-then-reconnect check reloads the page. Deployed after the Create page development session's production book run for #189 ended (21:22 UTC).

**Known issue, not fixed by this release:** on hosted builds the uncached page offline shows "This screen could not load" rather than "You're offline". Chunk requests carry Vercel's `?dpl=<deployment>` query; the service worker precaches `/_next/static/chunks/app/~offline/page-*.js` without it and only ignores `utm_*` and `fbclid` when matching, so the page's chunk misses the precache, hydration fails, and the root error boundary replaces the page. Reconnecting still reloads it (the inline script's listener survives). Local production builds have no `?dpl=`, so the spec passes there. Fix: add `/^dpl$/` to Serwist's `precacheOptions.ignoreURLParametersMatching` in `sw.ts`. Until then the nightly staging service-worker test fails on its "You're offline" check.

**Not tested:** a signed-in production session.

Rollback reference: web `dpl_EQom1qnrEaePAhxPd73MGSZDW5H3` (source `62964cfa`, #189). Workflow runs stay pinned to the deployment that started them.

## Web release — December 8, 2026: offline page loads on hosted builds (Vercel `?dpl=` precache miss)

Release source: `515ac2c5` on `main` (#191, on top of the `ab806e23` release). Web only: no migration, no PowerSync change, no environment change, no worker redeploy.

- **What was wrong:** on hosted builds, a page never opened online showed "This screen could not load" offline instead of "You're offline" (the known issue in the #190 record). Vercel's skew protection adds `?dpl=<deployment id>` to every `/_next/static` request; the precache lists those files without it, and Serwist only ignores `utm_*` and `fbclid` when matching. So no script was ever served from the precache on Vercel, the fallback's own chunk failed to load offline (`ChunkLoadError`), and the root error boundary replaced the page.
- **Fix:** `precacheOptions.ignoreURLParametersMatching` is `[/^utm_/, /^fbclid$/, /^dpl$/]` (`apps/web/src/app/sw-precache.ts`). The files are content-hashed, so the deployment id never changes what they hold. Unit tests run Serwist's own `PrecacheRoute` lookup.

**Validation:** GitHub `checks` passed on #191; web typecheck. Branch test build on staging first (`c814f3bd`, `dpl_DyvB6h3iZzYZu8giKgNtV9NCDT2g`): `service-worker.spec.ts` 2/2 in Chrome through the deployment URL and the alias.

**Staging:** `dpl_6zfY1U7MRBY1tmTdMMsGZBbseZJc`, aliased to `deephaus-staging.vercel.app`. `/login` 200 and serves the release id; `dpl` is in the served `sw.js`; `service-worker.spec.ts` 2/2; offline, an uncached page shows "You're offline" and reloads on reconnect. `/api/health` 503 only because the staging workers (run on the Mac) were stopped.

**Production:** `dpl_3bJtg2r28tnJ9XUT8n2CQXzn8VYk`, aliased to `www.deephaus.ai` and `beta.dekki.ai` (`deephaus.ai` redirects to www). `/login` 200 and serves the release id; `/api/health` 200 (database, extraction and Anki workers ok); `service-worker.spec.ts` 2/2 against `www.deephaus.ai`; the same offline-then-reconnect check shows "You're offline" and reloads.

**Not tested:** a signed-in production session offline.

Rollback reference: web `dpl_GXfsgcLq2zrXJyLn4CPWe5X8bXUP` (source `ab806e23`, #190).

## Web release — December 8, 2026: admin access and verified Community decks

Release source: `2dd38122` on `main` (#192, on top of the `515ac2c5` release). Migration `20261231120000_admin_roles` applied to staging, then to production before the production deploy. No PowerSync change, no environment change, no worker redeploy. The phone badge needs a new phone build.

- **Admin role:** `staff_roles` (RLS on, no policies, service role only) and `is_admin()`. Roles are granted by SQL only; the founder account holds one on staging and production.
- **Admin routes** (`/api/admin/*`): 404 for non-admins, an authenticator code (aal2) for admins. Every action is written to `admin_actions` before it runs; if the write fails, the action doesn't run.
- **`/admin` (web):**
  - Accounts: search, and deletion through the existing deletion pipeline, confirmed by typing the email.
  - Community decks: Verify and Remove from Community.
  - Log of admin actions.
- **Verified decks:** `deck_publications.verified_at` and `verified_by`, guarded by a trigger so publishers can't set them; Verified badge on web and phone Community.

**Validation:**
- GitHub `checks` passed on #192.
- `pnpm test:launch` 153/153 (the PGlite `auth.users` stand-in gained `last_sign_in_at`).
- Typecheck, `typecheck:e2e`, eslint and web vitest 1534/1534.
- Migration first tested in a rolled-back staging transaction.
- Function bodies on production match staging (`md5(prosrc)` for `is_admin`, `guard_deck_verification` and `admin_search_users`).

**Staging:** `dpl_DRrR1QF8uxtV6pBEoagDqv6Tnso2`, aliased to `deephaus-staging.vercel.app`.
- `/login` 200 and serves the release id.
- Admin APIs: 401 signed out, 404 for the signed-in test account (including `DELETE /api/admin/users/:id`).
- Local dev against staging: an admin gets the authenticator set-up step.

**Production:** `dpl_9osg3J1gxbTPec65k3Q5HZhe2p9h`, aliased to `www.deephaus.ai` and `beta.dekki.ai`.
- `/login` 200 and serves the release id; `/api/health` 200.
- Admin APIs 401 signed out; `/admin` redirects to `/login`.
- No 5xx on the new deployment in its first minutes.

**Not tested:** the admin screens past the authenticator step, and the Verified badge rendering. Both need the founder's own authenticator, which wasn't enrolled during the release.

Rollback reference: web `dpl_3bJtg2r28tnJ9XUT8n2CQXzn8VYk` (source `515ac2c5`, #191). The migration is additive; the old build ignores the new tables and columns.

## Web release — December 9, 2026: Admin user details and filters, one Create loading skeleton

Release source: `8a0664d6` on `main` (#194, on top of the `2dd38122` release). Migration `20270102120000_admin_list_users` applied to staging, then to production before the production deploy. No PowerSync change, no environment change, no worker redeploy, no phone change.

- **Admin users:** filters (plan, subscription, activity, join date, type), sorting and paging through `admin_list_users` (service role only). It returns the plan in effect now, so lapsed subscriptions no longer show as paid.
- **User details:** `/api/admin/users/:id` and `/api/admin/users/:id/stats` (the same loader as the person's own Insights page; counts and deck names, never card content). Both need the admin role and an authenticator code.
- **Admin design:** Users, Community decks and Log on the shared workbench list, side panel and filters.
- **Create:** one loading skeleton that matches the current columns, replacing the old start-screen one; the left pane waits for a deck's sources instead of flashing an empty chat.

**Validation:**
- GitHub `checks` passed on #194.
- `pnpm test:launch` 154/154 and 675/675; typecheck, `typecheck:e2e`, eslint; web vitest 1541/1541.
- Local dev against staging, signed in as an admin: every tab, filter totals compared with the database, dark mode, a narrow window.
- `md5(prosrc)` of `admin_list_users` matches on staging and production.

**Staging (branch build `e284c098`, same files as the merge):** `dpl_4ASEcKu2tDwX2FWm5kEWJZH5zNSc`, aliased to `deephaus-staging.vercel.app`.
- `/login` 200 and serves the release id; `/api/health` 503 only because staging has no workers (as before).
- Admin APIs: 401 signed out, 404 for the signed-in test account; `/admin` 404 for it.
- `/create` signed in: one skeleton, then the page, with the columns and composer in the same place.

**Production:** `dpl_8Xeu7XE9hCwAd2g6H38w7A29YgrW`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok.
- Admin APIs, including the new details and statistics routes, 401 signed out; `/admin` redirects to `/login`.
- `admin_list_users` returns every account in about 10 ms.

**Not tested:** the Admin screens signed in on production, and an actual account deletion, deck verification or deck removal from the new screens.

Rollback reference: web `dpl_9osg3J1gxbTPec65k3Q5HZhe2p9h` (source `2dd38122`, #192). The migration only adds a function the old build doesn't call.

## Web release — December 9, 2026: 5,000-card runs, Continue, accurate time left

Release source: `0fef2e7c` on `main` (#193, on top of the `8a0664d6` release). Migrations `20270101120000_generation_job_unfinished_chunks` and `20270103120000_generation_job_section_progress` applied to staging, then to production before the production deploy; job updates name their columns. No PowerSync change, no environment change. The phone part needs a new build.

- **Large runs:** up to 5,000 cards a run. A run starts with whatever usage is left, stops when its cards reach it, and keeps every card.
- **Continue:** a run that ended short (stopped, at the usage limit, cut off) can be continued over just the sections it left.
- **Time left:** one estimator for web and phone (`packages/shared/src/task-eta.ts`), from sections written out of sections total. Steps with nothing to measure show no estimate.

**Validation:**
- GitHub `checks` passed on #193 (`bbb27407`, same files as the merge).
- `pnpm test:launch` 154/154 and 696/696; web vitest 1556/1556; extraction worker 27/27; web, phone and worker typecheck.
- Whole textbook on hosted staging (earlier build `0bc103e6`) as three runs: stopped at the usage limit, stopped by hand, continued to the end. 2,665 cards, no section written twice, no duplicate questions.

**Staging:** `dpl_6o2w7srwBJ3zeb6ur5YyewyJapeM`, aliased to `deephaus-staging.vercel.app`.
- `/login` 200 and serves the release id; `/api/health` reports both workers down because staging has none running.
- A stopped 32-section run continued from the Create page: 165 cards in 68 seconds, 32 of 32 sections, charged 165. The time left shown was off by 24% on average, mostly too long by 5 to 15 seconds.

**Production:** `dpl_CkwzZJkZkTDm4F4tHfvx1kP4PACx`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok.
- `/api/generate` (continue) and `/api/jobs/:id` answer 401 signed out; no errors logged in the first minutes.

**Extraction worker:** `srv-d9eomddaeets73bkpk0g` deployed `cfd5349a` → `d3691769` (this release plus its record; `dep-dcculfs0916s73bcso8g`, live in 1m 56s). No job was waiting or running. It logged ready and polling, and `/api/health` reports it ok. Reading scanned pages now starts with whatever usage is left.

**Not tested:** a card run or a PDF on production, the phone screens, and live estimates for PDF reading, Anki import and export.

Rollback reference: web `dpl_8Xeu7XE9hCwAd2g6H38w7A29YgrW` (source `8a0664d6`, #194); extraction worker source `cfd5349a`. Both migrations only add nullable columns the old build ignores.

## Web release — December 9, 2026: image editor on the shared editing sheet

Release source: `2a2d7574` on `main` (#196, on top of the `0fef2e7c` release). Web only: no migration, no PowerSync change, no environment change, no worker redeploy. Card fields in the phone app pick up the new picture outline and handles in the next build.

- **Image editor:** crop (free or a fixed shape), turn, flip, undo/redo, zoom and reset for pictures in cards and sources, replacing the crop dialog. It shares its sheet and zoom with the image occlusion editor.
- **Selected picture:** menu, outline and handles restyled to match the document viewer.
- **Fixes:** edited photos stay JPEG and under the upload limit; a picture just added to a card shows its menu; the outline is no longer clipped in long sources; Escape in a menu closes only the menu.

**Validation:**
- GitHub `checks` passed on #196 (`21b75b1f`; the merge adds only a change to this document).
- `pnpm test:launch` 154/154 and 696/696; web vitest 1573/1573; rich-text 120/120; web and e2e typecheck; eslint 0 errors.

**Staging (branch build `21b75b1f`, same web files as the merge):** `dpl_GmxEBW3biymKj6UWZ7ufJhuYz5n1`, aliased to `deephaus-staging.vercel.app`.
- `/login` 200 and serves the release id.
- Signed in: turned and saved a picture in a source and one in a card (1280 × 720 → 720 × 1280), then restored both. No page errors.
- `/api/browse/cards` answered 500 twice in one page load on the test account with a very large deck, while `/api/browse/filters` logged a database statement timeout. Later requests answered in about a second. This release doesn't change those routes.

**Production:** `dpl_86MiapqSD8bJxjUXAZeWKjSgka7q`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok.
- `/create` and `/cards` redirect to `/login` signed out; the first 63 requests all answered 200.

**Not tested:** the editor signed in on production, an animated GIF in the running app, and the phone card fields.

Rollback reference: web `dpl_CkwzZJkZkTDm4F4tHfvx1kP4PACx` (source `0fef2e7c`, #193).

## Database release — December 9, 2026: accounts that generated cards can be deleted

Release source: `d4f69116` on `main` (#195). Migration `20270105120000_account_deletion_clears_credit_links` applied to staging, then to production. No web deploy, worker, PowerSync or environment change.

- **Before:** deleting an account with a paid generation or extraction job failed with `GENERATION_JOB_OWNER_MISSING` (or the extraction equivalent), and the request was retried without end.
- **Now:** the two billing guards let a job's credit link be cleared once its credit record is gone. Everything else they refuse is unchanged.

**Validation:**
- GitHub `checks` passed on #195 (`107fa957`).
- `pnpm test:launch` 163/163 and 696/696; web vitest 1556/1556; extraction worker 27/27; web typecheck.
- The new tests delete an account in the order the migrations create and in all six orders of the deck, credit and source cascades.

**Staging:** through `DELETE /api/account`, an account got stuck before the migration and finished on its next retry after it; a second was deleted at the first try. Both were throwaway accounts.

**Production:** applied 2026-12-10 00:12 UTC, with no account deletion requests waiting.
- Beforehand the two functions matched the repo apart from comments and spacing; afterwards they match it exactly, with the same owner-only access and both triggers enabled.
- `/login` 200; `/api/health` 200 with the database and both workers ok.

**Not tested:** deleting an account on production.

Rollback: reapply both functions from `20260722045511_billing_credit_followup_hardening.sql`.

## Web release — December 9, 2026: faster loading on web, desktop and phone

Release source: `de3d21d5` on `main` (#198, on top of the `2a2d7574` release and the #195 database release). No migration, no PowerSync change, no environment change, no worker redeploy. The desktop changes ship with the next desktop version and the phone changes with the next phone build.

- **Less code per page:** the card editor and maths renderer no longer load on pages that show no cards. Shared JavaScript 191 → 107 kB; Home 683 → 315 kB; Decks, Cards and Study about 160 kB smaller each; sign-in 299 → 183 kB.
- **Analytics after the page:** PostHog loads once the page has finished loading. Events captured before then keep their original time. A visitor who leaves before it loads is not counted.
- **Last answers:** Home, Decks, Create recents, Exams and the heatmap show the account's last answer from the browser straight away, then fresh data. Kept per account and cleared on sign-out.
- **Fewer waits:** online reads ask the server and the local database together; middleware verifies the session token locally; signed-in visitors go from `/` to Home in one redirect; Study asks for the first deck's cards while the exam list loads.
- **Fonts and icons** are served from the site itself rather than Google Fonts and jsDelivr.
- **Desktop:** the window shows at once, update checks and crash reporting start after launch, and closing the window on macOS hides it.
- **Phone:** opens on the saved sign-in without waiting for the token to renew; Home, Decks and Exams open on their last data.

**Validation:**
- GitHub `checks` passed on #198 (`05083199`).
- `pnpm test:launch` passed (vitest 704/704); web vitest 1585/1585; phone 398/398; desktop 10/10; rich-text 120/120; `pnpm typecheck`; e2e typecheck; eslint 0 errors.
- Local production build in a browser, with a placeholder analytics key and analytics calls answered locally: page view and identity sent about 50 ms after load.

**Staging:** `dpl_GE8UemqTZND1Wkuxb9gGwkq72LQ5`, aliased to `deephaus-staging.vercel.app`.
- `/login` serves the release id.
- Signed in: `/` → `/dashboard` in one redirect; Inter, Newsreader and the icon font load from the site and no other host is contacted; last answers are written and Home shows content 350 ms into a reload, before its data request answers; Decks, Exams, Cards, Insights, Create, Community and Study render with no page errors and no 5xx; Home opens offline.
- Signed out: `/dashboard` → `/login`; landing and sign-in pages render.
- Staging has no analytics key, so analytics start-up was not exercised there.

**Production:** `dpl_HMoBQa721S7Br4iridjEwKjvHxxF`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200; icon font and service worker 200.
- Signed out: `/`, `/login` and `/pricing` render with the site's own fonts; `/dashboard` → `/login`; `/api/decks` 401.
- Analytics start after load and send the page view (calls answered in the test browser, so nothing was added to the project).
- The first 100 requests all answered 200.

**Not tested:** signed-in pages on production, the desktop app against this release, and the phone changes on a device.

Rollback reference: web `dpl_86MiapqSD8bJxjUXAZeWKjSgka7q` (source `2a2d7574`, #196).

## December 9, 2026 university verification release

Release source: `e543a8f4` on `main` (#197, on top of the `de3d21d5` release). One migration, `20270104120000_canonical_university_domains.sql`. No PowerSync change, no environment change, no worker redeploy. The phone changes ship with the next phone build.

- **School email list loads on Vercel:** the `jbs-swot-email` package was bundled, so it looked for its data at the build machine's path and carried on with an empty list. It is now in `serverExternalPackages`, and verification stops with an error if the list is empty.
- **Who is accepted:** every university in the bundled registry, including those the list marks as abused, as before this release. Alumni and forwarding addresses are now refused, and schools known only to the list are now accepted.
- **One domain per university:** students and staff on different email domains of the same university now share its decks. The migration moves existing rows to the same domain.
- **Clearer steps:** refused addresses say why, and codes are limited to ten per person per day.

**Validation:**
- GitHub `checks` passed on #197 (`44f10b13`); the merge commit differs from it only in this file.
- `pnpm test:launch` passed (vitest 704/704); web vitest 1601/1601; web, phone and e2e typechecks.
- The whole flow, including Remove, ran locally on web and in the iOS simulator with a stand-in mail server, before the final change to which universities are accepted.

**Staging:** `dpl_86aT2jfCaKrKXs7XSeSbBCogQabR` (source `44f10b13`), aliased to `deephaus-staging.vercel.app`. Migration applied.
- Signed in: personal, alumni and unknown addresses are refused with their reasons; registered universities pass the lookup and stop at "not available", because staging has no email settings. No list loading errors in the logs.

**Production:** `dpl_GFRjUFmPBPX8CsMBtdry11iXBxKY`, aliased to `www.deephaus.ai`. Migration applied straight after the deploy.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/` and `/pricing` 200.
- Signed out: the verification routes answer 401; `/settings/university` and `/dashboard` redirect.

**Not tested:** sending a real code by email, signed-in verification on production, and the phone changes on a device.

Rollback reference: web `dpl_HMoBQa721S7Br4iridjEwKjvHxxF` (source `de3d21d5`, #198). The migration can stay in place, but the older code stores the old domains again, so run it again after going forward.

## December 9, 2026 chemistry cards release

Release source: `2452b8d1` on `main` (#199, on top of the `e543a8f4` release). No migration, no PowerSync change, no environment change, no worker redeploy. The phone's formula blanks ship with the next phone build; drawn structures are ordinary card images and need no build.

- **Chemistry rules:** chemistry material gets its own card rules (formulas in mhchem, one unknown per card), with more for organic chemistry. Formulas a model garbled are repaired in cards and in Hint and Explain.
- **Drawn structures:** organic cards can show skeletal structures and reaction schemes, drawn on the server with `openchemlib` when cards are saved and stored in `card-media`. `openchemlib` is in `serverExternalPackages`.
- **More cards for dense notes:** sections that are mostly lists, tables or one-line facts get up to three times the usual cards for their Detail level. Usage is charged per card, so these runs use more of the limit.

**Validation:**
- GitHub `checks` passed on #199 (`9e4aae4e`); the merge commit differs from it only in this file.
- `pnpm test:launch` passed (vitest 744/744); web vitest 1619/1619; web, llm, shared and phone typechecks.

**Staging:** `dpl_EC1pWTZ8SVpiWndntkr2AK6ic1wF` (source `9e4aae4e`), aliased to `deephaus-staging.vercel.app`.
- Signed in, a High quality run on a reaction sheet finished in 41 seconds with 18 cards, 2 of them with drawings. The Create agent added 3 cards, all with drawings.
- All 10 pictures loaded and were checked by eye; no structure markers were left in the card text.

**Production:** `dpl_9tuq5bYgF1i16bfKSSNsPpNAJhfL`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/` and `/pricing` 200.
- Signed out: `/dashboard` redirects and `/api/generate/text` answers 401. The first 100 requests all answered 200.

**Not tested:** a signed-in card run on production, and the phone changes on a device.

Rollback reference: web `dpl_GFRjUFmPBPX8CsMBtdry11iXBxKY` (source `e543a8f4`, #197). Cards already made with drawings keep working after a rollback.

## December 9, 2026 phone launch fixes release

Release source: `672b66a9` on `main` (#200, on top of the `2452b8d1` release). Phone only: the web deploys carry no web change and keep the hosted release in step with `main`. No migration, no PowerSync change, no environment change, no worker redeploy. The fixes reach phones with the next phone build.

- **Fewer requests at launch:** Home and its composer share one request when they ask for the stats, decks or exams at the same moment. A cold launch sends two stats and two deck requests instead of four each.
- **No reload for the same person:** Home loads again when the account changes, not when its session is renewed.
- **No false "Offline" label:** with a network, the sync label waits four seconds for sync to connect before it says Offline.

**Validation:**
- GitHub `checks` passed on #200 (`6592681c`).
- On #200 merged with `3dcfc2cd` (the same tree as the merge commit): `pnpm test:launch` passed (vitest 750/750); phone vitest 413/413; phone typecheck.
- iOS simulator with the staging test account, before #199 was merged in: cold launch, sign-out and sign-in.

**Staging:** `dpl_3r8bKVTRJm2m4qw8BnxYM1zNjfMP`, aliased to `deephaus-staging.vercel.app`.
- Serves the release id. Signed in, Home and seven other pages loaded with no server errors, and Home opened offline. `/api/health` 503 because the staging workers are off; the database is ok.

**Production:** `dpl_DqxuYToW5HR3N1jHAXqaZR8iV54G`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/` and `/pricing` 200.
- Signed out: `/dashboard` redirects and `/api/decks` answers 401. The 100 requests sampled all answered 200.

**Not tested:** the fixes on a real iPhone, and the sync label with the network off.

Rollback reference: web `dpl_9tuq5bYgF1i16bfKSSNsPpNAJhfL` (source `2452b8d1`, #199).

## December 9, 2026 onboarding release

Release source: `0928d1c2` on `main` (#201, on top of the `672b66a9` release). No migration, no PowerSync change, no environment change, no worker redeploy. The phone's new setup screens ship with the next phone build.

- **Shorter setup:** new accounts answer two questions (what they are studying for, with an exam date, and minutes a day) and go straight to Home.
- **Home takes what Create takes:** a typed topic, pasted notes, links and files.
- **Product tour:** shown once on the first visit to Home; replay it from the account menu.
- **First session:** a new account's first 5 reviews come with grading help, then a plan for the coming days, with the exam date carried into the exam form and an offer of a daily reminder.

**Validation:**
- GitHub `checks` passed on #201 (`c1a22975`, the same tree as the merge commit).
- `pnpm test:launch` passed (vitest 759/759); web and phone typechecks.

**Staging:** `dpl_DGZjhxbiELadPJ52aJvokRuwe8XF` (source `c1a22975`), aliased to `deephaus-staging.vercel.app`. Two new accounts, since deleted:
- Setup, tour, "Make 8 cards on the Krebs cycle" typed on Home, 8 cards, 5 saved reviews, the plan and the prefilled exam form.
- "photosynthesis" on its own gave 15 cards; Keep going carried on with the deck.
- A one-page PDF added on Home gave 8 cards, with the extraction worker run locally with `--hosted` because the staging workers are off.

**Production:** `dpl_EM3PeEdn136v7VvcmT74B2eAgW1y`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/` and `/pricing` 200.
- Signed out: `/dashboard` and `/onboarding` redirect and `/api/decks` answers 401.
- Signed in with an existing account: no tour, and a topic typed on Home gave the 5 cards asked for.

**Not tested:** setup with a new account on production, turning on the daily reminder from the plan, and the phone screens on a device.

Rollback reference: web `dpl_DqxuYToW5HR3N1jHAXqaZR8iV54G` (source `672b66a9`, #200).

## December 10, 2026 feedback release

Release source: `d4a27537` on `main` (#202, on top of the `0928d1c2` release). Migration `20270106120000_feedback` was applied to staging, then to production before the deploy. No PowerSync change, no environment change, no worker redeploy. The phone's Feedback screens ship with the next phone build.

- **Feedback:** people report bugs, request features and share feedback with up to 3 screenshots, and follow the status and replies. What they send is private to them and the team.
- **Ideas:** requests an admin has published, which everyone can vote on.
- **Admin:** Feedback and Ideas in `/admin`; every action is in the admin log.
- **Slack alerts are off** until `FEEDBACK_SLACK_WEBHOOK_URL` is set on the project.

**Validation:**
- GitHub `checks` passed on #202 (`5c7f9962`, the same tree as the merge commit).
- `pnpm test:launch`, web vitest 1673/1673, phone vitest 426/426, web and phone typechecks.

**Staging:** `dpl_TkFmAR6vHkD4WPSA7Nscpkcs2N1q` (source `5c7f9962`), aliased to `deephaus-staging.vercel.app`. Throwaway accounts, since deleted:
- Sending with screenshots, a repeated send, a file that isn't a picture, voting, replies, publishing, the inbox, and account deletion removing reports and screenshots. The admin routes ran in-process against the staging database.
- In a browser: a report with a screenshot, sent and opened again.

**Production:** `dpl_7RJwLJshYykBAToH6kxHHxNT1iUE`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/`, `/pricing` and `/support` 200.
- Signed out: `/feedback` and `/admin` redirect, and the feedback routes answer 401.
- Signed in: the Feedback page and both of its lists load, and the admin route asks for an authenticator code.
- No server errors in the 100 requests sampled.

**Not tested:** sending a report on production, the admin screens behind a real authenticator code, a Slack post, and the phone screens on a device.

Rollback reference: web `dpl_EM3PeEdn136v7VvcmT74B2eAgW1y` (source `0928d1c2`, #201). The migration can stay in place.

## December 10, 2026 feedback email release

Release source: `74127751` on `main` (#203, on top of the `d4a27537` release). No migration, no PowerSync change, no environment change, no worker redeploy. The phone form's note ships with the next phone build.

- **Admin:** "Email them" on each report opens a draft to the sender with their message quoted, and a note appears for Apple private relay addresses.
- **Slack alerts** include the sender's account email. They are still off until `FEEDBACK_SLACK_WEBHOOK_URL` is set.
- **Feedback form** says we receive the account email and may email about the report.
- **Privacy policy**, effective December 10, 2026: covers feedback, screenshots, votes, emails and Slack, and no longer describes own-plan generation in the desktop app.

**Validation:**
- GitHub `checks` passed on #203 (`7f75209c`, the same tree as the merge commit).
- `pnpm test:launch` 763/763, web vitest 1677/1677, phone vitest, web and phone typechecks.
- The admin panel in a local browser, with stand-in reports.

**Staging:** `dpl_5Q7jkitRZXZxHYxJ88JKPYVAAgUi` (source `7f75209c`), aliased to `deephaus-staging.vercel.app`. A throwaway account, since deleted, saw the new note and sent a report with a screenshot. `/privacy` shows the new text. `/api/health` 503 because the staging workers are off; the database is ok.

**Production:** `dpl_2ZjtySMqjy5H8MGZ2iZ4x3AdGCL8`, aliased to `www.deephaus.ai`.
- `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/`, `/pricing` and `/support` 200; `/privacy` shows the new text.
- Signed out: `/feedback` and `/admin` redirect, and the feedback routes answer 401.
- No server errors in the 95 requests sampled.

**Not tested:** the button behind a real authenticator code or in a real mail app, a Slack post, and the phone form's note on a device.

Rollback reference: web `dpl_7RJwLJshYykBAToH6kxHHxNT1iUE` (source `d4a27537`, #202). It brings back the earlier privacy policy.

## December 10, 2026 home page desktop card release

Release source: `103d1f2a` on `main` (#205, on top of the `74127751` release). Text only: the home page's desktop card no longer says you can generate cards with your own Claude or ChatGPT plan, which was removed on December 7. No migration, environment change or worker redeploy.

**Validation:** GitHub `checks` passed on #205 (`b8fd1750`, the same tree as the merge commit); `pnpm test:launch` 763/763; web typecheck.

**Staging:** `dpl_BfAcyoyjkauQ9mZpEFmSRK8eACwW` (source `b8fd1750`). The home page shows the new text; `/login` 200.

**Production:** `dpl_GQFujMnYXLC5iGFEyHrGtWt6hVNC`, aliased to `www.deephaus.ai`. The home page shows the new text; `/login` 200 and serves the release id; `/api/health` 200 with both workers ok; `/pricing`, `/privacy` and `/download` 200.

Rollback reference: web `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY` (source `74127751`, #203, redeployed on December 10 with a new `RESEND_API_KEY`). Don't roll back to an earlier deployment: those hold an invalid key, so university emails fail.

## December 10, 2026 university email release

Release source: `fe2bd715` on `main` (#204, on top of the `103d1f2a` release). Migration `20270107120000_refund_api_rate_limit` was applied to staging (`20261210070051`) and production (`20261210071258`) before each deploy. No PowerSync change or worker redeploy.

- **Cause:** Resend refused the production `RESEND_API_KEY`, so no university code could be sent. The key was replaced and production redeployed at 06:37 UTC, before this release. A real code then arrived and was accepted.
- **Reporting:** failed emails and missing email settings now go to PostHog.
- **Message:** a failed email is described as our problem, not the address.
- **Daily limit:** a code that never went out is given back.
- **Staging** has its own `RESEND_API_KEY` and `UNIVERSITY_VERIFICATION_FROM_EMAIL` for the first time.

**Validation:**
- GitHub `checks` passed on #204 (`fbab4ed9`). The merge adds only the home page text from #205.
- `pnpm test:launch` (169 node tests, 763 vitest), web vitest 1681/1681, web typecheck.
- A local server with a refused Resend key showed the new message and reported one error, to a local recorder.

**Staging:** `dpl_HvCS1WrKtPy8MfxaovU6kZqSCyHo` (source `fe2bd715`). Signed in, the verification state loads, and personal and alumni addresses are refused. In the database, a refunded use can be taken again and only the service role can run the function.

**Production:** `dpl_5ujpqxKvEhxgGi4MLgSq39VKzWZa`, aliased to `www.deephaus.ai`. `/`, `/login` and `/sw.js` 200; `/api/health` 200 with both workers ok; the send route answers 401 signed out; no server errors logged.

**Not tested:** a real code from staging, a real code from production since this deploy, and a failed email reaching PostHog or Slack from a hosted site.

Rollback reference: web `dpl_GQFujMnYXLC5iGFEyHrGtWt6hVNC` (source `103d1f2a`, #205). The migration can stay in place. Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold the invalid key.

## December 10, 2026 medical cards and Extra high detail release

Release source: `4e19ace5` on `main` (#206, on top of the `fe2bd715` release). No migration, PowerSync change or worker redeploy.

- **Medical cards:** medical and health-sciences material is detected and written with its own rules, at 1.5 times the usual card rate.
- **Exam and Region:** two new card settings on the web, unset by default. They only affect medical material.
- **Extra high detail:** a fourth Detail level for every subject, 40 cards per 1,000 words or 60 for medical text and rows of facts. It is saved as High plus `extraDetail: true`, so older apps open the deck as High.

**Validation:**
- GitHub `checks` passed on #206 (`10762994`), which already had `14d01c8b` merged in.
- Locally on the same commit: `pnpm typecheck`, `pnpm test:launch` (169 node tests, 787 vitest), web vitest 1685/1685, the desktop, extraction worker and local database tests, web lint and a production web build.

**Staging:** `dpl_HWopjQqF6ikP9DTpG5WWG7QrdLUV` (source `4e19ace5`). The public pages answer 200 and serve the release id. Signed in with the test account, one medical passage made 18 cards in 43 seconds at High and 37 in 82 seconds at Extra high, at Medium quality. Extra high, Exam and Region save to a deck. The test decks were deleted.

**Production:** `dpl_Dtm9PCyfkxQMSWDm7p4vkvNX1Epq`, aliased to `www.deephaus.ai`. `/`, `/login`, `/pricing`, `/privacy`, `/download` and `/sw.js` 200; the release id is served; `/api/health` 200 with both workers ok; the generate route answers 401 signed out.

**Not tested:** a signed-in card run on production, and the phone's Detail menu on a device. The phone part needs a new build; the phone has no Exam or Region settings yet.

Rollback reference: web `dpl_5ujpqxKvEhxgGi4MLgSq39VKzWZa` (source `fe2bd715`, #204). After a rollback, decks saved at Extra high are read as High. Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 10, 2026 web, desktop and phone bug fix release

Release source: `e594547e` on `main` (#207, on top of the `4e19ace5` release). No migration or PowerSync change. The Render Anki worker was redeployed; the extraction worker uses none of the changed packages.

- **Cards and text:** opening a card no longer rewrites it, text between `<` and `>` is kept, and Anki imports keep superscripts and a numbered list's starting number.
- **Making cards:** deleting a source stops a run still writing from it, runs no longer stay pending with usage on hold, and chat history is not overwritten when it fails to load.
- **Study and offline:** keys no longer grade the card behind a dialog, and "Select all" on one source while offline no longer selects the whole deck.
- **Sign-in:** signing in returns to the page that was asked for.

**Validation:**
- GitHub `checks` passed on #207 (`73150b9f`), which already had `4e19ace5` merged in. The merge adds only the #206 release record.
- Locally on the same commit: type checks, web lint, `pnpm test:launch` (813 vitest, plus the node tests), web vitest 1775/1775, phone 437/437 and the local database tests. The desktop and extraction worker tests ran on `eb2ac304`, before #206 was merged in.

**Staging:** `dpl_CaSeTizjgrRC5TBbcxzqMzZsi2k2` (source `73150b9f`, same code). Signed in with the test account: a card with `<` and `>` saved exactly, a review was accepted, a card run finished with 6 cards in 19 seconds, deleting a source mid-run stopped that run, and the Create assistant wrote the two cards it was asked for. Thirteen pages loaded with no server errors, and Home opened offline. The test decks were deleted.

**Production:** `dpl_9vS3C5bJG2sa5vpdDHZ1oNXi1zr4`, aliased to `www.deephaus.ai`. The public pages and `/sw.js` 200; the release id is served; a signed-out `/cards` link goes to sign-in and keeps its address; no server errors in the first requests.

**Anki worker:** `dep-dcddgb9ksfps73a7rsr0` (source `e594547e`, was `cfd5349a`). No import or export was running. Live after 1m 52s, and `/api/health` is 200 with both workers ok.

**Not tested:** signed-in use of production, and an Anki import through the redeployed worker.

**Still to release:** the desktop shell fixes need a new desktop release, and the phone fixes need a new native build (one is a native Reanimated setting).

Rollback reference: web `dpl_Dtm9PCyfkxQMSWDm7p4vkvNX1Epq` (source `4e19ace5`, #206); Anki worker `cfd5349a`. Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 10, 2026 new card order release

Release source: `91d78f40` on `main` (#208, on top of the `e594547e` release). One migration, a PowerSync change and an Anki worker redeploy. The extraction worker was not redeployed.

- **Study first / Study last:** unstudied cards can be moved to the front or back of their deck's new cards, with undo and a way to study them all that day.
- **Add new cards:** cards made from now on join after the unstudied cards already in the deck. A study setting, with a per-deck override, puts them first as before. Cards already in a deck keep their place.
- **Anki imports** keep the order new cards had in Anki.

**Migration:** `20270108120000_new_card_order`, on staging and then production (`20261210181802`) before the web deploy. It adds one column and two functions. The production functions were checked against staging's in the same transaction, and signed-out users can't run them.

**Validation:**
- GitHub `checks` passed on #208 (`4cb0c889`). The merge adds nothing to it.
- Locally on the same commit: type checks, web lint, `pnpm test:launch` (176 node tests, 818 vitest), web vitest 1782/1782, phone 437/437, and the local database, extraction worker and Anki import tests.

**Staging:** `dpl_7BurctPFFpaAnEDwkqNbbGWKFFit` (source `4cb0c889`, same code). Signed in with the test account: moving cards first and last, the study order after a move, undo, a studied card staying put, and the saved setting all worked, and a card run's batch joined after the card already waiting. Thirteen pages loaded with no server errors, and Home opened offline. The test decks were deleted. `/api/health` is 503 there because neither worker was running for staging.

**Production:** `dpl_2X5y6acXjpoHf3Rc6MH1oo4vh53U`, aliased to `www.deephaus.ai`. The public pages and `/sw.js` 200; the release id is served; `/api/health` 200 with both workers ok; the move route answers 401 signed out; the last 100 requests were all 200.

**PowerSync:** `new_card_placement` added to the synced study settings. Staging v8 `3396`, production v9 `b51d`; both match `powersync/sync-streams.yaml`.

**Anki worker:** `dep-dcderu8n74is738tisbg` (source `91d78f40`, was `e594547e`). No import or export was running. Live after 1m 7s.

**Not tested:** signed-in use of production, an Anki import through the redeployed worker, and the phone screens in a simulator or on a device. The phone part needs a new build.

Rollback reference: web `dpl_9vS3C5bJG2sa5vpdDHZ1oNXi1zr4` (source `e594547e`, #207); Anki worker `e594547e`. The migration and sync rules can stay in place. Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 11, 2026 codebase cleanup release

Release source: `084e6e25` on `main` (#209, on top of the `91d78f40` release). Web only. No migrations, no PowerSync change, and neither worker was redeployed (nothing they build from changed).

- **Removed unused code:** 20 web and phone files nothing imported, including the old topbar AI assistant popover and the page-context store only it read. The Create page and study screen no longer write to that store.
- **Removed one-off scripts:** six July debug scripts in `apps/web/.imgtest` and `scripts/supabase/apply-pending-20260703.sql`, a copy of July migrations already in `supabase/migrations`.
- **Removed unused packages:** `tiptap-extension-auto-joiner` (web) and `@expo-google-fonts/quicksand` (phone).

**Validation:**
- GitHub `checks` passed on #209 (`0bc7db42`). The merge adds nothing to it.
- Locally on the same tree: type checks (web, phone, desktop, e2e, monitoring), web lint, `pnpm test:launch` (818 vitest), web vitest 1782/1782 and phone 437/437.

**Staging:** `dpl_31Yx9k3ifkCSSywBbcsdEA1xhuJN` (source `084e6e25`). Signed in with the test account: eleven pages loaded, a study card revealed with its four grade buttons, and the Create page opened with its message box, with no server or page errors. The release id is served. `/api/health` is 503 there because neither worker was running for staging.

**Production:** `dpl_6syFjwMCsbc1wXGAYaC4yHSXxGHj`, aliased to `www.deephaus.ai`. The public pages and `/sw.js` 200; the release id is served; `/api/health` 200 with both workers ok; a signed-out `/cards` link goes to sign-in and keeps its address. `vercel logs` returned only one record, so it shows no errors but proves little.

**Not tested:** signed-in use of production. The phone part (one unused font package dropped) rides along with the next native build.

Rollback reference: web `dpl_2X5y6acXjpoHf3Rc6MH1oo4vh53U` (source `91d78f40`, #208). Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 11, 2026 sidebar Recents release

Release source: `034d468b` on `main` (#210, on top of the `084e6e25` release). It also carries #211 (`811876c3`), which removes the unused card assistant-edit route; #211 has no migration and no worker or PowerSync change. One migration; no worker redeploy.

- **Recents order:** every deck worked on in Create is listed, newest request or edit first. Opening a deck or a card no longer moves it.
- **Status dot** on the right: work going on, finished and not opened yet, or failed. Chat replies with no card run now count too.
- **Pins:** pin on hover on web, press and hold on the phone. Pinned decks sit in their own section above Recents.
- **Sidebar:** Pinned and Recents each fold, + starts a new deck, and full-width lines set them apart from the menu and the account row. On web they fade with the menu labels as the sidebar opens and closes. The profile button sits centred in the account row.

**Migration:** `20270109120000_create_recents`, on staging and then production (`20261211225939`) before the web deploy. It adds one table with owner-only row-level security and no grants for signed-out users. The backfill comes from saved conversations, paid card runs and agent turns: 38 rows on production.

**Validation:**
- GitHub `checks` passed on #210 (`d8ddf9ba`, which already had `084e6e25` merged in). The merge adds only #211, which passed its own checks.
- Locally on `d8ddf9ba`: web and phone type checks, `pnpm test:launch` (176 node tests, 818 vitest), web vitest 1797/1797, and phone 437/437.
- On the dev site and the iPhone simulator with staging data:
  - opening decks left the order alone, while a request moved the deck to the top;
  - pin, unpin, and folding Pinned and Recents all worked;
  - the fade on open and close matched the menu labels.

**Staging:** `dpl_FuGRZi5oth8jCGuri9Dpot9cashp` (source `034d468b`). It replaced #211's own staging deploy `dpl_JCt9fX8PF5mq5JzCUBTPKjuRPHyV` (`811876c3`), whose session smoked #211 on both.
- Signed in with the test account: Recents listed 30 decks, and pin and unpin left the order unchanged. Another account's or a missing deck was refused (404).
- The sidebar showed full-width lines and the avatar centred (11 px above and below), with no page or server errors.

**Production:** `dpl_7REZXscL1whaGRncceFZtM382DxU`, aliased to `www.deephaus.ai`.
- `/`, `/login`, `/pricing`, `/privacy`, `/download` and `/sw.js` answer 200, and the release id is served.
- `/api/health` is 200 with both workers ok.
- The Recents and pin routes answer 401 signed out.

**Not tested:** signed-in use of production. The phone part needs a new build.

Rollback reference: web `dpl_6syFjwMCsbc1wXGAYaC4yHSXxGHj` (source `084e6e25`, #209). The table can stay in place. After a rollback, Recents goes back to the conversation's last save and pins are not shown. Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 11, 2026 RevenueCat webhook release

Release source: `17177da3` on `main` (#212, on top of the `034d468b` release). Web only: no migration, no worker or PowerSync change.

**Why:** production had never processed a RevenueCat webhook. The production `REVENUECAT_SECRET_API_KEY` was an API v2 key, and the webhook's subscriber lookup (`GET /v1/subscribers`) only accepts v1 keys. Every delivery returned 503 until RevenueCat gave up after six attempts. Two Stripe Pro deliveries were lost this way: a renewal on Nov 14 and a purchase on Dec 10. The error only reached the Vercel log, never PostHog.

- **Lookup failures name their cause:** missing key, HTTP status, timeout, network error or invalid response. A missing key and 401/403 count as permanent.
- **Permanent failure:** purchases, renewals, cancellations, expirations and the other event types that state their entitlements are applied from the event itself, for the event's own user. Other types still return 503 so RevenueCat retries.
- **Error tracking:** every webhook failure, and every fallback to the event payload, goes to PostHog error tracking with the reason and event type.

**Configuration:** before this deploy, Luke created a v1 secret key in RevenueCat and replaced `REVENUECAT_SECRET_API_KEY` (Production) in Vercel. The deploy picks it up. The old v2 key still exists in RevenueCat.

**Validation:**
- GitHub `checks` passed on #212.
- Locally: web typecheck, billing and API vitest (354), and `pnpm test:launch` (176 node tests, 818 vitest).

**Staging:** `dpl_85ENb7ctWhP6nJRefH1XEtx2DCn6` (source `17177da3`). `/login` served the sign-in form, and the webhook answered 401 without the secret. Health was 503 only because the staging workers run on the dev Mac and were off.

**Production:** `dpl_3QDESgztgdrQ7ZYKguARamkECwJk`, aliased to `www.deephaus.ai`.
- `/login` is 200.
- `/api/health` is 200 with both workers ok.
- The webhook answers 401 without the secret.

**Retried deliveries:** after the deploy, both failed deliveries were retried from RevenueCat's webhook page with Luke's yes. Both were recorded in `billing_events`, and both customers now have Pro (active, Stripe) in `billing_accounts`. Nothing in the production log said the lookup had fallen back to the event payload, so the new v1 key appears to work.

Rollback reference: web `dpl_7REZXscL1whaGRncceFZtM382DxU` (source `034d468b`, #210). Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.

## December 12, 2026 local generation columns removal (#213, 313ed77e)

**Change:** migration `20270110120000_drop_local_generation_columns.sql` drops `generation_jobs.local_engine` and `local_scope`, and the `generation_jobs_local_engine_check` constraint with them. They were added for own-plan generation through the desktop app, which was removed on 2026-12-07.

**Checked before dropping:**
- No code read or wrote either column.
- No row on staging or production held a value in them.
- No function, view or index depended on them.
- `generation_jobs` is in the `powersync` publication without a column list, and the phone's local schema never declared these columns.

**Validation:** `pnpm test:launch` (replays every migration in PGlite, 818 vitest) and GitHub `checks` on #213 passed.

**Staging:** applied as ledger version `20261212020628`, and the columns and constraint are gone. A signed-in smoke on `deephaus-staging.vercel.app` passed:
- 11 pages returned 200.
- Study reveal showed 4 grade buttons.
- The Create message box was present.
- No server or page errors.

**Production:** applied as ledger version `20261212025624`, and the columns and constraint are gone. `/`, `/login` and `/api/health` return 200.

**Not redeployed:** web, workers and PowerSync. This release is database-only, and no app code changed. Web stays on `dpl_3QDESgztgdrQ7ZYKguARamkECwJk` (`17177da3`, #212).

**Rollback:** re-add the two nullable columns with the check from `20261106120000_local_generation_engine.sql`. No data was lost: both columns were empty.

## December 15, 2026 desktop 1.0.5 release (#215, 62d70565)

**What's in it:**
- Everything from the unpublished 1.0.4: the #207 shell fixes (blank windows, File menu items, app links, the Dock badge), crash reports (#181) and links opening in the browser (#147).
- Own-plan generation is gone, including the desktop `ai` IPC bridge.
- The update check works again (#215).

**Why not 1.0.4:**
- In the signed 1.0.4 build, every update check failed with `Cannot set properties of undefined (setting 'autoDownload')`.
- The updater now loads `electron-updater` with `import()`. Node can't expose a getter-defined export of a CommonJS module, so the destructured `autoUpdater` was undefined. #215 reads it from `default` instead.
- The `desktop-v1.0.4` tag is fixed to the broken commit `3caa57b4`, so the same changes ship as 1.0.5.
- The `v1.0.4` GitHub release stays an unpublished draft. electron-updater ignores drafts.

**Build:** tag `desktop-v1.0.5` at `62d70565`, run `49684813719`. macOS, Windows and Linux all passed. The draft was created before the tag was pushed, then published as Latest once the files were checked.

**Validation:**
- GitHub `checks` passed on #215.
- Desktop typecheck and tests passed (15).
- Signed Mac app:
  - Version 1.0.5, universal (x86_64 + arm64).
  - Notarized with a stapled ticket. `spctl` accepts it as a Notarized Developer ID.
  - Loads `www.deephaus.ai/login`.
  - The `deephausDesktop` bridge has no `ai` entry.
  - Check for Updates returns `idle` on 1.0.5.
- After publishing, all `releases/latest/download/` files used by `/download` return 200, and `latest-mac.yml` reports 1.0.5.

**Not checked:** Windows and Linux installers were not run. Windows is still unsigned, as 1.0.3 was.

## December 16, 2026 marketing site redesign release (#216, 738445c7)

**Change (web only, no migration, workers and PowerSync not redeployed):**
- Home page: animated card-stack hero, Create demo, a "What is spaced repetition?" section with a forgetting-curve chart, more feature cells and beginner FAQs.
- New pages, all in the sitemap: `/spaced-repetition` (guide with cited sources), `/anki-alternative`, `/quizlet-alternative`, `/pdf-to-flashcards`, `/ai-flashcard-maker`.
- Pricing and Download rebuilt in the same style, each with its own FAQs and structured data.
- Soft-focus Unsplash landscapes on the marketing, sign-in and onboarding screens (credits in `apps/web/src/components/landing/photos/CREDITS.md`).
- Also ships the code merged since `17177da3` (#214 comment cleanup in shared code; #215 is desktop-only; #213's migration was already applied).

**Validation:** GitHub `checks` passed on #216 (after `051fbbd9` fixed two auth-form tests). Locally: web vitest (254 files, 1,798 tests), `pnpm test:launch` (97 files, 818 tests), web typecheck, lint and `typecheck:e2e`.

**Staging:** `dpl_8U49JF2wU88sMzFEgTrAnT9Sc8vR` (`738445c7`) on `deephaus-staging.vercel.app`. Smoke:
- `/`, `/pricing`, `/download`, `/spaced-repetition` and the four search pages return 200 at 1440 and 390 wide, each with an h1, no horizontal overflow and no page or console errors.
- `/login` shows the card stack; the staging test account signed in with a password and reached `/dashboard`.

**Production:** `dpl_5Xznr46mTtDQtBMa8uyzNXjDWaBB` (`738445c7`), serving `www.deephaus.ai`. The same eight-page smoke passed at both widths, `/login` shows the card stack, `/api/health` is 200 with the database and both workers ok, and `sitemap.xml` lists the five new pages. No signed-in check on production.

**Not checked:** Safari and Firefox.

Rollback reference: web `dpl_3QDESgztgdrQ7ZYKguARamkECwJk` (source `17177da3`, #212). Don't roll back past `dpl_4qxkr8TFKFeg3nsXhCWD7GvMfPHY`: earlier deployments hold an invalid `RESEND_API_KEY`.
