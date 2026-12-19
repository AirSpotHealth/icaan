# AirSpot → ICAAN migration and rollback plan

Status: reviewable plan, **not a completed rehearsal or permission to cut over**. Existing AirSpot stays authoritative until reconciliation and release approval. No production export, import, account transfer, DNS change or credential rotation is performed by this document. See [deployment gates](deployment.md).

## 1. Migration manifest before execution

Record a migration ID, source system/instance, target instance/region, source snapshot time, exporter/importer versions and code hashes, dataset permission, table/object inventory, row counts, file checksums and transformation rules. Store the manifest and sensitive mapping files in restricted storage; commit only redacted evidence. The target application database, Go API and identity service must use the agreed Sydney region or an explicitly accepted documented exception. CDN presence alone does not satisfy database/API co-location.

The source inventory must distinguish the existing AirSpot map from dashboard/mobile/server data and from the licensed IndoorCO2Map preview. They are different systems and datasets. Confirm which records belong to the agreed migration before accessing or exporting them. Existing source schemas are authoritative; this guide does not guess field mappings.

Current `scripts/import-indoorco2map.py` is a local preview importer, not a general AirSpot migration tool. It does not prove account migration, full provenance reconciliation or safe restart after arbitrary input reordering. Do not reuse it as a production migration without implementing and testing those guarantees.

## 2. Identity and permissions

Build an explicit mapping keyed by `(source issuer, source subject)` to the target identity subject and migration decision. Email/name similarity is evidence for review, never automatic proof that two accounts are the same person. Preserve original subjects where the identity provider's tested migration route permits; otherwise record the mapping before importing memberships, submissions or review attribution.

The Go API now has an optional compatibility bridge for **one primary ICAAN provider and one explicitly configured former AirSpot provider**. It is disabled by default. The browser account routes continue to use ICAAN; this bridge accepts already-issued legacy bearer tokens at the Go API and does not migrate passwords, renew legacy sessions or change browser sign-in.

To enable it after a rehearsal:

1. Apply migration `019_identity_bridge.sql`. Keep `AIRSPOT_AUTH_URL` and `AIRSPOT_AUTH_ANON_KEY` pointed to ICAAN. Set Go-only `LEGACY_AIRSPOT_AUTH_URL` and `LEGACY_AIRSPOT_AUTH_ANON_KEY` from an approved former provider; origins must be HTTPS with no path, trailing slash, query or embedded credentials.
2. Independently verify ownership of the source and target accounts. An operator records `source_issuer`, `source_subject`, `target_issuer`, `target_subject` and a nonempty `decision_reference` in `app.identity_links`. Issuers are exact origins plus `/auth/v1`; record real verification evidence in restricted storage. No links are seeded by the migration. Review existing target roles before linking, since a valid link inherits the target's existing permissions.
3. The adapter uses unverified JWT claims only to select one of the configured origins, then calls that provider's `/auth/v1/user` with redirects disabled. Unknown issuers fail before a network request. The returned subject must match the token subject. Only then does the legacy path resolve the reviewed link and apply current target database permissions. There is no fallback between providers, automatic email matching, role copying or shared-UUID access.
4. Set `revoked_at` on a link to disable it, or unset both legacy environment settings to disable the bridge. Links and memberships are read on every authenticated request. Keep revoked links as audit records; do not reassign identities during cutover without separate verification. Target issuer matching prevents link reuse after primary-provider changes.

Local checks cover same-UUID/different-issuer collisions, explicit target resolution, two-tenant device access, membership/reviewer/link revocation, unknown issuers, invalid tokens, subject mismatches, redirects, provider outages and restricted mapping-table privileges. These use isolated providers and test accounts. **Real legacy token validation, verified production links and the migration rehearsal remain open.** No hosted account or permission was changed.

Do not migrate plaintext passwords, infer password compatibility or auto-confirm accounts to make tests pass. Verify the selected provider's supported migration route and session consequences. Reconcile organisation roles, reviewer subjects, contributor ownership and revoked identities. Require independent confirmed reviewer access; do not infer reviewer permission from an email address or organisation role.

Prove with at least two test tenants that old/new account paths cannot access another tenant, revoked membership fails immediately and a copied migration cursor or source identifier cannot grant access. Keep auth configuration, OAuth secrets and email delivery verification separate from sensor-database restore evidence.

## 3. Stable data mapping

| Source concern | Target / reconciliation rule |
| --- | --- |
| Organisation | Stable target organisation UUID plus source mapping; no name-only merge. |
| Venue | Persistent canonical UUID, coordinates/address and publication state; preserve source/provider IDs separately. |
| Venue changes | Retain a change/provenance record; current schema does not yet implement complete versioned venue metadata. |
| Device | Stable source mapping, ownership and revocation; provision/rotate upload credentials through a controlled handover, never copy raw secrets into files. |
| Device moves | Reconstruct non-overlapping effective assignment intervals before importing measurements. Ambiguous attribution goes to review. |
| Measurement | Deterministic event identity based on immutable source identity, observation/receipt times, units, source, quality flags, schema version and publication eligibility. |
| Missing measurement | Preserve absence; never convert missing values to zero or independently carry old optional values into a newer event. |
| Community submission | Preserve contributor subject mapping, `(subject,id)`, pending/declined/published state, review feedback and approved venue reference. |
| Private/pending source data | Remains private/pending; an import is not moderation approval. |
| Provider content and attachments | Preserve provenance and permitted retention; do not assume a software licence grants dataset/provider reuse rights. |

Coordinates must be checked for latitude/longitude reversal and supported bounds. UTC conversion must record source timezone/offset and daylight-saving ambiguities. Keep original source timestamps/identifiers in the restricted reconciliation artifacts. Source data with uncertain units, identity or attribution is quarantined with a reason rather than silently repaired or dropped.

Matching uses stable source identifiers first. Proximity/name/address suggestions require conservative review when ambiguous. Automatic venue matching and versioned source mapping are unfinished; the migration must not claim these already exist.

### AirSpot source-code inventory — 4 November 2026

Read-only review of the sibling `airspot-map` repository at `304046880889be90e9c426870fd96ecfb53c1cb0`; the inspected files have no local modifications. This is source evidence, not verification of the deployed database, its policies or an approved export. No production rows were fetched or copied during this review.

| Inspected source | Implication for export/mapping |
| --- | --- |
| `app/api/readings/bounds/route.ts`, `sql/20251213_get_readings_v2.sql` | Viewport responses are limited to 2,000 rows by the route, ordered by observation timestamp and have no continuation cursor. They are useful for map display, not a completeness-proof export. A database snapshot or separately verified stable export is still required. |
| `app/api/readings/route.ts` | The legacy list route uses offset pagination and descending `created_at` without an ID tie-breaker. Concurrent writes/equal timestamps can make a paginated scrape unsuitable for reconciliation. It selects broad record fields; never copy its response wholesale into ICAAN's public projection. |
| `sql/20251213_get_readings_v2.sql` | Coordinates belong to each reading; the RPC does not expose a canonical venue ID. Venue matching and historical device assignment therefore require explicit source-to-target mappings. A repeated name/address is insufficient proof of the same venue. |
| `sql/20251213_get_readings_v2.sql`, `docs/airspot_schema.md` | Metrics are separate `measurement_values` with type, value and unit. Map only supported, verified units into a single wide event; preserve absence. Repeated metrics within one source reading need an explicit resolution rule, not silent averaging or last-value selection. |
| `types/schema.ts`, `docs/airspot_schema.md`, RPC SQL | The documented/type/SQL status vocabularies differ: SQL includes `public`/`approved`, while the TypeScript reading union omits `public`. Inventory actual deployed values and publication policies before defining eligibility; quarantine unrecognised states. |
| RPC SQL and schema notes | `device_id` is exposed as text by the RPC, while schema notes describe a UUID relationship. Verify actual identity semantics and preserve a mapping; do not invent/merge devices from a display name. Preserve observation `timestamp` separately from source `created_at`. |

The RPC also returns contributor/device/organisation IDs, notes and image references. The target public allowlist deliberately excludes identity/ownership/private notes; attachment permissions and attribution require their own review. Deployed RLS and publication eligibility must be inspected independently of comments that describe a route as public. This inventory does not approve account transfer, source mutation or cutover.

## 4. Rehearsal on an independent target

1. Capture a consistent approved source snapshot and its manifest. Keep production writes on the original system.
2. Provision an isolated target with the selected extension versions and restricted roles. Record physical region, backup settings and storage capacity. Use non-production keys and deny public access to private rehearsal data.
3. Apply the ordered migrations transactionally. Import organisations, identity mappings, venues, devices and assignments before measurements; import submissions/reviews with mapped identity references. Use bounded jobs with checkpoints and per-record rejection reasons. A rerun must retain the same identities and avoid duplicates.
4. Import historical data through an explicitly controlled backfill workflow. The ordinary API's 89-day limit does not authorise truncating older history. Older raw history must be preserved in the approved archive/import path with long-term summaries and provenance.
5. Recompute eligible latest observations and complete UTC summaries from approved data. Build outbox/revision state for the target; do not fabricate a successful delivery history. Force clients to obtain a fresh target snapshot during cutover.
6. Reconcile all inventory counts, identities and measurement fingerprints; investigate every rejected or excluded source record. Record reasoned exclusions as part of the expected result, not hidden count differences.
7. Run tenant/publication isolation, retry, late/moved-device, archive-failure, revoked-credential and review tests on the migrated shape of data. Exercise charts and tiles while uploads continue at the agreed scale.
8. Restore the target from backup onto an independent target and recover archive objects by checksum. Reconcile again. Record measured recovery time and recovery point; no production recovery claim follows from the small local restore script.
9. Rehearse cutover and rollback, including post-cutover writes, before proposing a real switch.

The importer, mapping artifacts and this end-to-end rehearsal are still to be delivered. A plan or a successful local synthetic restore is not completion evidence.

## 5. Required reconciliation report

| Area | Evidence required before cutover |
| --- | --- |
| Scope | Signed-off source/target inventory, permissions, snapshot timestamp, versions and checksums. |
| Identity | Every migrated subject/membership/reviewer resolves to an intended target identity; explicit unresolved list is empty or accepted. |
| Venues | Stable source-to-target map; counts by publication state and tenant; no unexplained duplicate/merged venue. |
| Devices | Ownership/revocation and historical assignment intervals reconcile; no overlapping intervals or orphaned measurements. |
| Raw history | Counts and deterministic fingerprints by tenant/device/UTC day; min/max observation time; duplicates/conflicts/quarantine totals; unit/zero/null checks. |
| Latest | Target event equals the maximum eligible source event under documented time/tie rules; no unapproved event appears. |
| Summaries | Per-venue UTC hourly/daily counts and sums reconcile; weighted chart values match; expected empty buckets remain gaps. |
| Submissions | Counts by subject/status, feedback, reviewer attribution and published venue references match. |
| Public access | Enumerated private/pending samples absent from snapshot, tiles, search, details, history and subscriptions. |
| Recovery | Backup/object restore succeeds; archive counts/checksums match; actual RPO/RTO recorded; roles/secrets/connectivity restored separately. |
| Performance/cost | Full agreed dataset/load conditions, physical mobile evidence and explicit tax/storage/backup/egress costs accepted. |

A venue count alone cannot establish historical attribution, privacy or identity correctness. Compare by stable IDs and record-level fingerprints, not presentation names.

## 6. Cutover and rollback

Prefer a read-only shadow comparison first. Keep the existing map available while the new system's approved public responses are compared. A writer switch requires an explicit freeze or durable capture of the source write delta; the mechanism is not implemented yet. Do not improvise unverified dual writes.

At the agreed switch: record source/target watermarks, pause or durably buffer affected uploads and community writes, import/reconcile the final delta, verify target health/permissions, then move one writer route at a time. Route public reads only after canonical IDs and fresh snapshots agree. Monitor rejected uploads, revision lag, private-data exposure, auth failures and history errors against recorded stop conditions.

Rollback triggers include any acknowledged-data loss, permission leak, unexplained reconciliation mismatch, unavailable upload/review path or sustained failure of the accepted latency/recovery conditions. Preserve target logs and all newly acknowledged target writes. Restore old routing and identity configuration only after deciding how those writes will be reconciled; routing rollback by itself is not data rollback. Do not drop the target or delete source data to recover traffic.

If target writes cannot safely be replayed to the old schema, stop affected writes with a retryable response and retain a durable, access-controlled export until a tested recovery path is available. Never acknowledge a write that exists only in memory. Reopen normal writes only after reconciliation confirms no acknowledged event or decision was lost or duplicated.

Record the actual timeline, decision owner, watermarks, accepted exceptions and post-rollback reconciliation. Keep the original source and verified backups for the agreed recovery period; no destructive decommissioning is implied by Phase 1.

### Implemented offline preparation — 4 November 2026

[`services/migration/prepare.py`](../services/migration/prepare.py) now prepares a reviewed AirSpot Map snapshot without network/database access. [Its input and output contract](../services/migration/README.md) requires explicit source/permission/coverage metadata, organisation mapping and per-reading venue mapping. Deterministic event/device identities, original observation/receipt times, unit validation, missing optional values, historical per-event venue attribution and conflicting-duplicate quarantine are implemented. Output manifests reconcile every input occurrence and include file hashes; records cannot be automatically published from this preparation stage. Contributor IDs, notes, images and contact metadata are excluded from the output projection.

A bounded read-only request to the public AirSpot bounds endpoint (`limit=3`) returned HTTP 403 on 4 November 2026. No source records were received, saved or copied; no mapping-provider request was made. The checked-in schema remains the mapping reference. This result does not prove that the source database or website is unhealthy; it means this access path did not provide a usable export. Do not describe the offline fixture suite as a real-data migration rehearsal.
