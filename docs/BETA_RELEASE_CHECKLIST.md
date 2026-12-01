# Public Beta release checklist

Use a separate Supabase project, Google OAuth client, and Qwen workspace or key for staging. Set Preview environment values independently of production and protect the preview deployment. Run the repository checks on the exact commit selected for release. [Integrated audit](INTEGRATED_BETA_AUDIT.md) · [Cost and capacity scenarios](BETA_COST_MODEL.md)

## Configure the environment

Use [the environment template](../.env.example) for the full list and defaults. Supply server secrets through the deployment environment. Keep the private Supabase key and Qwen key outside browser bundles, logs and version control.

| Settings | Purpose |
| --- | --- |
| `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Auth.js session and Google sign-in |
| `RENO_PRIVACY_CONTACT_EMAIL` | Optional locally. Displays the support address on the public `/privacy` page. |
| `RENO_LEGACY_OWNER_SECRET` | Original deployment `AUTH_SECRET` needed for first-time automatic association of verified Gmail or Googlemail accounts |
| `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Server-owned cloud data and quota access |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Browser client for scoped direct uploads |
| `AI_DEMO_MODE`, `AI_PAUSED` | Live requires explicit `AI_DEMO_MODE=false`. Set `AI_PAUSED=true` to pause Live. |
| `QWEN_API_KEY`, `QWEN_BASE_URL`, `QWEN_MODEL`, `QWEN_REPAIR_MODEL` | Live inference provider, endpoint and models |
| `QWEN_ACCOUNT_DAILY_LIMIT`, `QWEN_SITE_DAILY_LIMIT` | Daily reservation limits of 12 and 120 by default, reset at midnight UTC |
| `QWEN_ACCOUNT_CONCURRENT_LIMIT`, `QWEN_ACCOUNT_PER_MINUTE_LIMIT`, `QWEN_BETA_CALL_LIMIT` | Defaults of one, three and 500. The app and database enforce a maximum of 500 across the Beta. `QWEN_BETA_CALL_LIMIT` can lower that limit. The cumulative ledger survives repair expiry. |
| `RENO_AI_STATUS_PER_MINUTE` | Separate rolling limit of 30 status requests or replays per account by default |
| `RENO_UPLOADS_PAUSED`, `RENO_UPLOAD_MAX_BYTES` | Stop new upload authorizations and cap finalized photos at 5 MiB by default |
| `RENO_ACCOUNT_STORAGE_BYTES`, `RENO_SITE_STORAGE_BYTES` | Default limits of 50 MiB and 900 MB. Leave headroom for the selected plan and existing objects. |
| `RENO_MEDIA_READ_LINKS_PER_MINUTE` | 60 newly signed browser links per account by default. Existing bearer links can still download until the provider rejects them. |
| `RENO_MEDIA_READ_TTL_SECONDS`, `RENO_RETENTION_DAYS` | Up to 600-second authorized reads and seven-day default cloud retention |
| `CRON_SECRET`, `RENO_CLEANUP_SECRET` | Use `CRON_SECRET` for Vercel Cron. The optional `RENO_CLEANUP_SECRET` takes precedence when set. Set both to the same value if using the override with Vercel Cron. |

Database budgets allow 20 new upload authorizations and 100 new browser read links per account per UTC day, and 200 uploads and 1,000 read links site-wide. Account and site read allowances also count estimated original bytes at 100 MB and 1 GB, respectively. Reservations are made before signing, so a signing failure may consume an allowance. Supabase measures actual bytes transferred, including repeat reads with existing links.

Register the exact HTTPS Google callback `https://<public-host>/api/auth/callback/google`. Set the Google OAuth audience and publishing status, verify branding as required, keep the identity scopes minimal, and test an external Google account outside the team. Review the provider and retention disclosures in `/privacy`, configure its support contact, and use the public HTTPS privacy URL in the consent setup. [OAuth app state](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview) · [Google OAuth policies](https://developers.google.com/identity/protocols/oauth2/policies)

Build and run with Node.js 24, as specified in `.nvmrc` and `package.json`. Build the production bundle with the intended public Supabase URL and publishable key. Keep Preview and Production credentials in their respective environments.

## Migrate the staging database

1. Back up existing database records and inventory the `repair-evidence` bucket with restricted access. PostgreSQL backups and Storage files have separate restore procedures. Confirm both before a cutover. [Supabase backups](https://supabase.com/docs/guides/platform/backups)
2. Configure `RENO_LEGACY_OWNER_SECRET` with the original `AUTH_SECRET` when migrating. Verify legacy association for an existing Gmail account and its request, file and quota. Existing stable account mappings remain valid. A Workspace or external address can be reassigned. Before enabling sign-in for an unmapped account with such an address, establish its historical owner and quota keys and current Google subject from an independent ownership verification. Verify uniqueness and prepare and test a separately authorized mapping migration. Review any earlier legacy associations for managed addresses before using them in production. [Google token and email claims](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)
3. Apply every unapplied migration in filename order. Retain the first three historical migrations and the original usage ledger.
4. Deploy the matching application revision alongside the permission cutover. The prior application uses database privileges that the new migrations revoke. Pause incoming traffic during the cutover if the host cannot switch these together.
5. Reconcile pre-existing objects against the repair inventory. A signed read URL is a bearer link and can outlive account logout or the switch to shorter links. Supabase supports invalidating individual links by removing or relocating the object, and project-wide invalidation by rotating the dedicated Storage URL signing key and revoking the previous key. Existing signed uploads can also be affected by signing key changes. Purge any affected CDN entries and verify behavior in staging before modifying production data or keys. Smart CDN is automatic on Pro and above and can serve cached bytes after the token expires. [URL signing keys](https://supabase.com/docs/guides/storage/security/signing-keys) · [Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn)
6. Verify the database and Storage boundaries against the migrated staging project. Use a staging database DSN for the SQL checks. The evidence and operations SQL tests use disposable fixtures and roll back their changes. Supply the staging URL and keys as `RENO_ACCEPTANCE_SUPABASE_URL`, `RENO_ACCEPTANCE_SUPABASE_PUBLISHABLE_KEY` and `RENO_ACCEPTANCE_SUPABASE_SERVICE_ROLE_KEY` for the API test. The API test creates and removes fixtures in one disposable Storage namespace.

If the cutover fails, pause traffic and keep the new private grants in place. Restore a compatible release or fix the migration forward. Migration 009 replaces the previous claim and completion RPC signatures, so the immediately preceding app also requires a compatibility fix to resume live operations. Restore the database and Storage together only after validating a separate restore, and preserve the original account mappings, tombstones and cumulative quota ledger.

For a cloud build, Vercel runs a read-only check against the configured Supabase project. The check requires migration `202612010001` and a working server key. A failed build leaves the previous production deployment serving. Apply the pending migrations to the intended project as part of the cutover, then retry the deployment. The text-only Demo with no cloud configuration can build without Supabase.

If the cloud build cannot verify the schema, open the Supabase project named by the Vercel Production `NEXT_PUBLIC_SUPABASE_URL`. In that project's SQL Editor, check whether the release function and migration history are present.

```sql
select to_regprocedure('public.reno_release_schema_version()') as version_rpc,
       to_regprocedure('public.reno_delete_home_and_repairs(text,text,integer,text)') as delete_rpc,
       to_regclass('supabase_migrations.schema_migrations') as migration_history;
```

If the version function exists, run `select public.reno_release_schema_version();`. Compare the project's applied migrations with the table below before applying pending files. If migrations were applied manually, reconcile the ledger with the actual schema before using `supabase db push`. If SQL returns the expected version but the build reports HTTP 401 or 403, check that the Vercel server key belongs to this project and can execute the release function. A `PGRST202` response with the function present in SQL warrants checking the exposed schema and refreshing the PostgREST schema cache. [Supabase migrations](https://supabase.com/docs/guides/deployment/database-migrations) · [Refresh the PostgREST schema cache](https://supabase.com/kb/troubleshooting/refresh-postgrest-schema)

| Order | Migration | Change |
| --- | --- | --- |
| 1 | [202608290001_renoai_storage.sql](../supabase/migrations/202608290001_renoai_storage.sql) | Historical property, repair and evidence schema |
| 2 | [202608290002_price_knowledge.sql](../supabase/migrations/202608290002_price_knowledge.sql) | Historical price seed |
| 3 | [202608290003_qwen_quota.sql](../supabase/migrations/202608290003_qwen_quota.sql) | Original model-call ledger |
| 4 | [202608290004_renoai_private_evidence.sql](../supabase/migrations/202608290004_renoai_private_evidence.sql) | Private grants, durable account mapping, evidence inventory, reservations and retention |
| 5 | [202608290005_renoai_record_sync.sql](../supabase/migrations/202608290005_renoai_record_sync.sql) | Compare-and-swap record revisions and tombstones |
| 6 | [202608290006_renoai_ai_operations.sql](../supabase/migrations/202608290006_renoai_ai_operations.sql) | Durable AI operations, confirmation and expanded usage limits |
| 7 | [202611290007_retire_legacy_price_catalog.sql](../supabase/migrations/202611290007_retire_legacy_price_catalog.sql) | Retire public access to archived prices and expose the versioned live catalog view |
| 8 | [202611290008_media_link_rate_limit.sql](../supabase/migrations/202611290008_media_link_rate_limit.sql) | Enforce a shared owner-scoped browser signing window |
| 9 | [202611290009_ai_dispatch_and_rate_limit.sql](../supabase/migrations/202611290009_ai_dispatch_and_rate_limit.sql) | Separate status rate, reservation, dispatch, and result state |
| 10 | [202611290012_publish_price_catalog.sql](../supabase/migrations/202611290012_publish_price_catalog.sql) | Publish the new catalog version with full catalog content checksum |
| 11 | [202611290013_enforce_beta_model_call_ceiling.sql](../supabase/migrations/202611290013_enforce_beta_model_call_ceiling.sql) | Enforce the 500-reservation Beta ceiling at the database ledger |
| 12 | [202611290014_bound_account_storage_and_retention.sql](../supabase/migrations/202611290014_bound_account_storage_and_retention.sql) | Bound record storage and private data traffic, and preserve saved homes during retention |
| 13 | [202611290015_retry_model_preparation.sql](../supabase/migrations/202611290015_retry_model_preparation.sql) | Allow a retry of a failed preparation before provider dispatch |
| 14 | [202611300002_publish_price_catalog.sql](../supabase/migrations/202611300002_publish_price_catalog.sql) | Publish the revised price catalog and content checksum |
| 15 | [202611300003_bound_evidence_work.sql](../supabase/migrations/202611300003_bound_evidence_work.sql) | Bound new upload authorizations, photo verification attempts and new read-link issuance |
| 16 | [202611300004_bound_cloud_analysis_admission.sql](../supabase/migrations/202611300004_bound_cloud_analysis_admission.sql) | Bound cloud analysis admission before account resolution and protect the dispatch lease |
| 17 | [202611300005_account_snapshot_versions.sql](../supabase/migrations/202611300005_account_snapshot_versions.sql) | Return a private account snapshot version for conditional sync, and report the schema version to the cloud build check |
| 18 | [202612010001_delete_home_and_repairs.sql](../supabase/migrations/202612010001_delete_home_and_repairs.sql) | Delete a home and its linked repairs in one confirmed transaction and retain eligible photo cleanup |

```bash
for test_file in supabase/tests/*.sql; do
  psql "$RENO_ACCEPTANCE_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$test_file" || exit 1
done
node scripts/check-staging-supabase.mjs
```

## Schedule cleanup and verify pauses

- Schedule `/api/internal/cleanup` with the configured bearer secret. The route accepts POST and the GET used by Vercel Cron. Run at least daily and alert on failure or backlog so expired data is processed. Seven days since the last repair update is the default retention window for repairs and their photos. Saved homes remain available. Each run works through bounded batches. Schedule additional runs to clear a backlog. Scheduling delays, retries and signed-upload grace can extend when bytes are physically removed. Run the job against staging and record both expired and failed-removal cases. Retain the usage ledger through the cleanup.
- Set `AI_PAUSED=true` and redeploy to stop new live model reservations. Validate with an untouched repair stage and the provider call count. Calls already sent to Qwen may finish or bill.
- Keep the cumulative ledger when restoring or migrating the app. At the Beta allowance, new paid operations stop while report reads and completed results remain available. Run the model ceiling SQL fixture only against an isolated database before opening it to traffic. It creates synthetic reservations in a rolled-back transaction.
- Confirm the actual provider model and region. The default is now `qwen3.7-flash`. Remove or replace explicit overrides for the retired `qwen3-vl-flash` after checking the model enabled on the target Model Studio account. Use separately approved inference for live provider acceptance. [Official retirement notice](https://www.alibabacloud.com/en/notice/model_studio_notice_on_the_postponed_retirement_of_selected_legacy_models_7d0)
- Set `RENO_UPLOADS_PAUSED=true` and redeploy to stop new upload authorization. Supabase signed upload tokens have an independent two-hour lifetime and target one path. Previously authorized transfers can still reach Storage before their tokens expire. Leave cleanup enabled, keep reserved capacity charged until reconciliation, and verify token expiry separately from read-link expiry. [Supabase signed upload URLs](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl)
- For a complete shutdown, pause the host or provider as appropriate and keep an authorized route to run cleanup. An environment variable change usually requires redeployment. Confirm that all active environments use the intended settings.

## Configure cost controls

| Cost area | Application control | Provider or platform setup |
| --- | --- | --- |
| Model inference | Atomic call reservations, per-account and site limits, per-repair and cumulative limits, independent pause, provider timeout and output cap | Estimate the approved spend using input text, image and output units for the actual Model Studio model and region. Set a budget and alerts for the key or workspace. Enable **Stop Service When Budget Reached** where offered. For eligible free quota, enable **Free Quota Only** on each selected model if paid usage should stop at quota exhaustion. A budget-triggered stop can be delayed. Verify the selected account's settings and monitor billing and usage. [Model pricing](https://www.alibabacloud.com/help/en/model-studio/model-pricing) · [Budget management](https://www.alibabacloud.com/help/en/model-studio/budget-management) · [Free quota settings](https://www.alibabacloud.com/help/en/model-studio/model-usage-statistics) |
| Website runtime and traffic | Bounded app request bodies, scoped direct uploads and route authorization | Check CPU, memory time, invocations, transfer, logs and scheduler usage for the actual host plan. Configure alerts and supported spend pausing. On Vercel, Hobby is for personal non-commercial use and has included limits. Verify whether the Beta qualifies. Spend Management automatic production pause is a configurable Pro or eligible Enterprise feature. Vercel's default Functions request cap is 4.5 MB. Photo bytes go directly to Supabase. [Vercel pricing](https://vercel.com/pricing) · [Spend management](https://vercel.com/docs/spend-management) · [Function limits](https://vercel.com/docs/functions/limitations) |
| Database, files and egress | Database reservations, bucket limits and scheduled cleanup | Monitor database and Storage separately. Supabase Free advertises 500 MB database, 1 GB file storage, and separate 5 GB egress and cached egress quotas. Check dashboard units and set the application below the actual Storage allowance after subtracting other files. A 1 GiB application setting can exceed a 1 GB limit. On Pro, enable Spend Cap for covered resources such as Storage, database disk and egress where applicable. Compute and some opt-in resources are billed independently. [Supabase pricing](https://supabase.com/pricing) · [Supabase cost controls](https://supabase.com/docs/guides/platform/cost-control) |

The repository's `vercel.json` schedules the production cleanup route daily at 19:00 UTC. Set `CRON_SECRET` in Production before deploying this schedule. Existing Vercel installations using `RENO_CLEANUP_SECRET` should keep it aligned with `CRON_SECRET`. Vercel Hobby runs daily jobs with hour-level timing. Verify that the deployed schedule is enabled and check its run logs for failures. For other hosts, configure the HTTP method, authentication, cadence and retries separately. [Vercel Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing) · [Vercel Cron security](https://vercel.com/docs/cron-jobs/manage-cron-jobs#securing-cron-jobs)

Configure an ingress limit for bursts of requests to auth and write-heavy API paths. On Vercel, project WAF rate limiting is available on all plans, with one rule per Hobby project and up to 40 on Pro under the published limits. Confirm the billing and matching options for the selected account. An IP-based rule reduces traffic before it reaches the app. The database separately limits work by the verified Google account and the site. [Vercel WAF rate limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)

The database limits each account to 90 private data operations per minute, 25 active homes and 100 active repairs. It also caps total home and repair records, including tombstones, at 500 and 2,000 respectively. Track capacity rejections and database growth when choosing an invitation size.

Cloud AI admission allows up to 24 foreground requests per account per minute and 64 per UTC day. The eight site partitions allow up to 192 requests per minute and 2,048 per UTC day in aggregate. Status-only checks retain their separate rolling window. Provider calls retain the separate model reservation limits.

Evidence issuance allows up to 20 new uploads, 100 new browser read links and 100 MB of associated source bytes per account per UTC day. Site limits are 200 uploads, 1,000 links and 1 GB of associated source bytes. Verification work is capped at three attempts per reserved photo. Existing bearer links can continue to download bytes directly from Storage, so track actual Storage egress and confirm the provider's spend controls for the selected plan.

Record the chosen Google, Alibaba Cloud, Supabase and hosting project settings during acceptance. The documented plan features are provider capabilities. The account configuration and live billing behavior must be verified in those consoles.

## Run browser checks locally

Use Chromium and Poppler. The Demo suite checks a synthetic signed-in workflow, keyboard navigation and report PDFs on A4 and Letter. It uses local Auth.js session fixtures. Running it with the default Playwright Chromium requires `npx playwright install chromium`.

```bash
npm run build
npm run test:browser
```

The optional cloud browser suite uses a disposable Supabase stack on localhost with all migrations applied, and verifies signed uploads, account boundaries and direct cloud links with independent browser contexts. To prepare the stack with the Supabase CLI, initialize it in a disposable directory, copy the repository's migration files into its `supabase/migrations`, then start it. Export the local gateway URL and its keys as `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SERVICE_ROLE_KEY` before running. The dev server loads the public variables into the browser bundle for this suite. [Supabase local development](https://supabase.com/docs/guides/local-development)

```bash
RENO_BROWSER_CLOUD=1 RENO_BROWSER_USE_DEV=1 npm run test:browser
```

The cloud HTTP suite uses the production build, the same disposable localhost Supabase, and a loopback provider stub. It verifies outbound call counts, quotas, pauses, pending replay and handling of an ambiguous response. It also invokes the cleanup endpoint with a Vercel-style credential and verifies expiration, physical photo removal, home retention and repeat runs. The tests use synthetic sessions and charge no Qwen account.

```bash
npm run build
node --test tests/integration/live-ai.mjs
```

The `cloud-integration` GitHub Actions job starts a disposable local Supabase stack, applies the migrations, runs the SQL and REST/Storage checks, and tests the production build against Chromium and the loopback provider. Its results cover synthetic accounts and provider responses. Record the separate hosted staging results below.

## Acceptance matrix

Use two disposable Google accounts and synthetic records. Capture the commit, deployment URL, app mode, test evidence and any failures. Handle tokens and signed URLs as secrets. Local simulations and repository runs count as local evidence. Record the staging results separately before enabling public access.

| ID | Verify | Expected result |
| --- | --- | --- |
| T01 | Anonymous pages and API requests | Sign-in or 401. No private data, upload credentials or model invocation. |
| T02 | Public Supabase key, PostgREST and Storage, including a bogus owner header | Private table and function access denied, private object paths inaccessible, public price view is read-only. |
| T03 | Two signed-in accounts and known repair IDs, house IDs and file paths | B cannot read, edit, delete, sign or analyse A's data. |
| T04 | Upload two photos with a signed transfer | Authorized direct uploads finalize, attach to the intended repair and display via scoped reads. |
| T05 | Leave A's tab open and sign in as B | The old tab cannot save, upload, sign media or call AI using B's account. |
| T06 | Concurrent operations, repeated clicks and refresh | Known pending or completed work is reused. New work respects the per-account concurrent and short-window limits. |
| T07 | Quota database failure, daily ceiling, Beta ceiling and AI pause | New live calls do not reach the provider. |
| T08 | Oversize file, third photo, account and site limit, video or invalid file | Server and applicable Storage rules reject the input without allowing retained bytes above the reservation. |
| T09 | Partial transfer and failed deletion | The app reports the failure. Cleanup remains retryable and eventually releases the file and its charge. |
| T10 | Signed read expiry and authorized refresh | The expired token is rejected at origin. Check CDN and browser caching separately. The owner can refresh the link. Other accounts cannot authorize one. |
| T11 | Return 503 during save and reload | The edited data remains visible with unsynced state and supports retry. |
| T12 | Return 503 during delete and reload, then retry from two devices | Pending deletion stays hidden. A stale write cannot recreate the deleted repair. |
| T13 | Clean browser cache with direct result, review, question and contractor links | The matching account hydrates each route from the cloud, with a recoverable failure state if unavailable. |
| T14 | Create a repair for home A and switch the active home to B | History, final report and print still refer to A. |
| T15 | Edit → Cancel → Confirm and generate report, then repeat with Edit → Save on another repair | Cancel keeps the original. Confirmation submits the latest saved revision. |
| T16 | Reload pending final processing and simulate a lost supplier response | The final stage resumes with the confirmed brief. Ambiguous outcomes are shown as unknown and do not retry automatically. |
| T17 | Delay a model response and delete or edit before it returns | A stale response does not recreate the repair or overwrite later edits. |
| T18 | Introduce a corrupt record plus compatible older records | Invalid data is isolated. Compatible historical repairs remain readable. |
| T19 | Compare Demo and live labels and submit a sparking outlet beside a door | Source stays correct across history, report and print. The Demo calls for urgent electrical action. |
| T20 | Downlights, negation, repair vs replacement, several air conditioners, concealed leak, structural crack and unclear scope | Only supported positive single-job cases return a scoped estimate. |
| T21 | Apply catalog version and query an inactive historical entry | Current app and public view exclude retired estimates. |
| T22 | Report with five recommendations and two photos, print A4 and Letter | Full content and both photos are present in regular and contractor views and print, with readable page breaks. |
| T23 | Small and short viewport, keyboard and focus checks | Question content scrolls, Continue is reachable, and keyboard focus follows the active control. |
| T24 | Existing account, file and quota before and after an Auth.js secret rotation in staging | Owner and data remain associated. A verified user's text-only legacy Demo cache can migrate once on that device. |
| T25 | Run retention and enable each pause switch with an outstanding upload token | Expired cloud data is processed, usage remains, new operations stop, and residual Storage token behavior matches provider expiry. |
| T26 | Open the public privacy page and sign in from a protected return URL | The privacy page is readable before sign-in. Sign-in returns to an allowed application route, and the browser CSP allows the application to hydrate. |
| T27 | Reach the private data rate or active record limits, then run retention | The app communicates the limit. Expired repairs and evidence are removed, and saved homes remain. |
| T28 | Reach the per-account or site photo issuance limit, then retry an outstanding verification | New issuances are throttled. Verification attempts are bounded, and already attached photos still follow the authorized read-link path. |
| T29 | Burst cloud AI admission requests across accounts | Admission throttles before account resolution. No extra model reservation or provider dispatch occurs. |
| T30 | Reopen account data, then edit or delete it on another device | Unchanged snapshots avoid transferring full records. The changed version is read and records are fetched in bounded pages. |
| T31 | Confirm deletion of a home with linked repairs while another device has a saved draft open | The home and linked repairs disappear together. The stale device cannot restore them. Other homes and their repairs remain. Associated photos enter scheduled cleanup. |

## Verification results

The integrated audit records the tested code revision, outcomes and gaps for the Node, Chromium, PostgreSQL, PostgREST, Storage and loopback model suites. Use it with the acceptance matrix above when recording hosted staging results. [Integrated audit and evidence](INTEGRATED_BETA_AUDIT.md#本轮测试与剩余证据)

Staging checks still pending include the real Google OAuth callback for two accounts, the actual Qwen workspace and billing controls, the selected hosting and CDN behavior, a scheduled retention run with hosted Storage, and keyboard behavior on a mobile device. No production or hosted staging records or settings were changed.

## Original review findings

| Review item | Change and related acceptance |
| --- | --- |
| R01 | Verified server owner with private database and Storage grants. T01–T03. |
| R02 | Dependency advisory review with lockfile and repository compatibility checks. |
| R03 | Saved analysis source and conservative dangerous-case handling. T19. |
| R04 | Scope, subtype, goal, quantity, negation and abstention in the pricing matcher. T20. |
| R05 | Durable pending changes, deletion markers, record revisions and retry. T11–T12. |
| R06 | Historical repair uses its own property binding. T14. |
| R07 | Stale-tab account checks cover data, uploads, media and AI. T05. |
| R08 | Persisted analysis stage, operation replay and late-result preconditions. T06–T07, T16–T17. |
| R09 | Account hydration before resolving direct repair links. T13. |
| R10 | Edit cancellation restores the saved content. T15. |
| R11 | Full recommendations and authorized photos in report and contractor format. New videos disabled and historic evidence preserved. T08, T22. |
| R12 | Short read links, signed-upload limits and retryable lifecycle cleanup. T04, T08–T10, T25. |
| R13 | Stable account identity and first-use legacy association. T24. |
| R14 | Versioned repair validation and explicit brief confirmation. T15, T18. |
| R15 | Versioned pricing scopes, source status and unit, with retirement of old public rows. T20–T21. |
| R16 | Failure-sensitive regression and pricing evaluation commands, with staging access checks. T01–T25. |
| R17 | Environment file exclusions and release runbook. Repository license remains an owner decision. |
| R18 | Print, small-screen and keyboard checks, plus disclosure of provider transfer, retention and deletion. T22–T23, T25. |

## Production release decisions

The owner selects the license, hosting plan and monthly budgets, production region and Qwen retention terms, Google OAuth audience, public privacy URL and support contact, and the invitation size. Verify the published pricing scope and retain the source snapshots you are permitted to keep. Decide how to handle the remaining long-lived links before release.

Run the staging matrix, confirm cost controls and alerts, schedule cleanup and capture the permissions results before opening public access. Production deployment, schema changes and removal or transfer of existing production data are separate release actions.
