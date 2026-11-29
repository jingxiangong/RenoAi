# RenoAI architecture

## Request lifecycle

1. The homeowner signs in with Google through Auth.js, creates a property in onboarding, and starts a repair on Home. The repair retains the ID of that property for history and reports.
2. A signed-in cloud repair can receive up to two photos. The upload route checks ownership and reserves a file slot and byte capacity in Postgres before issuing scoped upload credentials for private Supabase Storage.
3. The processing view requests initial extraction through `POST /api/problem-brief`. If more information is needed, the questions screen submits answers through `POST /api/clarify`.
4. The review screen lets the homeowner make and save edits. Continue records the homeowner's confirmation of the current brief version. Final analysis through `POST /api/analyse` uses that confirmed version.
5. The report displays the saved analysis source, repair recommendations, catalog match or unavailable reason, and authorized photos. The result, history, contractor format and browser print views read the same saved repair.

## Account and persistence

Auth.js verifies the Google account on the server. RenoAI maps the verified provider subject to a durable account identity. Existing owner identifiers and media paths are resolved through the account migration so prior records and usage remain associated with the same account. The original owner secret is needed for first-time legacy account linking. Authentication and permanent owner mapping have separate lifecycles.

Next.js routes provide the access boundary for private Supabase data. Private tables and mutation functions are inaccessible to the Supabase public roles. The server-only service role bypasses RLS, so queries and mutations explicitly constrain owner, record and related property or path. The expected browser account scope is checked on private mutations and AI calls to reject a stale tab after sign-in changes.

The browser keeps an account-scoped, versioned cache and durable pending writes. It validates cached and remote repair data and skips individual invalid records. Failed writes remain pending across a reload and can be retried. Cloud write preconditions and deletion tombstones reject stale updates. The response to one edit cannot clear a newer pending edit. Direct links wait for account hydration and can fetch the signed-in user's cloud repair. In local Demo mode an empty new cache can adopt the verified user's prior text-only Demo records once.

## Analysis and pricing

The cloud record carries the analysis stage and revision. Operation identity includes the owner, repair, stage and revision, so retries can obtain an existing operation result or status. Final processing resumes from the confirmed brief. A result can be applied only to a live record with the expected revision.

The database reserves a model call before Qwen is invoked and applies the per-repair, per-account, per-minute, daily site and Beta-wide limits. Each provider request has a 30-second timeout and a 1,200-token output cap. Ambiguous provider outcomes remain unknown and consume their reservation. Refreshing an unknown operation does not start another model call. The reservation counts toward the application limits even when the supplier's actual charge is unknown.

The pricing engine applies independently versioned job criteria to the confirmed scope. Pricing metadata includes trade, unit, catalog version, provenance and abstention reason. The catalog is a versioned build input. Historical catalog rows are retained and the application does not fall back to them at runtime. [Pricing evaluation](evaluation.md)

## Data lifecycle

- **Qwen.** Live extraction sends the description, relevant property type and resized copies of approved photos. Optional clarification sends the description, prior brief and answers. Final assessment uses the confirmed brief fields. Demo mode does not contact Qwen. Provider retention depends on the account's terms, region and configured models. [Model Studio retention policy](https://www.alibabacloud.com/help/en/model-studio/data-retention-policy)
- **Supabase.** Private record data lives in Postgres and evidence files live in the private `repair-evidence` bucket. Records retain object paths. Issuing a read link requires owner authorization. The link's token lasts up to ten minutes. Deletion and expiry use tracked, retryable cleanup. Expiry depends on regular scheduler runs and successful removal.
- **Signed links.** Upload credentials and read links have separate lifetimes. Older bearer URLs can remain valid after shorter URLs are issued. Supabase Smart CDN and browser caches can retain a copy of previously served bytes past token expiry. Deleting the underlying object triggers CDN invalidation, and already downloaded copies remain outside RenoAI's control. [Cutover steps](BETA_RELEASE_CHECKLIST.md#migrate-the-staging-database) · [Supabase Smart CDN](https://supabase.com/docs/guides/storage/cdn/smart-cdn)
- **Browser.** The local Demo stores repair data in the account-scoped browser cache. Its data can be removed in the app or by clearing site data. Signed-out and switched users lose application access to the prior account's cache. Use separate browser profiles on a shared device.
- **Usage.** The Beta model-call ledger is retained beyond the repair expiry window, so deleting repair data does not reset the cumulative limit.

## Source layout

| Component | Responsibility |
| --- | --- |
| `src/app` | Next.js pages and API handlers |
| `src/features/repair`, `src/features/requests` | Repair input, review, results, history and contractor views |
| `src/features/account-data` | Account-scoped browser hydration, cache and sync |
| `src/schemas` | Runtime validation of records and model outputs |
| `src/server/account-data`, `src/server/storage` | Owner-scoped cloud records and evidence |
| `src/server/ai`, `src/server/repair` | Qwen calls, analysis operations and deterministic Demo |
| `src/server/pricing`, `data/pricing` | Pricing matcher and versioned catalog |
| `supabase/migrations` | Schema, private grants, storage invariants, operation and usage ledgers |

`src/app/globals.css` imports shared styles in cascade order. Feature, route and shell styles live beside their components. Print styles use the same report content as the screen views.
