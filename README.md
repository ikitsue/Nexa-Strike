# NexaStrike

A multi-platform application for browsing and managing maps, suggestions, and clips.

## Overview

NexaStrike is made up of several components: a backend (API and database), a web frontend, and a desktop app built with Electron. This repository contains the source code, database setup scripts, and required assets.

## Project structure

- `backend/`: Node.js API and database setup scripts
- `desktop/`: Electron desktop application
- `frontend/`: web interface
- `public/`, `uploads/`: public assets and uploaded files

## Languages

The web and desktop apps share their interface translations in `shared/i18nTranslations.js` and locale handling in `shared/i18nRuntime.js`. English is the fallback language; French, Russian, Spanish, and Simplified Chinese are also available. The language selector saves the choice in browser/Electron local storage under `nexastrike-language`; when there is no saved choice, the app uses the first supported browser language.

When adding a language or changing a user-facing string, update every locale in the shared catalog, preserve interpolation placeholders, and verify that both the web and desktop builds succeed. Supabase Auth confirmation and recovery email templates are configured in the Supabase Dashboard, outside this repository.

## Requirements

- Node.js (>=14)
- npm or yarn
- PostgreSQL (if running the backend locally)

## Quick start

1. Install the dependencies (at the root or in the relevant directories):

```bash
npm install
cd backend && npm install
cd ../frontend && npm install
```

2. Initialize the database, if needed:

```bash
node backend/init-db.js
```

3. Start the backend:

```bash
cd backend
npm start
```

4. Start the frontend in development mode:

```bash
cd frontend
npm start
```

5. Start the desktop app, if configured:

```bash
cd desktop
npm start
```

## Configuration

Check `backend/config/database.js` for database connection settings. Use environment variables for sensitive credentials.

For the frontend, copy `frontend/.env.example` to `frontend/.env.local` and provide the required values. Do not commit `.env*` files containing local or production values. The Supabase publishable/anon key is intended for client-side use; never put a `service_role` key or another server secret in the frontend.

Desktop builds require `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in the build environment (or in an ignored `desktop/.env.local`). Vite can produce build output when these variables are absent, but the Desktop app cannot initialize Supabase and will fail at startup. Supply both variables for development and every packaged build; do not put a service-role key or other server secret in a `VITE_` variable.

For the backend, copy `backend/.env.example` to `backend/.env` and replace the example values with your own settings. Do not publish `.env` files. The `node backend/set-user-admin.js <user-email>` script requires an explicit email address; also replace the example values in `backend/create_admin.sql` before running it.

To publish this project to a new repository without exposing old commit email addresses or pull request references, create a fresh Git repository and publish a snapshot of the code without importing the old history. Configure Git to use the GitHub-provided `noreply` email address before creating the first public commit.

## Supabase security

The migration `supabase/migrations/20261012075726_secure_admin_authorization.sql` protects the `users`, `maps`, `utility_points`, `suggestions`, `clips`, and `comments` tables. It replaces the existing RLS policies on these tables, restricts SQL privileges, removes client access to passwords and tokens stored in `users`, and reserves role changes, bans, and approvals for authorized administrators.

This migration assumes that the application tables from `backend/database.sql` already exist in the Supabase project. After linking the repository to the correct project, review the migration plan and apply the migrations with `supabase db push --linked`. Do not accidentally apply this migration to another project. `backend/supabase-rls.sql` is a legacy installer and is intentionally disabled because it uses email-based profile matching and does not treat `banned IS NULL` as inactive. Existing manual installations require a reviewed UID-based migration; this guard does not change any remote database.

The React checks on `/admin`, `/admin/tickets`, `/utility-manager`, and the map editor only hide the interface; RLS policies and PostgreSQL privileges provide the actual protection for data and operations.

The pgTAP test `supabase/tests/admin_authorization_test.sql` checks attempts at self-promotion, changing ban status, and self-approval. Run it with `supabase test db` in a local Supabase environment that contains the application schema.

The local migration `supabase/migrations/20261114114233_add_auth_user_id_profile_provisioning.sql` adds nullable `public.users.auth_user_id` and provisions new profiles from `auth.users.id` without linking existing profiles. It does not update RLS policies or application lookups, so it is not production-ready by itself. Do not apply it to a hosted project until the external Auth Hook configuration is verified and the remaining UUID authorization changes are reviewed. Its pgTAP coverage is in `supabase/tests/auth_user_id_profile_provisioning_test.sql`.

The historical migration `20261012080000_revoke_public_security_definer_execution.sql` references `public.handle_new_user()` and `public.rls_auto_enable()`, but their definitions are not present in this repository's migration chain or base SQL. Do not edit that historical migration or infer the missing provisioner body. For a disposable local replay only, `supabase/tests/fixtures/legacy_function_bootstrap.sql` provides guarded placeholders before migration replay: the provisioner stub raises if called, and the unused RLS helper stub exists only to satisfy the historical privilege statement. This fixture is not a migration or seed; Supabase seed files run after migrations and cannot satisfy this prerequisite. Never apply the fixture to a hosted or shared database.

The migration-level test `supabase/tests/migrations/auth_user_id_preexisting_profiles.psql` inserts a synthetic profile, runs the target migration within the same transaction, verifies its row is unchanged and remains unlinked, then rolls back. Run it only with `psql` against a disposable local database at the schema state immediately before this migration; it is separate from `supabase test db`.

The local migration `supabase/migrations/20261117104219_resolve_my_profile_by_auth_uid.sql` adds the parameterless `public.get_my_profile()` RPC. It resolves only the current Auth UUID and returns a narrow profile payload with explicit `resolved`, `not_found`, `reconciliation_required`, and `identity_conflict` states; it never matches or backfills profiles by email. The web and desktop stores retain a valid Auth session when profile resolution fails and expose the profile state separately. The migration requires the linked provisioner and trigger from the preceding local Auth migration. `supabase/tests/auth_profile_resolution_test.sql` covers resolution states and linkage constraints; this migration is not applied in production.

The local migration `supabase/migrations/20261117110145_migrate_auth_profile_consumers.sql` moves the `users`, `suggestions`, `clips`, and `comments` ownership policies and administrator checks to the Lot 1 resolver. `private.current_profile_id()` is a parameterless RLS helper that returns only the current linked profile's integer ID; authenticated execution is granted only for policy evaluation, and no table-wide or `auth_user_id` SELECT grant is added. Achievement triggers now use the profile's linked Auth UUID and do not backfill historic achievements. Ticket contact-email behavior remains unchanged. R2 image-deletion authorization is handled separately by the durable request workflow described below.

The Auth provisioning migration retains `postgres` as the `SECURITY DEFINER` function owner. Applying `ALTER FUNCTION ... OWNER TO postgres` requires the migration role to own the function (or be able to act as its owner), be permitted to assume `postgres`, and have the necessary schema privileges. The definer therefore runs with the broad privileges of `postgres`, including its RLS-bypass capability; do not treat the function as low-privilege. The new `users_email_lower_key` index supplements the existing exact `users_email_key`: it blocks case-only duplicates and can make index creation fail if such duplicates already exist, but does not normalize stored addresses or change exact-match lookups. Auth e-mail changes are not synchronized to `public.users.email` by this migration.

### Image storage with Cloudflare R2

The web app is built as a static Vite site in `frontend/`; the linked Vercel project's effective Root Directory has not been verified. Its `/api/media` Node function validates the Supabase access token and linked profile before issuing a 60-second PUT URL for the private `nexa-strike-images-staging` bucket. Map and utility images require an admin profile; clip images require a signed-in, non-banned user. A separate staging-only R2 key is used for these URLs. The server verifies the actual format, size, dimensions, and full decode, then writes the valid bytes to the public `nexa-strike-images` bucket with a server-derived opaque key. It reads the published object back and verifies its SHA-256, size, type, and decodability before returning its URL. The maximum image size is 50 MiB; JPEG, PNG, GIF, and WebP are accepted. The client and server send `If-None-Match: *` conditions for staging and publication writes; effective enforcement by R2 has not been verified. The current media handler rejects both `delete` and `discard` actions with HTTP 503, `R2_DELETION_DISABLED`, and `deleted: false`; it neither deletes R2 objects nor enqueues public-image deletion requests. The separate worker source is stored under `frontend/workers/r2-deletion/`, no longer under the local `frontend/api/` directory. Its effective deployment state remains unverified, and it must not be activated while deletion remains disabled.

The upload path is browser-to-private-staging, followed by server-side validation and a server-to-public-bucket write; the browser never receives an R2 public-bucket write URL. The final object key is not disclosed before validation. The current handler does not delete staging objects after invalid uploads or successful publication; `discard` is also rejected, and responses report `r2Cleanup: not_performed`. Staging objects may therefore remain until an effective lifecycle rule removes them. Removing or replacing a database reference does not remove its public R2 object, which may remain publicly readable and orphaned. A failed publication can be retried with the same staging key, and a verified completion can be resumed. A previously observed R2 lifecycle configuration specified expiry of staging objects after 24 hours and abortion of incomplete multipart uploads; its current effective state has not been verified. Image reads use the existing public R2 custom domain; old Supabase Storage URLs and relative storage paths continue to resolve through the existing URL helper. Video uploads remain on their existing Supabase Storage path. Supabase Auth, PostgreSQL, RLS, tickets, favorites, and other application services are unchanged.

#### Media API routing and local setup

The client uses the build-time variables `VITE_MEDIA_API_ENV`, `VITE_MEDIA_API_URL`, and, for staging, `VITE_MEDIA_API_ALLOWED_ORIGINS`. `VITE_MEDIA_API_URL` is required in every environment and must be a complete URL whose pathname is exactly `/api/media`. There is no implicit current-origin or production fallback. A missing, malformed, or environment-inconsistent configuration fails closed before the client retrieves the Supabase access token.

| Client environment | Required routing configuration |
| --- | --- |
| Frontend Vite local | Set `VITE_MEDIA_API_ENV=local` and provide `VITE_MEDIA_API_URL` with an `http:` or `https:` loopback host (`localhost`, `127.0.0.1`, or `::1`) and the exact `/api/media` path. If the browser opens the frontend as `http://localhost:3001`, that is its exact page origin; the Vite config does not pin the host. The local API endpoint and how to start it are **UNKNOWN / TO CONFIGURE**; Vite's repository configuration does not establish a local API endpoint or proxy. |
| Desktop Vite local | Set `VITE_MEDIA_API_ENV=local` and provide the same kind of explicit loopback API URL. The standalone Vite server uses port 3000; the Electron-owned development server tries ports 3000–3006 and binds only to `127.0.0.1`. Opening `http://localhost:3000` or `http://127.0.0.1:3000` gives different exact page origins. The API endpoint and start procedure are **UNKNOWN / TO CONFIGURE**. |
| Preview or staging client | Vercel Preview deployments refuse `presign` and `complete` media actions. A separate staging API must not use the production API or its public R2 bucket; no isolated staging-public-bucket configuration is established here. |
| Production web client | Set `VITE_MEDIA_API_ENV=production` and `VITE_MEDIA_API_URL=https://nexa-strike.com/api/media`. The build must have `MODE=production`, `DEV=false`, and `PROD=true`, and the runtime page origin must be exactly `https://nexa-strike.com`. |

The client rejects contradictory Vite flags and invalid destinations; production is accepted only with the production mode, production-build flags, canonical API URL, and canonical runtime origin. A normal Vite development server has `MODE=development`, `DEV=true`, and `PROD=false`; a production Vite build has `MODE=production`, `DEV=false`, and `PROD=true`. These values do not select the media environment by themselves: `VITE_MEDIA_API_ENV` must also be set explicitly.

The packaged Electron application serves its bundled frontend at `http://127.0.0.1:43127`. The current client policy rejects the production API in this loopback runtime; Electron does not default to the production API. The client can be configured for a loopback `local` API or an explicitly allowlisted HTTPS `staging` API, but the endpoint and operational procedure for either mode are **UNKNOWN / TO CONFIGURE**. Do not infer a supported local endpoint from the packaged app's static-file server.

The current media API uses these server-only variables. Configure them in each Vercel environment where the media API is deployed:

- `CLOUDFLARE_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME` — public bucket (`nexa-strike-images`)
- `R2_STAGING_ACCESS_KEY_ID`
- `R2_STAGING_SECRET_ACCESS_KEY`
- `R2_STAGING_BUCKET_NAME` — private staging bucket (`nexa-strike-images-staging`)
- `R2_PUBLIC_KEY_SECRET` — random secret of at least 32 bytes; keep it stable across key rotations
- `R2_ENDPOINT` — `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
- `R2_PUBLIC_URL` — `https://images.nexa-strike.com`, the Custom Domain on the public bucket only
- `SUPABASE_URL`
- `SUPABASE_ANON_KEY` — the Supabase publishable/anon key, not a service-role key
- `MEDIA_ALLOWED_ORIGINS` — optional comma-separated exact-origin override (no wildcards). When set, this variable replaces the defaults; include each required origin explicitly. The production API rejects `.vercel.app` origins even if they are configured. Never allow `*` or a broad `*.vercel.app` pattern.

The deletion worker is disabled. These variables are reserved for a separately authorized future worker activation and are not requirements for the current media API:

- `SUPABASE_SERVICE_ROLE_KEY` — worker-only; never expose it to Vite or a client
- `CRON_SECRET` — server-only authorization for a future worker schedule

`SUPABASE_URL` above is also used by the worker. Do not configure worker-only credentials as a substitute for the media API's user-scoped authorization.

Create two distinct R2 S3 credentials, each scoped to one bucket only. Both need **Object Read & Write** for the current upload and verification path: staging needs presigned PUT and server read/verification; the handler does not currently clean up staging objects. Public needs server write and read-back verification; public-object deletion is disabled and is not required by the current media handler. Do not grant bucket administration or list permissions to these runtime credentials. Keep `R2_PUBLIC_KEY_SECRET` server-only and stable so retries map to the same opaque public key, even when R2 credentials rotate. The staging bucket must have neither a Custom Domain nor the managed `r2.dev` domain enabled. Do not put R2 credentials or Supabase service-role credentials in any `VITE_` variable. API authorization still requires a valid Supabase token.

The media handler first accepts the browser's presigned PUT into `R2_STAGING_BUCKET_NAME`, validates the uploaded object, and then publishes the validated bytes using `R2_BUCKET_NAME`. It constructs the returned public URL on `https://images.nexa-strike.com`. The handler now refuses `presign` and `complete` actions when `VERCEL_ENV=preview`, and the production API rejects Vercel deployment origins. These local guards prevent normal Preview deployments from publishing through either their own handler or the production API. The effective Vercel values and any custom Preview domains remain unverified; do not add Preview origins to production `MEDIA_ALLOWED_ORIGINS`, and do not treat this local guard as proof of remote configuration.

The migration `supabase/migrations/20261110124102_r2_image_security_hardening.sql` creates a database-backed limit of 10 presigning requests per authenticated user per hour. The existing R2 hardening migrations add reference protection. The additive migration `supabase/migrations/20261117111500_durable_r2_image_deletion.sql` requires the Lot 1/2 Auth and authorization migrations as well as the earlier R2 schema; it defines a JWT-authorized deletion-request path and worker-only claim/finalize RPCs. The worker code claims existing requests, holds a bounded lease, retries transient failures, and rechecks references before finalizing. `service_role` cannot create requests or access the queue directly. These local migrations do not establish hosted database state. The current media API does not enqueue deletion requests: it rejects `delete` and `discard` with `R2_DELETION_DISABLED`, and performs no R2 deletion. The separate worker source is present under `frontend/workers/r2-deletion/`, no longer under `frontend/api/`. Its effective deployment state is unknown; do not activate it while deletion remains disabled. Worker-only credentials are relevant only to a separately authorized future activation. Migrations are not automatically applied to hosted Supabase, and the local migration files do not establish hosted database state. Run the SQL tests with `supabase test db` against an isolated local project before any separately authorized hosted rollout.

There are two separate CORS controls:

- **Media API CORS** controls which browser page origins may call `/api/media`. `MEDIA_ALLOWED_ORIGINS` is a comma-separated list of exact page origins, not API destination origins. When non-empty, it replaces the default list rather than extending it. The defaults are `https://nexa-strike.com`, the packaged Electron origin `http://127.0.0.1:43127`, and the documented Preview origin. The production handler rejects all `.vercel.app` origins, even if configured; Vercel Preview handlers refuse media publication. Do not allow a Preview origin on the production API. For local Vite, use the actual browser origin: for example, `http://localhost:3001` for the frontend if opened as localhost, or `http://127.0.0.1:<selected-port>` (3000–3006) for Electron-owned Desktop development. Desktop listens only on loopback; a LAN address is not available. Neither development server origin is in the defaults.
- **R2 bucket CORS** controls the browser PUT to the presigned staging-bucket URL. It must allow the exact page origins that perform those uploads. The documented production origins are `https://nexa-strike.com` and `http://127.0.0.1:43127`; do not add Preview origins to production bucket CORS while Preview publication is disabled. A separate staging bucket/domain is not established. For local development, the exact origin is not pinned by the repository configuration and must be determined before configuring the bucket.

`VITE_MEDIA_API_ALLOWED_ORIGINS` serves a third, client-side purpose: for staging it lists exact HTTPS origins of the API destination the client may call. It does not configure API CORS or bucket CORS. Never use wildcard origins in any of these allowlists.

The origins and bucket settings above describe the repository's documented configuration, not verified live Vercel or Cloudflare settings.

Allow only `PUT` and the headers used by the signed upload. The existing public bucket's CORS is unchanged for the currently deployed uploader; after the new API is deployed and confirmed, its browser PUT allowance can be removed. For production-only access, the staging policy shape is:

```json
[
  {
    "AllowedOrigins": ["https://nexa-strike.com", "http://127.0.0.1:43127"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type", "Cache-Control", "If-None-Match"],
    "MaxAgeSeconds": 600
  }
]
```

Do not use wildcard origins in production. `Content-Length` is signed by the presigned request but is browser-controlled and should not be manually set or required in the CORS preflight allowlist. A previously observed staging lifecycle rule expired objects after 86,400 seconds, but its effective current state is unknown; do not rely on it as proof of cleanup. Do not attach public domains or change an expiration rule without reviewing the cleanup impact.

#### Inventory and migrate existing images

The repository does not contain a live Storage inventory or bucket policies. Before copying, run the migration inventory against the intended Supabase project using a temporary local shell with a Supabase service-role key (never configure that key in Vercel):

```powershell
cd frontend
$env:SUPABASE_URL = "https://your-project.supabase.co"
$env:SUPABASE_SERVICE_ROLE_KEY = "your-service-role-key"
npm run migrate:images
```

The default run is read-only and writes `r2-migration-report.json`, including bucket visibility, object counts/bytes, database references, content hashes/duplicates, and unsupported or private objects. Root-relative paths and app-local `images/` and `uploads/` paths are excluded from Supabase Storage references; absolute URLs on other origins, including R2, are excluded as well. It downloads supported images from public buckets to verify file signatures and identify identical content; it does not write to either storage or the database. Review that report and the Supabase Dashboard's bucket policies before proceeding. Objects in private buckets are intentionally skipped: the configured public R2 Custom Domain cannot preserve per-object private access. Leave those objects and their database URLs in Supabase; the existing URLs remain usable. Do not make a private bucket public to migrate it.

After confirming the destination bucket and the report, configure the six R2 variables in that same local shell and run:

```powershell
npm run migrate:images -- --apply
```

The apply mode copies supported images from public Supabase buckets to deterministic `legacy/<bucket>/<path>` keys, verifies each destination by reading it back and comparing its checksum, and only then updates matching database references. It never removes source objects. Re-running it safely retries failures and skips matching destination objects; conflicting destination contents are reported as failures. Keep the report for the migration record and inspect failures before retrying. Do not run `--apply` until the inventory and access model have been reviewed.

The database-backed upload limiter is global across Vercel instances and implements a per-user hour window. Existing public Supabase images and private-bucket objects remain untouched; private buckets continue to be skipped by migration.

### Ticket system

On the website, tickets and their replies are stored in Supabase. Administrators manage them at `/admin/tickets`; signed-in users can find their tickets at `/my-tickets`. A ticket submitted without an account can be linked to the user's account after they sign in or register with the same verified email address.

To enable the system in a Supabase project:

1. Link the correct project with `supabase link`, then review and apply the migration with `supabase db push --linked`.
2. Configure the `HCAPTCHA_SECRET` secret in **Supabase Dashboard → Edge Functions → Secrets** (or with `supabase secrets set HCAPTCHA_SECRET=<secret>`). Never put this secret in the frontend or in the repository.
3. Deploy the Edge Function with `supabase functions deploy create-ticket`.

Public ticket creation goes through this function, which verifies hCaptcha on the server. Supabase keys remain managed by the Edge environment; no `service_role` key is needed in the frontend.

## Useful scripts

- `scripts/set-version.js`: synchronizes the version across subprojects; the `--bump` option increments the release version
- The `dev` and `start` commands keep the current version; the `build` commands increment the version before compiling
- `backend/init-db.js`: database initialization script

## Contributing

Contributions are welcome! Open an issue to suggest an improvement or submit a pull request with a clear description of the changes.

## License

See `package.json` for license information.
