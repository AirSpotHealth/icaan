# WP2 historical data verification

See [venue integrity, automated archival and recovery](wp2-operations.md) for the follow-up through migration 041. This document records the initial local evidence after v0.2.0 (833bfd5). The ten rows follow the July Kanro proposal, page 8. Production migration, deletion and deployment each require a separate decision.

| Deliverable | Implementation | Local evidence and limits |
| --- | --- | --- |
| 1. Venue identity | [032](../db/migrations/032_venue_identity.sql) records metadata changes against one venue UUID. | [Rehearsal tests](../services/migration/test_reconcile.py) verify two versions after a rename. The first version captures current metadata at migration time. Earlier names cannot be reconstructed from it. |
| 2. Matching | [033](../db/migrations/033_place_review.sql) and [review queue](../apps/web/components/review-queue.tsx) use public candidates. [034](../db/migrations/034_public_places.sql) exposes explicitly listed empty venues. | [Reviewer tests](../services/migration/test_reconcile.py) cover pending and publication. [Browser tests](../tests/location-live.spec.ts) check first contributions. Calibrate distances against reviewed real pairs before rollout. |
| 3. Storage | [Device ingestion](../services/api/lib/services/store.go) and [summary queries](../db/migrations/028_optional_co2_history.sql) retain event-time attribution. | [Integration tests](../services/api/lib/services/store_integration_test.go) cover retries, conflicts, late events, 59 and 60 seconds, moves and tenant isolation. |
| 4. Time zones | [Preparation](../services/migration/prepare.py) keeps original offset timestamps alongside UTC. [Legacy preview](../scripts/import-indoorco2map.py) rejects ambiguous and nonexistent local times. | [Preparation tests](../services/migration/test_prepare.py) cover offsets, missing zones and both Sydney daylight saving transitions. Recheck any previously assumed zone before migration. |
| 5. Retention | [035](../db/migrations/035_storage.sql) defines one online period and a one-day upload margin. | [Policy tests](../services/migration/test_reconcile.py) cover 365/364 and 90/89 in a rolled-back transaction. Production volume and concurrent archive load remain untested. |
| 6. Date ranges | [API](../services/api/internal/httpapi/server.go) pages through UTC hourly summaries. Send the returned X-Next-Cursor as the next from value with the same to value until absent. | [API tests](../services/api/internal/httpapi/server_integration_test.go) cover paging. [History checks](../services/archive/test_history.py) cover late and partial buckets. |
| 7. Trends | [History view](../apps/web/components/history.tsx) supports inclusive UTC dates. Periods over 31 days use daily averages weighted by each metric's own count. | [Browser checks](../tests/location-live.spec.ts) cover multiple pages and unequal counts. Missing measurements stay absent. |
| 8. Migration | [Reconciliation](../services/migration/reconcile.py) reuses source reading UUIDs, rehearses preview decisions and links public markers. | [Tests](../services/migration/test_reconcile.py) replay 423 synthetic markers with unchanged measurement and summary totals. Actual link counts and review backlog are unknown. |
| 9. Validation | [Preparation](../services/migration/prepare.py) accepts any supported metric, validates units and quarantines conflicts. | [Fixtures](../services/migration/test_prepare.py) cover missing CO₂, zero values, invalid times and repeated identities. |
| 10. Archival | [036](../db/migrations/036_archive_lifecycle.sql) and [worker](../services/archive/archive.py) track first verified archive entry and expiry. | [Archive checks](../services/archive/test_archive.py) cover concurrent write protection, corrupt read-back, Parquet restore to staging, expiry, blocked reinsertion and surviving summaries and decision records. Object transport was simulated. |

## Matching and reconciliation

The proposed search radius is 25 metres. Reuse an existing source link first. For automatic community matching, require one candidate with a normalized, non-generic matching name, compatible category and address, and either distance within 10 metres or an exact nonempty normalized address. Review weaker or multiple matches. A building address alone cannot establish venue identity. A reading reference is not a place ID.

Run only on an isolated copy after checking permission for each source. Keep the input and review file outside version control. Follow the [snapshot contract](../services/migration/README.md) and set ADMIN_TEST_URL to the dedicated loopback icaan_test database. Run from the repository root.

```sh
python services/migration/reconcile.py /private/path/input.json /private/path/review.json
```

The JSON envelope needs permissionReference. Include snapshot and mapping together for AirSpot readings. The optional markers array uses id, name, address_line1, latitude, longitude, is_public=true and geocoded_context.source=covid_action_map. Supply markerChoices keyed by marker UUID with a candidate UUID or "new". Supply previewChoices keyed by preview event UUID with a verified original UUID or "independent". Keep input ordering stable for replay. The script rolls back all proposed rows, prints totals and creates a restricted review file. Missing readings are staged unpublished. A permission reference records an external decision and cannot grant permission.

Verified preview duplicates require a single original reference, identical timestamp and measurements and compatible place evidence. Only standalone preview venues can be withdrawn automatically. Both original rows survive. Conflicting measurements, shared locations and uncertain links require review. Retain decision IDs, outcome, time and coded reason indefinitely. Exclude raw values, notes and personal details.

Before cutover, refresh both read-only inventories. Reconcile all five AirSpot source groups against the December 9 baseline of 31,104 readings. The 18,567 IndoorCO2Map readings are already included. Recheck the 23 later observations and 2,166 preview candidates from the prior comparison. Count each of the 423 real public markers once as linked, matched, created or awaiting review. Report changes since that comparison separately. Compare hourly and daily totals before and after replay. Record permissions, unresolved cases and rollback results without publishing source IDs. Follow the [cutover runbook](migration-runbook.md) for any later approved transfer.

See [daily AirSpot sync](airspot-sync.md) for the post-cutover worker, review queue and disabled timer.

## Retention and expiry

The operator setting app.storage_policy.online_days accepts 2 through 365. Lowering it also reduces the permitted backfill and assignment window and can make more chunks eligible on the next worker run. Review capacity and archive readiness first. Use three-minute samples where practical. Device batches skip new samples less than 60 seconds from a stored observation on either side. A retry of an accepted event counts as a duplicate.

The worker still removes verified online chunks during normal archival. It only reports due archive expirations unless ARCHIVE_APPLY_EXPIRY=true. Keep expiry disabled pending separate approval. The five calendar years start at first verified entry. Older manifests use the recorded verification time. Preserve archived_at when restoring or moving a file. Keep sealed ranges to protect summaries and block reimport. A restore from a pre-expiry backup must reconcile against the current expiry ledger before serving traffic.

Expiry also clears measurement values in latest readings, published submissions and report snapshots. Check independent backups, attachments and object versions separately. Verify remote recovery, scheduling, alerts and deletion independently.

## Local checks

With the isolated database prepared as in [CI](../.github/workflows/ci.yml), run python scripts/wp2-check.py, python scripts/go-check.py --integration, python scripts/participation.py and python scripts/archive-check.py --integration. Use a disposable database because integration suites create synthetic rows. The local run passed 20 migration checks, 3 archive/history checks, Go race tests, 78 web unit tests, 40 participation cases and 54 offline map cases. The dense tile test retained 10,000 public points. Schema checks, type checking, the web build and the [local restore rehearsal](../scripts/rehearse-restore.py) passed. The restore rehearsal used the same local cluster.

Community issues #1 and #2 remain independent. Record accepted external contributions and hardware results separately.
