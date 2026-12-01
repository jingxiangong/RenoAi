# RenoAI

**AI-assisted repair triage for Singapore homes.** Describe a repair, review the extracted brief, and generate a report for yourself or a contractor. A separate pricing engine supplies an indicative SGD estimate where the catalog and confirmed scope support one.

[Sample walkthrough](docs/walkthrough.md) · [Architecture](docs/architecture.md) · [Pricing evaluation](docs/evaluation.md) · [Public release audit](docs/PUBLIC_RELEASE_AUDIT.md) · [Beta deployment and acceptance](docs/BETA_RELEASE_CHECKLIST.md) · [Beta cost model](docs/BETA_COST_MODEL.md)

## Repair workflow

Sign in with Google, create a home, and describe the issue. A configured cloud deployment accepts up to two photos. RenoAI extracts a brief and asks follow-up questions when needed. Review or edit the brief before confirming. The assessment and independent price match appear in the saved report. Open it from history, switch to contractor format, or use the browser print dialog to save a PDF.

## Run locally

Use Node.js 24 and copy [the environment template](.env.example) to `.env.local` before the first run. If you already have an environment file, add the missing settings. Keep credentials outside Git.

```bash
npm ci
npm run dev
```

1. Generate `AUTH_SECRET` with `openssl rand -hex 32`.
2. Create a Google OAuth **Web application** client and add `http://localhost:3000/api/auth/callback/google` as an authorized redirect URI. Set `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` in `.env.local`. Register the exact origin you use. [Google OAuth credentials](https://console.cloud.google.com/apis/credentials)
3. Keep `AI_DEMO_MODE=true`, restart the dev server after changing settings, and sign in at `http://localhost:3000`.

The local text Demo uses deterministic assessment and an illustrative catalog. It requires Google sign-in, keeps repairs in the signed-in browser cache, and makes zero Qwen calls. Supabase is optional for this mode. Set up Supabase to upload photos or open cloud records on other devices.

## Enable the cloud Beta

Set `NEXT_PUBLIC_SUPABASE_URL` and the **server-only** `SUPABASE_SERVICE_ROLE_KEY` from the same project. Add its publishable key as `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` to enable signed browser uploads. Apply the migrations and configure the retention job before opening the Beta. For an existing deployment, follow the account and media cutover procedure. [Migration order and staging checks](docs/BETA_RELEASE_CHECKLIST.md#migrate-the-staging-database)

For live analysis, set `AI_DEMO_MODE=false` and add `QWEN_API_KEY`. The default endpoint is the Singapore OpenAI-compatible Model Studio endpoint and the default model is `qwen3.7-flash`. Confirm availability of `QWEN_MODEL` and optional `QWEN_REPAIR_MODEL` for your account and region. Review existing overrides for retired models. The template documents the Beta limits and separate AI and upload pause switches. [Model Studio endpoints](https://www.alibabacloud.com/help/en/model-studio/base-url) · [Model retirement](https://www.alibabacloud.com/help/en/model-studio/model-depreciation)

Live extraction sends the repair description and eligible attached photos to Qwen. Later calls send the relevant text from the repair and brief. Cloud repairs and photos are eligible for cleanup after seven days without an update by default. Saved homes remain available. Deleting an individual repair removes its report and schedules its cloud evidence for removal. Deleting a home applies the same process to all of its linked repairs. The public `/privacy` page describes this processing before sign-in. Set `RENO_PRIVACY_CONTACT_EMAIL` to display a monitored inbox. [Data lifecycle and provider handling](docs/architecture.md#data-lifecycle)

The default limits are 12 model call reservations per account per UTC day, 120 site-wide per UTC day, one concurrent operation and three new operations per account per minute. The app and database cap the entire Beta at 500 reservations. Set `QWEN_BETA_CALL_LIMIT` lower for a smaller trial. A typical repair uses up to three provider calls. Status checks and replays have a separate 30-per-minute account limit, and the browser ends each analysis wait after 45 seconds.

New uploads are limited to two photos per repair, 5 MiB per photo, 50 MiB per account and 900 MB across the Beta by default. The database also limits new upload authorizations and read links per UTC day. An issued link can download directly from Supabase during its usable lifetime, and the provider measures actual transfer. [Provider configuration and costs](docs/BETA_RELEASE_CHECKLIST.md#configure-cost-controls)

## Pricing evidence

The live catalog contains a narrowly scoped single-door alignment estimate with published references. Estimates depend on the confirmed job scope and exclusions. The historical 51-row catalog and 49-row review queue are retained for traceability. Demo estimates are illustrative. A missing or ambiguous match appears as unavailable. [Pricing evaluation](docs/evaluation.md)

## Run checks

The application checks run without external credentials. Staging checks use a separate project and test accounts. [Acceptance matrix](docs/BETA_RELEASE_CHECKLIST.md#acceptance-matrix)

```bash
npm run lint
npm test
node scripts/validate-pricing.mjs
npm run evaluate:pricing
npm run build
```

The browser suite needs a Chromium installation and Poppler's `pdftotext` and `pdfimages`. Run it with `npm run test:browser`. Test sessions exercise the application without calling Google or Qwen.

Built with Next.js, React, TypeScript, Zod, Auth.js, Supabase, and Qwen.
