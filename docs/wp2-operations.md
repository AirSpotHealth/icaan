# WP2 venue and archive operations

Migrations 039–041 must precede the new API and archive worker. The migration runner does not join venues, start a timer, provision object storage or delete data. Use an isolated database and a dedicated test bucket for rehearsals. Never run the test suites against the production database.

## Venue integrity

Before 039, count orphan readings with a left join from app.measurements. Any orphan must be investigated. Migration 039 checks existing data, enforces a direct foreign key on the hypertable, and restricts deletion. Budget for locking and validation across all chunks. Keep a verified backup and stop concurrent imports for the cutover.

[Reviewed join](../services/migration/reviewed_venue.sql) is an owner-only session helper for the narrow case of a punctuation-only IndoorCO2Map split. Inspect both branches, location, provenance, category, time series and provider identifiers before selecting a destination. The newer series must belong to the destination. Both provider IDs must be absent or must exactly reproduce the legacy AirSpot label made from the lowercased name and four-decimal latitude and longitude. Independent provider identifiers block the join. Do not use this helper for ambiguous rooms, overlapping observations or archived series.

Load the helper in psql with ON_ERROR_STOP, start a transaction and call pg_temp.join_legacy_venue(previous, destination, previous_rows, destination_rows) with reviewed UUIDs and exact raw row counts. The helper takes the publisher and archive locks. It retains the old venue and versions, moves measurement links and credits, refreshes aggregates, retires the older map point and records a redirect. Reapplying the same decision returns zero. Check raw event fingerprints, source counts, latest values, hourly and daily counts and both public URLs. Rehearse with ROLLBACK first. Do this before archiving eligible chunks. The public detail and history endpoints resolve aliases only for same-organization public destinations.

## Worker and recovery

Install Python 3.13, [pinned requirements](../services/archive/requirements.txt), archive.py and restore_check.py from services/archive under /opt/icaan/archive with a venv in that directory. Keep code and the venv read-only to the dedicated icaan-archive service user. Give that user read access to the existing release.lock file so flock can take the same exclusive lock as the deploy process. Pre-create the file and preserve its permissions on releases. Use a root-only /etc/icaan/archive.env for systemd. Keys must stay out of web and API processes.

| Variable             | Purpose                                                                                                                                                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ARCHIVE_DATABASE_URL | Dedicated database operator connection with hypertable ownership, summary and retention permissions                                                                                                   |
| ARCHIVE_S3_BUCKET    | Private Sydney S3 bucket dedicated to this database. Use a workload role with GetObject, PutObject and AbortMultipartUpload on measurements/\* and prefix-limited ListBucket. Keep deletion disabled. |
| ARCHIVE_MAX_CHUNKS   | 1 to 4096 daily chunks per run, default 64. Start with 1                                                                                                                                              |
| ARCHIVE_APPLY_EXPIRY | Defaults to false. Keep disabled until remote deletion, recovery and copy retention are verified                                                                                                      |

Commands below assume a protected operator environment. The plan and check modes read database state only.

```sh
python archive.py plan
python archive.py check
```

The worker's run mode changes data. First test it on a disposable database with isolated storage. An eligible day is fully outside the configured online window. Unpublished data defers that day. The worker locks the day, sends Parquet, downloads and verifies its checksum and row count, verifies the companion manifest, refreshes hourly and daily summaries and compares per-venue metric counts before dropping exactly one raw chunk transactionally. Failures must retain online rows. Check storage for unreferenced objects after interrupted uploads. Never enable an independent bucket lifecycle or Timescale retention rule that could bypass verification.

```sh
ARCHIVE_MAX_CHUNKS=1 python archive.py run
python restore_check.py CHUNK_NAME_FROM_THE_LEDGER
```

The restore command refuses expired entries, verifies the manifest and object, validates schema and timestamps, stages all columns in a temporary table and rolls back. It never republishes data. Compare the staged sample with the protected original before increasing batch size.

## Scheduling and failure handling

The [systemd files](../deploy/archive/) are installation templates. Copy them to /etc/systemd/system only after configuring the service user, operator environment and lock. Validate with systemd-analyze verify and reload the unit definitions. Following a successful canary, enable icaan-archive.timer and icaan-archive-check.timer. The first runs on the first day of each month at 04:30 Australia/Sydney with catch-up after downtime. The second checks hourly. Failed units write a daemon.alert entry tagged icaan-archive. Connect that signal to monitored notifications and test delivery. Monitor the host and timers independently for outages. At 06:30 Sydney time on the first, the check requires a success since 04:30 that morning. Before that deadline the previous monthly run counts. Deferred days, pending expiry or more than 32 eligible days also fail the check. The 365-day threshold can leave another month of raw data online. Daily ingestion and backups have independent schedules. Expect a backlog warning during initial catch-up.

Stop the timers if checks fail. Inspect the journal, database ledger, storage access and available space before restarting. Sealed ranges must remain protected. A pre-expiry backup must be reconciled with the current expiry ledger before serving traffic again.

## Five-year expiry

Five calendar years run from the first verified archival entry in UTC. When enabled, expiry refuses versioned or suspended buckets and fails closed on unsupported version checks. It validates the sealed range, removes metric copies in latest readings, published submissions and report snapshots, deletes the object and manifest and verifies both are absent before committing the database changes. Failed deletion can leave one key already removed. Retry with the same ledger and bucket. Hourly and daily summaries, provenance, minimal duplicate decisions and replay guards remain. The public API exposes summaryHour when only summaries remain, without treating an average as a current reading.

User-authored notes, attachments, private pending submissions, other systems and independent backups have separate lifecycles. Check these separately before making a project-wide deletion claim. Do not enable production expiry solely on the basis of a local rehearsal.
