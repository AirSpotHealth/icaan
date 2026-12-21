# Database model and invariants

The ordered SQL files in `db/migrations/` are authoritative. This guide covers the foundation and subsequent changes through migration 031. See [WP2 verification](wp2-verification.md) for 032–038 and [operating the archive and venue constraints](wp2-operations.md) for 039–041. Production migrations require separate approval. `scripts/migrate.sh` targets only the local Compose database and records each transactional migration in `public.schema_migrations`.

## Entity map

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ IDENTITIES : membership
  ORGANIZATIONS ||--o{ VENUES : owns
  ORGANIZATIONS ||--o{ DEVICES : owns
  DEVICES ||--o{ ASSIGNMENTS : location_intervals
  VENUES ||--o{ ASSIGNMENTS : receives
  DEVICES ||--o{ MEASUREMENTS : observes
  VENUES ||--o{ MEASUREMENTS : history
  VENUES ||--o| LATEST : published_state
  VENUES ||--o{ HOURLY : summaries
  VENUES ||--o{ DAILY : summaries
  SUBJECT ||--o{ SUBMISSIONS : contributes
  REVIEWERS ||--o{ SUBMISSIONS : decides
```

`SUBJECT` represents an external identity UUID, not an application user table. Reviewer/contributor references and some time-series relationships are logical rather than foreign keys; the diagram does not imply constraints absent from SQL.

| Table | Identity / purpose | Invariant |
| --- | --- | --- |
| `organizations` | UUID, name | Tenant boundary. |
| `identities` | `(subject, org_id)`, owner/editor/viewer | Verified external subject plus explicit membership; email is not an authority key. |
| `identity_links` | `(source_issuer, source_subject, target_issuer)` to target subject, decision reference and revocation time | Operator-reviewed legacy account link. Runtime cannot enumerate/write the table; a narrow resolver returns active mappings after provider authentication. No automatic permission grants or email matching. |
| `venues` | Stable UUID, location, publication status, optional provider reference | Spatial index; public/pending/private are distinct. Provider IDs are not canonical IDs. Migration 032 records dated metadata in `venue_versions` and separates external place keys in `place_links`. |
| `devices` | UUID, tenant, key hash, revoked/auto-publish flags | No raw upload secret stored; revoked credentials fail authentication. |
| `assignments` | Device, venue, `tstzrange` | Exclusion constraint prevents overlapping assignment intervals. Historical attribution uses observation time. Migration 031 stores the publication policy on each interval. A device’s first configuration change preserves its prior policy on all legacy intervals, including those already closed. |
| `measurements` | `(device_id, observed_at, event_id)` | Time-series raw events with receipt time, source, quality, schema version and publication flag. Common metrics share one row. |
| `event_keys` | `(device_id, event_id)`, payload hash | Retry identity survives time-key ambiguity; conflicting payloads fail. Retention must preserve the supported retry guarantee. |
| `latest` | One row per venue | Newer eligible observations replace the whole current observation; late records enter history only. |
| `revision`, `outbox` | Monotonic revision and affected venues | Publication and notifications commit together. Reconnect recovers from authoritative reads. |
| `hourly`, `daily` | `(venue_id, time)`, count/sum/min/max CO₂ plus independent sum/count for temperature, humidity and PM₂.₅ | Complete UTC buckets; each metric is weighted by its own non-null sample count. Zero counts yield absent values, not zero readings. |
| `summary_dirty` | UTC day | Marks buckets needing refresh after insertion/moderation. Dirty/missing online summaries fall back to raw history. |
| `archive_manifests` | Chunk/object/checksum/count/range | Verified archive evidence precedes raw chunk deletion; summaries remain. |
| `submissions` | `(subject, id)` | Private community observations, optional metrics, review state/feedback and venue references. Corrections reference a declined submission by the same subject; one direct revision per parent. UUID alone is not globally unique here. |
| `reviewers` | Verified subject UUID | Independent platform review permission. Organisation ownership does not grant this role; self-review is denied. |
| `search_usage` | UTC day and consumed upstream credits | Shared API search budget across Mapbox Search Box and Geoapify fallback. |
| `handoff_keys` | `kid`, `org_id`, AES-256-GCM key, `auto_publish`, `revoked` | Migration 021/022. Encrypted device handoff verification with optional trusted auto-publish; RLS-isolated per organisation. |
| `guest_submission_rate` | `(ip_hash, day)` | Migration 022. Caps unauthenticated guest submissions at 20/day per hashed IP; see [current publication policy](deployment.md#publication-policy). |
| `profiles` | `subject`, unique `@username`, `display_name` | Migration 023. Optional contributor identity displayed in moderation and account views. |
| `submission_photos` | `id`, `(subject, submission_id)`, `content_type`, `bytes` (≤ 512 KiB) | Migration 023. Private EXIF-stripped JPEG attachments accessible only to the submitting owner and independent reviewers. |
| `reading_reports` | Unique venue, revision and reason | Private snapshot of the public reading at the time of the report. Reviewers can acknowledge it without changing history. |

## Recent changes

Migration 025 fixes profile upserts. Migration 026 adds opt-in automatic publication and organisation approval. Both flags default to off in the service. Migration 027 serialises retries before rate limiting or publication and checks the selected public venue by alias. Migration 028 calculates CO₂ means using the number of CO₂ measurements, with nullable extrema when none were taken. Optional measurements keep independent counts. The migration flags affected online days for summary refresh. Check the size of this scan before a large deployment.

Migration 029 stores the reported revision and values while holding a shared lock on the current public observation. It also binds anonymous photo uploads to a hash saved when the submission was created. A guest has 15 minutes to attach one image with the original key. Older unbound guest submissions cannot accept photos. Deploy the matching web and API clients together.

Migration 030 adds a change notification when a newly approved historical reading predates the current observation. It preserves the current reading and its revision.

## Authorisation

Runtime login is a restricted member of `icaan_api`: it owns no application table and has no direct or inherited superuser/BYPASSRLS capability. Tenant operations set `app.org_id` transaction-locally after authentication. Community operations set verified `app.subject` transaction-locally. Never let a request body choose either security context.

Row policies isolate tenant tables and each contributor's submissions. Narrow `SECURITY DEFINER` functions provide explicitly granted public/reviewer operations with controlled search paths. Their owner privileges are why their field allowlists, membership checks and publication predicates must be reviewed as security boundaries. A definer function is not a general bypass API. Public function execution is revoked from `PUBLIC` and granted only as specified by migrations.

Public details use `app.public_venue(uuid)` and contain only venue metadata (including optional `place_type` category from migration 024), latest observation time/revision, CO₂ and present optional measurements. Explicitly listed public venues can have no observation. In that case the timestamp and measurement fields are absent. Default map points use the smaller `public_latest()` projection. Non-CO₂ selection uses `public_map_measurement(metric)` and `metric_tile(...)`, excluding locations whose latest observation lacks that metric; category filters use `public_latest_by_type`, `public_map_measurement_by_type`, `filtered_tile_by_type`, and `metric_tile_by_type`. Tile labels use stable, bounded candidates without removing points or changing exact aggregate counts. Private contributor notes, identities and device/organisation identifiers are excluded. The API's public routes are anonymous HTTP reads through the restricted service connection, not direct anonymous database access.

## Time, paging and retention

Store observation/receipt times as UTC instants. Source timezone assumptions must be recorded; ambiguous local times need review. Do not replace a source observation time with import time. Geometry uses longitude/latitude in SRID 4326. Assignment ranges use half-open intervals.

Own-submission pages order by creation time and ID descending under subject RLS. Reviewer pages order by creation time, subject and ID ascending and recheck current membership on every request. Cursors identify positions, not permissions or frozen snapshots. Page anchors may be reviewed/deleted without losing the next position.

Read history windows are bounded; raw retention does not imply deleting long-term summaries. No Timescale raw retention policy may independently delete unverified data. Archive/recovery checks must include summaries, latest state, deduplication keys, outbox and private submissions—not merely the raw hypertable.

## Change procedure

Add a new numbered migration rather than editing an applied migration. Review privilege grants, policies and nullable/zero behaviour. Apply to the local isolated test database, run meaningful database/API checks and verify rollback/recovery implications before applying to the preview. Hosted application databases have not been provisioned. Do not use local scripts with an accidentally substituted production URL.

The current native-versus-Timescale storage benchmark is not yet a production choice. RLS compatibility, full 365-day scale and managed recovery remain explicit gates in [the performance guide](performance.md).


Migration 015 extends hourly/daily history summaries and schedules existing raw chunks for refresh using chunk metadata. Existing archived CO₂-only summaries remain usable; optional historical values are absent unless preserved, and are never copied from the latest observation. The public history API adds optional metric means and corresponding sample counts while retaining the original CO₂/count fields. Public status checks and publication filtering apply to both raw fallback and summaries. Apply this migration before deploying the service that calls `public_history_metrics`; the old SQL `public_history` interface remains available with its original columns.


## Bounded map labels (migration 017)

`app.filtered_tile` retains every eligible public feature and adds one `label_candidate` flag per world-aligned grid cell at zoom 14 and above. The grid has eight cells across a canonical 512px tile; text placement still handles collisions. Stable venue IDs choose candidates after visibility, CO₂ and date filters. A millionth-cell tolerance keeps PostGIS and browser Mercator rounding aligned at exact cell edges. Broad-zoom location counts are unchanged. The public wrapper uses the same projection, with existing restricted function grants and tenant RLS preserved. The flag is additive; older clients can ignore it.

Run `ICAAN_TEST_PYTHON=/path/to/python node tests/database/map-labels.mjs` from the repository root, using Node 22.18+ and the archive Python requirements. It reads ignored local credentials, connects only to `127.0.0.1:55432/icaan_test`, seeds 10,000 public plus two private/pending fixtures, and compares old/new SQL in one rolled-back transaction. An independent MVT decoder verifies all public IDs, allowed properties, exact aggregate counts, filter/date selection, repeatability and agreement with the browser candidate selector. Cleanup checks the synthetic organisation is absent after rollback. CI runs the same check after creating the isolated database. Timing artifacts describe a small warm local workload, not production capacity.
