# Deployment and recovery gates

The [Sydney pilot](https://icaan.io) was reachable on 19 December 2026. The [WP1 test record](wp1-verification.md) distinguishes the deployed build from local changes. The dated rehearsals below describe earlier versions. ICAAN uses a separate identity project and an application database.

## Release environments

[Production CI/CD and host configuration](../deploy/README.md).

Test changes locally using Compose. Public CI has no production job or credentials. See the [optional job template](../deploy/production-job.yml.example) for an example operator deployment following successful checks.

Use a PostgreSQL client of the production server major version for backup. Configure a libpq service with verified TLS to the production database (or an authenticated private tunnel), a backup identity with complete dump access, and a protected password file. Set `PGSERVICE`, `BACKUP_DIR` and `BACKUP_RECIPIENT` locally, then run `scripts/production-copy.sh backup`. Store the GPG private key separately from the encrypted dump. After starting the initialized local Compose database with matching extensions and roles, run `scripts/production-copy.sh restore /absolute/path/to/file.dump.gpg`. Export the printed name as `ICAAN_COPY_DATABASE` and run `docker compose -f docker-compose.yml -f deploy/local-copy.compose.yml --profile app up -d --build --wait api web`. The copy override pins browser API traffic to localhost and uses a separate optional `ICAAN_LOCAL_MAPBOX_TOKEN` for the basemap. Its default is empty. The restored database contains production data and belongs on an access-controlled, encrypted local disk.

On 28 November 2026 the encrypted copy workflow was exercised end to end using the local map database as the source. After restore, the API and web venue page both returned a name changed only in the restored copy. The source kept its original value. The 9 December migration record subsequently reported an encrypted backup and local restore.

## Credentials and privileges

Use separate preview/production databases and provider projects. The API login is a member of `icaan_api` and owns no application tables; never use the migration/archive owner login in the web/API. Apply migrations as a separate administrative step, transactionally, with a backup and restore rehearsal. `scripts/migrate.sh` is local-only and targets the Compose database; do not repurpose it for a production URL.

Mapbox uses a public, URL-restricted token in the web build. Geoapify credentials and identity-adapter settings remain server-only; the web server and Go API each need their documented identity configuration. The API host should use the database's private/TLS endpoint in the same confirmed region. A production WEB_ORIGIN is an explicit HTTPS origin. Keep the archive credential separate and restricted to the private archive bucket. Restrict exported raw data to authorised tenant requests; never expose a public bucket.

## Historical migration and cutover checklist

1. Measure both database layouts at the required retention scale; reconcile Timescale/RLS limitations and total cost with backups/tax/egress.
2. Confirm region availability and API/database latency. Rehearse backup and restore locally before enabling the direct production release.
3. Run migrations, create restricted service roles, import approved records, and reconcile source identities/device assignments and raw/latest/history counts.
4. Deploy the Go container to the selected Sydney host; configure health checks, logging and origin. Deploy the Next/OpenNext build with the correct public API origin and restricted Mapbox token.
5. Verify TLS, auth expiry/revocation, RLS, public cache isolation, WebSocket reconnect, moderation, quotas and provider outages in that environment.
6. Run mixed load and physical browser journeys in the deployed region; verify cost alarms and service quotas. Alerts are not hard spend caps.
7. Shadow read traffic and compare public snapshots/details/history. Cut over only after rollback routing and identity compatibility are rehearsed. Existing AirSpot remains the rollback destination.

## Archive and exports

Run `services/archive/archive.py` as a scheduled, independently credentialled job. It streams sealed raw chunks to Parquet, reads the object back and checks SHA-256 and row count, refreshes summaries, records a manifest, then drops the verified raw chunk. It has no unconditional retention policy. Failed read-back must alert and retain online raw data. Keep failure logs/metrics and monitor archive lag before disk fills.

The local test proves checksum rejection, database retention, successful Parquet round-trip, summary preservation and staging restore using an in-memory object-transport double. Actual S3 access, remote throughput, whole-instance recovery and tenant-authorised asynchronous export delivery are still pending. Never treat that local test as verified cloud disaster recovery.

Do not run administrative historical imports concurrently with archival deletion. Ordinary ingestion rejects readings older than 364 days by default. The online window is 365 days. See [retention and expiry controls](wp2-verification.md#retention-and-expiry). Archive manifests and long-lived summaries need backups too. Device/event deduplication records currently remain online; their growth must be included in sizing before release.

## Identity and moderation

The adapter validates existing AirSpot bearer tokens against the configured identity provider. Preserve stable subject-to-organisation mappings. An organisation owner can approve a specific measurement with `POST /api/v1/measurements/{id}/approval`, supplying deviceId and observedAt; the database checks owner membership and organisation context. Device tokens cannot moderate. Approval does not change a venue's private/public status. Full existing-account migration and moderation UI are not yet rehearsed/delivered.

## Outstanding acceptance work

- Full 129.6-million-event layouts and metadata growth. The corrected historical one-hour local baseline passed at `1039466`; current/deployed capacity and realistic historical scale remain open.
- Physical mobile and deployed-region commit-to-visible-paint verification.
- 240 independently verified address/venue searches; external search latency remains above target in the local smoke sample.
- Actual S3 archive/recovery, tenant export queue/delivery and account migration rehearsal.
- Measured cost worksheet including storage/backup/egress/archive growth/tax within the agreed operating target.

## Local recovery rehearsal

Run `python scripts/rehearse-restore.py` with the archive Python requirements installed and local Compose running. It reads local credentials from the ignored `.env`, clones only `icaan_test` into a uniquely named temporary source, seeds labelled synthetic reviewer/identity fixtures there, and takes a consistent exported snapshot. It restores into a second unique temporary database and removes both databases afterwards. The original `icaan_test`, local preview database and hosted identities are unchanged. The test clone requires `icaan_test` to have no active connections; finish other database tests first rather than forcibly disconnecting them. Artifacts remain under ignored `artifacts/`; the report is `artifacts/restore-rehearsal.json`. It refuses tables above 50,000 rows to avoid an accidental large local run.

Coverage comes from the PostgreSQL catalog: all `app` base/partition-root tables plus `public.schema_migrations`, including tables added by later migrations. The verifier compares the complete table inventory, counts and logical row fingerprints; it does not rely on a fixed table list. Restored checks exercise tenant RLS, public read access, reviewer/ordinary-user authorization, active/revoked identity resolution and denial of direct runtime access to protected permission tables. Deliberate deletion of a reviewer and identity links, and omission of a new fixture table, must each make verification fail; every fault is rolled back in the throwaway restored database.



The restore follows Timescale's [logical backup sequence](https://www.tigerdata.com/docs/deploy/self-hosted/backup-and-restore/logical-backup), including pre/post-restore calls and serial restore. It is not a production restore command. Production rehearsal must also recover roles, secrets, object storage and application connectivity on an independent target.

API startup rejects direct or membership-acquired application-table ownership and superuser/BYPASSRLS privileges. Integration tests exercise direct ownership, owner-role membership and BYPASSRLS-role membership. Keep migration/archive credentials separate even if normal requests appear to work with them.

## Accounts and community observations

[Cognito](../deploy/README.md#cognito-sign-in) provides email and Google sign-in via a public authorization-code client, short-lived state and PKCE. The web server keeps credentials in HttpOnly cookies. PostgreSQL controls memberships and reviewer permissions. Removing a browser session does not change a user's ownership or source credits.

## Publication policy

- **Community readings.** A guest or account may submit any one or more of CO₂, temperature, relative humidity and PM₂.₅ in the map dialog. Local setup and Compose set `AUTO_APPROVE_SUBMISSIONS=true` for immediate publication of new readings. For standalone processes set the flag explicitly. With it disabled ordinary readings await independent review. Corrections require review. Notes and images stay private. Keep `app.submissions` and photos in backup and privacy planning. See [limits and review](community-review.md).
- **Organisations.** Keep `AUTO_APPROVE_ORGS=false`. An [operator-appointed reviewer](reviewer.md) approves applications. Signing up alone does not give an account review privileges.
- **Sensors.** Device batches require CO₂, a valid credential and an assignment covering the observation time. The owner assigns a public venue and decides whether to approve each reading or publish automatically. The community setting does not control batches. See the [sensor guide](airgradient.md).

See the [dated verification record](wp1-verification.md) for the scope of hosted identity tests. Recheck your own provider and delivery before rollout.

## Password recovery

Use the managed Cognito login page for email codes and password recovery. Test delivery through SES with a verified address. Old recovery callbacks cannot set an iCAAN session.

## API shutdown and restart

The server now waits for both HTTP shutdown and live-stream cleanup before returning from its main run function. SIGTERM stops new HTTP acceptance, permits up to 15 seconds for active handlers to finish, and closes existing live connections with WebSocket code 1001 (Going Away). Live handlers register under the same mutex that marks the server as draining, preventing new registrations while the shutdown wait is active. If the drain deadline expires, HTTP connections are force-closed and live contexts/connections are cancelled. Revision polling remains active during the drain and is stopped before closing the database pool. The prepared Fly configuration's 20-second kill timeout leaves five seconds beyond this application drain; actual provider lifecycle behaviour remains unverified.

Six database-free tests pass with Go's race detector: an in-flight request retains its success response, the server waits for stream cleanup, a shutdown deadline cancels a stuck request, listener failures report errors after cleanup, live peers receive Going Away and release their handlers, and non-responsive peers are cancelled at the deadline. Run from `services/api`: `go test -race -count=1 -timeout=30s -run='^Test(ServeLifecycle|StreamDrain)' ./cmd/server ./internal/httpapi`. These checks do not prove a real upload transaction survived a managed process restart. The subsequent database-backed drain/restart/resynchronisation/retry test also passed (see performance.md). A managed deployment drill still remains when infrastructure is provisioned.

## Migration plan

Use the [migration and rollback runbook](migration-runbook.md) for source inventories, issuer/subject mapping, stable IDs, historical attribution, reconciliation, writer cutover and handling post-cutover writes during rollback. It is a plan, not a completed rehearsal. The Go API has a disabled-by-default, explicitly mapped legacy-token bridge; see the identity section of the runbook for configuration and revocation. Local tests do not establish real legacy sign-in or a completed account migration.


## Cloudflare artifact configuration boundary — 4 November 2026

Use `pnpm --filter @icaan/web build:cloudflare`, or pass `--skipNextBuild` only after a successful, current Next production build. The preview and deploy package scripts use this verified build path. Do not bypass it with a raw OpenNext build/deploy command. The pinned adapter automatically compiles both application and monorepo `.env*` files into its server-side `cloudflare/next-env.mjs`; the shared local environment therefore included unrelated database and search credentials in an initial, never-deployed artifact. A separate scan confirmed those server values were absent from browser assets.

The build wrapper strips all server settings from every generated environment mode, retaining only `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`. It scans the output for the excluded credential values and rejects unexpected environment-module formats or links escaping the artifact. A failed check removes the worker entry point, so the standard deploy chain stops. Internal pnpm package links remain allowed and their target files are scanned. Regression tests use isolated strings and print no credentials. CI now checks both the regression cases and actual Cloudflare packaging after the Next build.

Supply `API_INTERNAL_URL`, `WEB_ORIGIN`, `ICAAN_COGNITO_CLIENT` and `ICAAN_COGNITO_DOMAIN` at runtime. Keep database credentials in the Go service.



## Portable web container

`apps/web/Dockerfile` builds from the repository root, installs the pinned pnpm/frozen lockfile and packages Next.js standalone output with static/public assets. The official multi-platform Node 22 base is pinned by OCI index digest; update it deliberately after validation. Runtime uses the image's `node` user (UID 1000), not root. The health check confirms that the web process serves `/`; API/database readiness is checked separately.

The root `.dockerignore` permits web source, package manifests, migrations and a Compose template. It excludes environment files, private key files, local dependency trees, build outputs and unrelated service/data directories. An additional build-stage guard rejects any `.env*` file that reaches the web tree. CI creates a harmless canary file before building to exercise that exclusion. Only the two browser-public settings are build arguments:

- `NEXT_PUBLIC_API_URL`: the browser-reachable API origin, not a Docker service name.
- `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`: a restricted public `pk.` token, never a secret token.

Supply `API_INTERNAL_URL`, `WEB_ORIGIN`, `ICAAN_COGNITO_CLIENT` and `ICAAN_COGNITO_DOMAIN` at runtime. Keep database credentials in the Go service.

For the full local container path, generate `.env`, configure its public provider settings, then:

```sh
docker compose up -d --wait db
bash scripts/migrate.sh
# Ports 3000 and 8080 must be free; stop host web/API processes first.
docker compose --profile app up -d --build --wait api web
```

Compose sets the server-side API origin to `http://api:8080` while the default browser API origin remains `http://localhost:8080`. The service ports bind only to loopback. A managed deployment needs its real HTTPS origins, validated auth callbacks, persistent database and the existing Sydney/cost/recovery release gates. This container is a portable deployment option; it does not replace or provision the Cloudflare target.

The provider-free browser smoke command is `ICAAN_CONTAINER_URL=http://localhost:3000 node tests/deployment/web-container.mjs`. It expects the isolated empty database and unconfigured hosted identity used by CI; do not point it at a populated preview. It blocks external HTTPS traffic and supplies only an empty local Mapbox style. Both desktop and mobile checks cover the empty data list, one mounted map, one reading dialog, disabled unconfigured sign-in and absence of browser exceptions. These checks establish packaging and local integration, not real basemap or identity performance.
