# Source attribution and daily AirSpot submissions

AirSpot runs the daily job and sends batches to the same [public iCAAN API](../contracts/openapi.json) available to other registered contributors. iCAAN needs no AirSpot database credentials. The timer is opt-in. Keep the earlier direct database importer disabled.

## Provenance

Migration [038](../db/migrations/038_reading_origins.sql) separates the credited source, submission method and contributing organization. Each public label is resolved from the private source registry for the authenticated organization. The caller cannot supply display labels. The original reading UUID from AirSpot is stored separately from the local event ID. This supports earlier previews whose event IDs differ. UUIDs from upstream platforms before the AirSpot import may be unavailable.

| Registered code | Original source | Method | Original IDs at the December 9 baseline |
| --- | --- | --- | ---: |
| indoor-json | IndoorCO2Map | JSON import | 18,567 |
| trackers-api | CO₂ Trackers | API import | 6,006 |
| raven-csv | Raven Clean Air Map | CSV import | 5,523 |
| airspot-csv | AirSpot | CSV import | 3 |
| airspot-manual | AirSpot | Manual entry | 580 |
| airspot-device | AirSpot | Device | 425 |

The contributor for all six is AirSpot. Only populate license when supported by reviewed evidence. GET /api/v1/venues/{id} returns credit for the latest observation and distinct credited sources at that venue. Never label historical averages with the latest reading's source. The public projection excludes internal IDs, keys and permission references.

## Existing data

Use [origins.backfill](../services/migration/origins.py) in an explicit local transaction on a dedicated copy. Provide the target organization, verified AirSpot export with organizations(name), approved organization name to source UUID mapping and permission reference. The helper checks the AirSpot UUID, timestamp, CO₂ value and units before assigning credit. For preview records the local projection must contain the extracted AirSpot reading UUID in provider_id. Conflicts abort the transaction. This helper covers the reconciled single-metric snapshot. Future multi-metric submissions use the API.

The local projection includes public venues and observations only. It uses a local AirSpot organization and local device references. The display database uses 30-day historical chunks and must not be used for archive expiry tests. The 2,166 previews remain counted separately. Attribution does not adjudicate duplication.

## Organization contribution API

After applying the migrations through 038, register permitted sources under an approved organization in app.contribution_sources. A separate operator issues a random 32-byte key encoded as 64 hex characters. Store only the SHA-256 hex digest of that text in app.contribution_keys.key_hash, with the organization ID and explicit new-venue policy. Keep the secret solely on the publisher's server. Set revoked to true to disable the key. Device tokens cannot authorize this route. Do not grant the browser or publisher direct access to these tables.

POST /api/v1/contributions accepts 1–100 readings with Authorization set to Organization followed by a space and the secret key. Use a stable globally unique event UUID, immutable times with offsets, measured values in the specified units and a registered sourceCode. Other contributors can use their own code registry. The response maps each UUID to published, review, skipped, duplicate or conflict. Unknown sources or revoked keys reject the batch atomically. Retrying unchanged events is safe. Changes require separate reconciliation.

Review pending IDs through an authorized operator connection.

```sql
SELECT event_id, code, reason, reviewed_venue
FROM app.contribution_receipts WHERE outcome = 'review';
```

Resolve an uncertain identity by setting reviewed_venue to a verified venue in the same organization. The sender retries pending items. The API rechecks public visibility, organization, distance, time window and frequency. This queue is separate from community submissions. The old app.airspot_sync ledger from migration 037 is unused by the API.

## Local verification

All 33,270 original public events received credit, representing 31,104 source IDs. The AirSpot worker used public GETs and a loopback iCAAN API key. Of 25 newer readings, 18 were published locally with new venues enabled and seven held for review. Replay created no duplicate readings. The resulting projection contains 33,288 credited events representing 31,122 distinct source records. Production and hosted scheduling remain unchanged.

Run python scripts/wp2-check.py and python scripts/go-check.py --integration on the isolated test database. See the AirSpot Map repository under scripts/icaan for the sender, tests and systemd units.
