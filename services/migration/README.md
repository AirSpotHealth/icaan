# AirSpot snapshot preparation

`prepare.py` converts an **approved, offline AirSpot Map snapshot** into deterministic review files. It makes no network requests, reads no credentials, writes no SQL and does not connect to a database. It is the preparation stage of the [migration runbook](../../docs/migration-runbook.md), not a completed import or cutover.

The source guard uses `example-source-project` in this public checkout. For a real migration set the reviewed source ID in `prepare.py` first. The source ID determines the UUID namespace, so keep it stable across runs.

Run from the repository root, using a new directory outside web-served paths:

```sh
python3 services/migration/prepare.py \
  --snapshot /private/path/approved-snapshot.json \
  --mapping /private/path/reviewed-mapping.json \
  --output /private/path/new-prepared-directory
```

The output directory must not exist. It is created with mode `0700`; files use `0600`. Keep snapshots, mappings and output out of version control and outside `apps/web/public`. Only aggregate counts are printed. Exit status is `0` for preparation without quarantines, `2` when review is required, or `1` for an invalid input/configuration/output. Exit `0` does **not** authorise publication.

## Snapshot envelope

The envelope describes the source export. `records` contains the original reading objects and nested `measurement_values` from AirSpot Map. The following is a shape example, not production data or evidence of approval:

```json
{
  "version": 1,
  "sourceProject": "example-source-project",
  "snapshotAt": "2026-11-04T01:00:00Z",
  "permissionReference": "Reference to the actual approved dataset decision",
  "completeSnapshot": false,
  "records": []
}
```

`permissionReference` is an operator-supplied audit reference; the program cannot verify that external approval. `completeSnapshot` is retained rather than inferred from a count. The existing viewport API is bounded and cannot prove a complete export. A sample must remain labelled incomplete. Inputs are capped at 64 MiB/file and 50,000 records; larger snapshots need a separately implemented sharded manifest/checkpoint workflow. Duplicate JSON object keys and non-finite numbers are rejected.

## Reviewed mapping

Map each source reading explicitly to a target venue. Never infer a venue from its name, nearest point or device's current assignment. `organizations` maps source organisation UUIDs to target UUIDs; the key `unassigned` must be supplied explicitly for records whose source organisation is null. Every venue includes its target organisation, canonical name/address and coordinates. All IDs below are isolated examples:

```json
{
  "version": 1,
  "sourceProject": "example-source-project",
  "organizations": {
    "00000000-0000-4000-8000-000000000003": "00000000-0000-4000-8000-000000000003"
  },
  "venues": [{
    "id": "00000000-0000-4000-8000-000000000004",
    "orgId": "00000000-0000-4000-8000-000000000003",
    "name": "Isolated example location",
    "address": "Fixture only",
    "latitude": -33.88,
    "longitude": 151.2
  }],
  "readings": [{
    "sourceId": "00000000-0000-4000-8000-000000000001",
    "venueId": "00000000-0000-4000-8000-000000000004"
  }]
}
```

Coordinates must be valid and within 200 metres of the reviewed canonical venue. A mismatch is quarantined; it is not silently corrected. This distance is a conservative review guard, not automatic venue matching. Duplicate/contradictory mappings fail the preparation.

## Outputs and invariants

- `records.json`: selected measurements, UTC observation/source receipt times, target IDs and source provenance. Each target event ID equals the original reading UUID, preserving the December import mapping. Original timestamps with offsets accompany UTC values. Target device IDs retain source device identity within the mapped target organisation. Manual readings without a device get distinct import identities. Historical device moves retain the explicit venue on each event. No upload credentials or future assignment intervals are invented.
- `venues.json`: only canonical venues referenced by prepared records. No new venue publication state is assigned.
- `quarantine.json`: identifiers/reason codes for malformed times, unverified units, unsupported/duplicate metrics, conflicting identities, missing mappings and other ambiguities. Conflicting duplicate source IDs quarantine **all** occurrences; input order cannot choose a winner.
- `excluded.json`: source IDs outside exact `public`/`approved` status. Private, pending, spam and unknown statuses cannot become eligible through this tool.
- `manifest.json`: written last, includes input/mapping hashes, output checksums, full count reconciliation, `preparationOnly: true` and `publishAuthorized: false`. A directory without this final manifest is incomplete and must not be consumed.

Only supported exact units are accepted: CO₂ ppm, temperature °C, humidity %, PM₂.₅ µg/m³. Greek `μ` and micro sign `µ` are equivalent spellings. There are no inferred units or conversions. At least one supported measurement is required. Missing values stay absent. Unknown additional measurements quarantine the whole reading instead of silently discarding source data. Valid zero and negative temperatures are preserved. Timestamps require explicit offsets and cannot be later than the declared snapshot.

Contributor IDs, notes, images and organization contact metadata are omitted from prepared records. The restricted original snapshot is still needed for reconciliation; preparation does not delete or migrate it. Source-record checksums cover the original record, with measurement array order normalised. This is integrity evidence, not a cryptographic signature or proof of source authority.

## Rehearsal and remaining work

```sh
python3 -m unittest discover -s services/migration -v
```

Tests use explicitly isolated fixtures, including real filesystem/CLI checks for permissions, checksums, refused overwrites and redacted errors. CI runs the same suite. No production records are included in tests.

The source database's deployed schema/RLS, approved complete export, account linking, destination ledger/checkpoints, transactional database import, summary/outbox reconciliation and rollback remain separate required work. The old IndoorCO2Map importer must not be repurposed to bypass these gates. Destination application/database hosting must follow the agreed Sydney deployment plan.
