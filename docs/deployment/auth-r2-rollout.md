# Auth and R2 rollout controls

This document describes repository-side prerequisites only. It does not confirm the
production Supabase migration history, Vercel project settings, or Cloudflare R2
state, and it does not authorize a migration or deployment.

## Auth profile reconciliation

- New Auth users are provisioned by `private.handle_new_user()` and linked only
  through the Auth UUID supplied by the enabled `auth.users` insert trigger. The
  function is owned by the isolated, non-login
  `nexa_strike_profile_provisioner` role; the role is not granted to API roles,
  and only the trigger provisioner may create a non-null `auth_user_id` link.
- The forward-only hardening migration checks the trigger definition, the
  handler's exact body and execution attributes, the transitive profile and
  administrator resolver definitions, their grants, and the provisioner role's
  isolation and object privileges. It checks the Auth UUID-link guard and
  provisioning-context functions and their installed triggers as well, and
  rejects any additional user-defined `auth.users` INSERT trigger. The
  policy-checker function body and execution context are fingerprinted too.
  The migration checks the complete policy definitions on the six protected
  public tables and blocks if any expected
  function body, trigger, policy, command, role, expression, permissive mode,
  or forced-RLS setting differs from the reviewed contract.
- A later forward-only guard rejects partitioned protected roots and any
  PostgreSQL inheritance descendant of the six protected public tables.
  Partitioning and table inheritance are intentionally unsupported: the
  policy contract does not attempt to validate child-table ACLs or direct
  access paths. This guard does not retroactively protect earlier migrations;
  verify the protected-table topology before applying any earlier migration
  that relies on the prior policy contract.
- Existing profiles are not linked by email. A verified email match still returns
  `reconciliation_required`; an ambiguous or conflicting identity stays blocked.
- Before a rollout, obtain aggregate counts of unlinked profiles, Auth users
  without a linked profile, and normalized duplicate profile emails. Do not export
  email addresses or use email equality as proof of ownership.
- Reconcile one case at a time through an owner-approved identity verification
  process. Verify the Auth subject, intended business profile, and current role
  independently. Preserve an audit record. Do not grant admin access as part of
  the reconciliation procedure.
- Duplicate normalized emails must be reviewed before the unique index migration
  can proceed. The migration preflight reports only the number of conflicting
  groups and does not print addresses.
- Do not use email matching to repair historical achievement ownership. The
  legacy `20261014114037_add_extended_achievements.sql` contains `lower(email)`
  lookups in trigger functions and backfills. When several Auth rows match one
  profile, a `SELECT INTO` has no deterministic ordering, and the bulk backfills
  can associate an achievement with every matching Auth UUID. Do not rerun or
  rewrite that historical migration, and do not delete or reassign existing
  achievements automatically. Aggregate candidate counts, then require an
  owner-approved identity decision for each ambiguous association before any
  separate forward-only data correction.

## R2 deletion queue transition

The durable-queue migration copies legacy `pending` requests into
`private.r2_image_deletion_requests`, preserving their URL, Auth requester, and
request time. The follow-up hardening migration reconciles every legacy state:

- `pending` requests are inserted into the durable queue, or reconciled with an
  existing row. A conflicting durable `failed` request reuses its `request_id`,
  becomes claimable again, and has its prior failure/attempt/lease snapshot
  retained in the transfer ledger.
- `completed` legacy requests are retained in the old table and represented as
  durable `completed` tombstones so the URL cannot be reused. A completed legacy
  row without `completed_at` blocks the migration for owner review rather than
  receiving an invented completion time.
- Requester/profile linkage is never guessed: a profile ID is recorded only
  when the requester already has an exact `auth_user_id` link.
- A ledger keyed by URL preserves the source identity and makes repeat imports
  idempotent. The importer takes a table lock, reconciles existing rows, then
  installs an `AFTER` trigger before releasing that lock. Legacy producers
  waiting on the lock are captured after it is released.
- `finish_r2_image_deletion_request()` takes the legacy-table `ROW EXCLUSIVE`
  lock before the per-URL advisory lock, matching the import and legacy-trigger
  order. This prevents the database lock inversion between import and a
  concurrent finish; lease validation occurs after both locks are acquired.
- New references remain blocked by durable `pending`, `processing`, `completed`,
  or `failed` requests. The durable worker treats an already-absent R2 object as
  an idempotent success.

Before applying that migration in any environment:

1. Stop or drain all old media workers and clients that can call the legacy RPCs.
   The durable-queue migration revokes their database access and leaves
   fail-closed stubs, but cannot stop a worker that already fetched a request or
   prevent an already-running process from performing an external R2 deletion.
   Verify the worker drain separately before import; database lock ordering is
   not proof of external-worker quiescence.
   The owner must confirm, with timestamped evidence, that old and new workers
   are drained, no external deletion operation is still in flight, and the
   scheduled worker/producer paths cannot restart during import. Use deployment
   instance/replica state and worker/job telemetry or logs as available, and
   account for the maximum operation lifetime only when it is known. A SQL lock
   cannot prove this external state. If drainage or the maximum in-flight
   lifetime cannot be verified, do not run the import; preserve both queues
   unchanged and ask the owner to decide the safe operational stop/recovery
   procedure before retrying.
2. Review aggregate counts of legacy `pending` and `completed` rows, including
   completed rows missing `completed_at`. The migration locks the legacy table
   and captures producers blocked by the lock, but it cannot drain an old worker
   that already fetched a request or coordinate an external deployment.
3. Keep the legacy table and its request history; do not delete or rewrite it
   during the rollout. Verify the transfer ledger, durable state counts, and
   source-to-ledger identity after import.
4. Confirm the new worker is deployed and can claim, delete idempotently, and
   finalize a lease before re-enabling deletion requests.
5. Keep `failed` URLs blocked from new media references. A failed worker attempt
   can have an uncertain object outcome; reconciliation retries the same durable
   request identity instead of allowing the URL to be reused.
6. Before applying `20261202151100_atomic_r2_legacy_transfer.sql`, inspect the
   effective target ACLs in an authorized isolated environment. The migration
   checks selected `INSERT`/`UPDATE` grants and legacy RPC execution for
   `anon`, `authenticated`, and `service_role`; it does not prove all direct
   table privileges or `private` schema access. Check `SELECT`, `INSERT`,
   `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, and `TRIGGER` on
   `private.r2_image_deletions`, `USAGE` on `private`, and `EXECUTE` on every
   legacy `begin_r2_image_deletion` and `complete_r2_image_deletion` overloads
   for `PUBLIC`, `anon`, `authenticated`, `service_role`, and every custom
   login/worker role or membership path present on the target. The repository
   migrations do not establish the legacy table's effective ACLs. The reviewed
   four-argument `begin_r2_image_deletion(text, uuid, text, boolean)` overload is
   explicitly granted to `service_role` by
   `20261114103506_secure_r2_image_deletion_rpc.sql`; production currently has
   that grant. The durable-queue migration revokes it and replaces the legacy
   RPCs with fail-closed stubs, but cannot stop a worker that already fetched a
   request. Check the effective grants for every role and membership path before
   transfer. Any additional or unexplained direct or inherited ability to access
   the legacy queue or execute a legacy RPC is a stop condition. Do not repair
   ACLs by blanket revocation; obtain an owner-approved disposition first.

The corrections are new forward-only migrations; do not edit an earlier
migration that may already be recorded as applied. Some correction migrations
use a single PostgreSQL `DO` statement, but do not assume that a whole file is
atomic when it contains statements outside that block. Confirm the selected
runner's transaction behavior. If an earlier migration commits and a later one
fails, inspect the target state and retry only the failed migration after
confirming its preconditions. The repository does not establish the remote
migration ledger or the runner version. Reconcile both before deployment.
Production's legacy queue was inspected and contains no rows. No R2 objects were
deleted or used as test objects, and the PostgreSQL concurrency and pgTAP tests
have not been run.

Production readiness remains blocked. The remote migration ledger records
`secure_r2_image_deletion_rpc` as `20261214103629`, while its local migration
file is named `20261114103506_secure_r2_image_deletion_rpc.sql`; other local
migrations also have remote version/name drift. The durable queue and required
RPCs are not installed. Do not push or replay the local migration directory
until each remote ledger row has been reconciled with its local SQL. The
Supabase CLI v3 is local-first, and the available CLI credential is not
authorized for `whoami`; the project's current plan does not support isolated
database branches. No migration, database repair, deployment, or R2 object
deletion was performed.

## Vercel project alignment

The repository layout supports the frontend Vercel application with project root
`frontend/`: that directory contains `vercel.json`, the `build` output, and the
API handlers. The R2 worker has a deployable entry point at
`frontend/api/r2-deletion.js`; `frontend/vercel.json` now schedules it daily at
03:00 UTC. The media API now queues public-image deletion requests through the
authenticated Supabase RPC and limits `discard` to the authenticated owner's
staging object. These changes are local and have not been deployed. The
repository-root `vercel.json` is not equivalent.

The production Vercel project Root Directory was confirmed as `frontend/`.
The active deployment predates the local worker route, Cron schedule, and
production environment-variable updates; it does not contain these changes.

The frontend imports runtime modules from the repository-level `shared/`
directory. A Vercel project rooted at `frontend/` must include source files
outside that Root Directory in its build. This repository does not control that
project setting. The frontend `vercel.json` excludes `/api/` from SPA rewrites;
the root configuration now uses the same exclusion but is not a supported
substitute for the `frontend/` Root Directory because the media function is
located under `frontend/api/`.

The configured build command runs Vite directly rather than invoking npm's
`prebuild` hook. The Web footer now reads its release version from
`frontend/package.json`; update that version intentionally rather than relying
on a deployment-time version bump.

Server-side environment variable names used by the media handler and worker:

- Media API: `SUPABASE_URL`, `SUPABASE_ANON_KEY`.
- Worker invocation: `CRON_SECRET`.
- Worker Supabase client: `SUPABASE_URL`,
  `SUPABASE_SERVICE_ROLE_KEY`.
- R2 public bucket: `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`,
  `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_ENDPOINT`, `R2_PUBLIC_URL`.
- R2 staging and signed public keys: `R2_STAGING_BUCKET_NAME`,
  `R2_STAGING_ACCESS_KEY_ID`, `R2_STAGING_SECRET_ACCESS_KEY`,
  `R2_PUBLIC_KEY_SECRET`.
- API CORS: optional `MEDIA_ALLOWED_ORIGINS`, a comma-separated exact-origin
  override. Production requests from `.vercel.app` origins are rejected even
  when the origin is present in this list.

This list covers server-side runtime variables only. The client-side Vite media
routing variables (`VITE_MEDIA_API_ENV`, `VITE_MEDIA_API_URL`, and
`VITE_MEDIA_API_ALLOWED_ORIGINS`) are build-time settings and must be configured
separately for each client environment. See the [README media API routing and
local setup](../../README.md#media-api-routing-and-local-setup). This repository
does not establish the effective Vercel environment values.

The media handler rejects image `presign` and `complete` actions when Vercel
sets `VERCEL_ENV=preview`; the production handler rejects `.vercel.app` request
origins. This fails closed for Preview publication without changing the
production upload path. It does not prove that the linked Vercel project's
environment settings are correct, nor does it provide a staging public-bucket
architecture.

These are server-side variables; never expose their values in logs, browser
bundles, command output, or deployment documentation. Confirm presence and scope
through the authorized Vercel settings UI without displaying or copying values.
The required production environment-variable names, including `CRON_SECRET` and
`SUPABASE_SERVICE_ROLE_KEY`, are present in Vercel Production; their values were
not accessed. Those updates postdate the active deployment. The active
production deployment has no worker route or Cron, and the Cloudflare account
has no deployed Worker scripts. The durable queue is absent, so the local API
and worker must not be deployed or invoked yet. Before rollout, reconcile and
apply the database migrations, verify their resulting schema, RPCs, and ACLs,
then deploy the frontend and confirm the worker schedule and authorization
behavior. Do not delete a real user image as a smoke test.

## Migration history and policy review

The local application baseline in `backend/database.sql` is outside the
Supabase migration registry. Production is PostgreSQL 17.6 and healthy. The
required base tables/functions and unique indexes for the durable migration's
initial checks exist, but the durable queue does not. Confirm each migration's
remote ledger status, effective schema, required roles/functions, and policies
before applying it; do not replay SQL based only on local filenames.

The historical `20261012075726_secure_admin_authorization.sql` migration drops
all policies on six public tables before recreating its own policy set. Its effect
depends on the actual pre-migration policy inventory. This historical file was
not rewritten during the remediation because its applied state is unknown;
review its checksum and target policy inventory before any rollout. Do not treat
the repository change set or a local test as proof that production has the same
policy state.
