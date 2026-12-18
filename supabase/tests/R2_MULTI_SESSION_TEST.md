# Durable R2 deletion concurrency test

> **Current scope:** the dedicated PostgreSQL container and internal network already exist; the harness has not been run. The host port `55439` is not published or used. The client must join only `nexa-r2-concurrency-55439-net`; do not start, stop, recreate, or remove the database container, network, or volume.

This opt-in integration harness uses independent PostgreSQL connections to exercise the durable R2 deletion RPCs and the reference trigger under transaction contention. It is not a substitute for pgTAP authorization tests, and a passing run is not production approval.

## Préflight client interne (lecture seule)

Use only the isolated project `nexa-r2-concurrency-55439`, database container `supabase_db_nexa-r2-concurrency-55439`, internal network `nexa-r2-concurrency-55439-net`, and database `nexa_r2_concurrency_test`. Do not use the repository's existing Supabase project, the `nexastrike-auth-user-id-test` stack, port `54322`, a hosted project, or any production resource. Do not use `supabase start`.

The configured client endpoint is the Compose service alias `db:5432`, intended to be reachable only from the dedicated internal network. The database container does not need a published host port. This preflight is read-only and deliberately checks neither a host port mapping nor a host listener. Static inspection of Compose does not prove the live alias, endpoint IP, or network identity; the following checks must be run separately before any authorized launch:

```powershell
$container = 'supabase_db_nexa-r2-concurrency-55439'
$network = 'nexa-r2-concurrency-55439-net'
$actualName = docker inspect --format '{{.Name}}' $container
if ($LASTEXITCODE -ne 0) {
  throw 'Could not inspect the dedicated database container'
}
$composeProject = docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' $container
$composeService = docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' $container
if ($LASTEXITCODE -ne 0 -or
    $actualName -cne "/$container" -or
    $composeProject -cne 'nexa-r2-concurrency-55439' -or
    $composeService -cne 'db') {
  throw 'Unexpected database container/project identity'
}

$networkJson = docker network inspect --format '{{json .}}' $network
if ($LASTEXITCODE -ne 0) {
  throw 'Could not inspect the dedicated network'
}
$networkInfo = $networkJson | ConvertFrom-Json
if ($networkInfo.Name -cne $network -or
    $networkInfo.Driver -cne 'bridge' -or
    -not $networkInfo.Internal -or
    -not $networkInfo.Attachable -or
    $networkInfo.Labels.'com.docker.compose.project' -cne 'nexa-r2-concurrency-55439' -or
    $networkInfo.Labels.'com.docker.compose.network' -cne 'isolated') {
  throw 'Unexpected network name, driver, isolation, attachability, or Compose labels'
}

$dbNetworksJson = docker inspect --format '{{json .NetworkSettings.Networks}}' $container
if ($LASTEXITCODE -ne 0) {
  throw 'Could not inspect the database network endpoint'
}
$dbNetworks = $dbNetworksJson | ConvertFrom-Json
$networkNames = @($dbNetworks.PSObject.Properties.Name)
if ($networkNames.Count -ne 1 -or $networkNames[0] -cne $network) {
  throw 'The database container must be attached only to the dedicated network'
}
$endpointProperty = $dbNetworks.PSObject.Properties[$network]
if ($null -eq $endpointProperty) {
  throw 'The database container has no endpoint on the dedicated network'
}
$endpoint = $endpointProperty.Value
if ($endpoint.NetworkID -cne $networkInfo.Id -or $endpoint.Aliases -notcontains 'db') {
  throw 'The database endpoint network ID or db DNS alias does not match'
}
$serverAddress = [string]$endpoint.IPAddress
$parsedServerAddress = $null
$validServerAddress = [System.Net.IPAddress]::TryParse(
  $serverAddress,
  [ref]$parsedServerAddress
)
if (-not $validServerAddress -or
    $parsedServerAddress.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
  throw 'The dedicated database endpoint does not have a valid IPv4 address'
}
$env:NEXA_R2_CONCURRENCY_TEST_SERVER_ADDR = $serverAddress
```

This review did not execute the preflight, so it does not validate the current Docker runtime.

The harness requires explicit project/container confirmation values and rejects the existing stack identifier. Its internal mode accepts only `db` at port `5432`; it requires the inspected database endpoint IPv4 address and compares it with PostgreSQL's `inet_server_addr()`. It also checks `current_database() = nexa_r2_concurrency_test`, `current_user = session_user = postgres`, and `inet_server_port() = 5432`. The hostname setting is allowlisted; arbitrary hosts and ports are refused.

Both authorized endpoint modes require the same password-free URI and the file `/run/secrets/postgres_password`; the harness has no URI-password or password-environment fallback. It never prints the file contents and neutralizes `PG*` variables before connecting. The current internal client mounts only the PostgreSQL secret read-only; never mount `gotrue_jwt_secret`.

The harness acquires its exclusive advisory lock and repeats the identity/schema/queue preflight before writing fixtures. Host-side `psql` commands using `127.0.0.1:55439` are not applicable because the host port is not published.

## Ancien mode loopback

The harness still allowlists `127.0.0.1:55439` for compatibility, but this is not the internal-client mode and is not used by the command below. It also requires `/run/secrets/postgres_password`; a Windows host process does not have that container path. Do not select loopback for this workspace unless a separately approved execution environment provides both the exact loopback endpoint and the mounted secret file. The current client must use `db:5432`.

## Preparing the target database

The target must already contain the reviewed Supabase Auth schema, project roles, application baseline, R2 migration chain, functions, and triggers. The harness never creates a database or modifies schema. Host-side provisioning instructions using `127.0.0.1:55439` do not apply to this internal-only network and are intentionally not provided here. Any future database creation or restore requires a separately approved procedure using a client attached only to the dedicated internal network; never use `supabase start` or terminate sessions to force a template clone.

A same-cluster template copy does not copy cluster-wide roles. A dump/restore requires validation of extension availability, ownership, grants, Auth compatibility, migration history, and the resulting schema. Neither method is authorized or executed as part of this harness setup.

The dedicated database must have no application, worker, producer, or other test run concurrently manipulating either deletion queue. The harness's advisory lock serializes harness instances only; it cannot stop external clients or workers.

## Harness preflight, scenarios, and diagnostics

The harness takes a fixed, exclusive session-level advisory lock as its first SQL statement. If it cannot acquire the lock, it stops without running preflight queries or cleanup. It holds that lock through preflight, scenarios, and cleanup. It then verifies the database, roles, server identity, required Auth/profile/reference/queue tables and columns, RPCs, trigger functions, enabled insert triggers, and empty deletion queues. These read-only checks precede fixture writes.

The independent sessions cover:

1. Request holding the URL lock while claim skips it, followed by claim after commit.
2. Claim holding the URL lock while a same-URL request waits and observes `processing`.
3. Finish holding the URL lock while a request waits and observes `completed`.
4. Two overlapping claim transactions, asserting only one receives the request.
5. Finish demonstrably waiting while its lease is valid, then the lease expiring before the blocker is released; finish must return `lease_lost`.
6. Lease reclamation with a new token and rejection of the old token.
7. Reference insertion winning the URL lock before request, and request winning first so the insert fails with SQLSTATE `55000`.

Each connection has bounded connect, query, statement, lock, and idle-transaction timeouts. Expected waits are checked through `pg_stat_activity`. Diagnostics distinguish connection/authentication and identity failures, deadlocks (`40P01`), statement timeouts (`57014`), lock timeouts (`55P03`), harness observation timeouts, functional assertion failures, and `lease_lost` results. Original PostgreSQL SQLSTATE values are retained.

## Explicit invocation

Starting the temporary client and running the harness requires explicit authorization; the inspection block above is read-only. After that preflight and separate authorization/preparation of the target schema, run this from the repository root. The harness verifies that both queues are empty under its advisory lock before writing fixtures. `--pull=never` prevents an implicit image pull, and the image must already be present locally. The client has one network only; the code, installed dependencies, and password file are read-only mounts. The command does not mount the repository root, `.env` files, or `gotrue_jwt_secret`.

```powershell
$repoRoot = (Get-Location).Path
$isolatedRoot = Join-Path $env:LOCALAPPDATA 'NexaStrike-R2-Concurrency-55439'
$harnessPath = Join-Path $repoRoot 'supabase\tests\r2_image_deletion_concurrency.cjs'
$nodeModulesPath = Join-Path $repoRoot 'node_modules'
$passwordPath = Join-Path $isolatedRoot 'secrets\postgres_password'
$image = 'node:22-alpine'
$inputsMissing = (-not (Test-Path -LiteralPath $harnessPath -PathType Leaf)) -or
  (-not (Test-Path -LiteralPath $nodeModulesPath -PathType Container)) -or
  (-not (Test-Path -LiteralPath $passwordPath -PathType Leaf))
if ($inputsMissing) {
  throw 'Harness, installed node_modules, or isolated PostgreSQL password file is missing'
}
docker image inspect --format '{{.Id}}' $image | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw 'The Node image is not cached locally; do not pull it for this isolated run'
}
if (-not $env:NEXA_R2_CONCURRENCY_TEST_SERVER_ADDR) {
  throw 'Run the read-only network verification block above and set the inspected server address'
}

docker run --rm --pull=never --network $network --read-only `
  --mount "type=bind,source=$harnessPath,target=/app/r2_image_deletion_concurrency.cjs,readonly" `
  --mount "type=bind,source=$nodeModulesPath,target=/app/node_modules,readonly" `
  --mount "type=bind,source=$passwordPath,target=/run/secrets/postgres_password,readonly" `
  --env "NEXA_R2_CONCURRENCY_TEST_PROJECT_ID=nexa-r2-concurrency-55439" `
  --env "NEXA_R2_CONCURRENCY_TEST_CONTAINER_NAME=supabase_db_nexa-r2-concurrency-55439" `
  --env "NEXA_R2_CONCURRENCY_TEST_CONFIRM=YES_I_CREATED_THE_ISOLATED_DATABASE" `
  --env "NEXA_R2_CONCURRENCY_TEST_DATABASE_HOST=db" `
  --env "NEXA_R2_CONCURRENCY_TEST_DATABASE_URL=postgresql://postgres@db:5432/nexa_r2_concurrency_test" `
  --env "NEXA_R2_CONCURRENCY_TEST_SERVER_ADDR=$($env:NEXA_R2_CONCURRENCY_TEST_SERVER_ADDR)" `
  $image node /app/r2_image_deletion_concurrency.cjs
```

The service alias `db` resolves inside the dedicated project network. The password stays in the mounted file, not in command arguments or environment variables. `--rm` removes only the temporary client container after it exits. This harness command does not start the database, run migrations, or use Compose. Do not execute it until explicitly authorized and all preconditions above are met. No Docker, PostgreSQL, migration, or harness command in this document has been run as part of this preparation.

## Cleanup and interruption limits

The harness records only positively returned Auth inserts, RPC request IDs, and map inserts. Cleanup filters queue rows by URL, request ID, Auth user ID, and profile ID; map rows by URL and the exact generated fixture name; and profile/Auth rows by generated ID and email. It does not delete legacy-queue rows because the harness never creates them. There is no `TRUNCATE`, reset, or unfiltered delete. URL and identity collisions are checked before use.

SIGINT and SIGTERM trigger a controlled unwind: blocked transactions are released in dependency order, confirmed fixtures are cleaned while the exclusive session lock is held, and the process exits with the corresponding signal status. A forced kill, machine failure, or lost database connection can prevent cleanup; committed test rows may remain. In that case, do not broaden cleanup—inspect only the dedicated database and remove positively identified harness fixtures under owner supervision.

A harness run is still required to assess the concurrent behavior. Static checks do not prove that the R2 deadlock risk is resolved, and passing tests would not constitute functional approval or production approval.
