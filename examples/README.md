# Device API for sensors and apps

In **Organizations → Manage → API keys**, select **Create API key**, label the device and choose **Generate API key**. Store the device ID and one-time secret securely. Have an owner assign the device to its public venue before uploading.

Send readings to `POST /api/v1/measurements/batches` over HTTPS with `Authorization: Device <key>` and the matching `deviceId` in the body. Keep credentials on a trusted device or server. For a mobile app, authenticate the user on your backend and check their access to the device before forwarding readings. Never bundle a shared secret in a mobile build. Use separate devices for different venues.

New encrypted prefill keys are no longer issued. Existing prefill links still work. To withdraw legacy access, open **Organizations → Manage → Settings** and choose **Revoke access**.

## Upload example

Use the [AirGradient walkthrough](../docs/airgradient.md) to issue a key, assign a venue, read a local monitor and publish the first measurement. A device key alone cannot upload.

`upload_batch.py` is a dependency-free Python 3 example for authenticated HTTPS batch ingestion. It sends an existing file and preserves its bytes and event IDs on every retry. It does not fabricate sensor values, generate identities, alter observation times or provision devices.

From the repository root, inspect the bundled **synthetic documentation fixture** without making a network request:

```sh
python3 examples/upload_batch.py contracts/examples/measurement-batch.json
```

The fixture's device/event IDs, date and measurements are illustrative. It is not an approved real reading, is not seeded into the application and must never be sent to a public or production map. Its fixed date will eventually fall outside the ingestion window. Use actual device-assigned identities, fresh event UUIDs and real observation timestamps/measurements for your own input file. Persist that file until delivery is acknowledged.

Validate input against [Batch.schema.json](../contracts/schemas/Batch.schema.json) using a Draft 2020-12 JSON Schema validator with format assertions enabled. The dry run only checks JSON framing, byte size and event count; it does not replace schema or service validation. Ownership, clock windows, historical assignment, duplicate conflicts and UTF-8 byte limits are enforced by the service. Units are ppm CO₂, °C, percent relative humidity and µg/m³ PM₂.₅. `qualityFlags` must be an explicit array, even when empty, and `backfill` must be explicit. Omit absent optional metrics; do not invent zero values.

For an authorised real upload, configure `ICAAN_API_URL` (API origin) and `ICAAN_DEVICE_TOKEN` in the process environment through your secret manager or local shell, then run:

```sh
python3 examples/upload_batch.py /absolute/path/to/real-batch.json --send
```

HTTPS is required except for loopback development. Redirects are refused so a device credential cannot be forwarded elsewhere. Neither credentials nor raw readings are printed. The example makes at most five attempts with a 20-second timeout per request and bounded retry pauses. Retryable HTTP failures and ambiguous network failures replay the exact original body. `Retry-After` is honoured; a pause longer than 60 seconds ends this invocation instead of retrying earlier than the server permits. Conflicts, invalid input and authentication failures do not loop.

A successful result reports `accepted`, `duplicates`, `skipped` and `revision`. The three counts must account for every event. We recommend one sample every three minutes. New events less than 60 seconds from a stored observation on the same device are skipped. Exact retries are duplicates. Use backfill for observations over 24 hours old, up to 364 days by default. Retain an unacknowledged batch for retry or investigation. An upload acknowledgement proves receipt, not automatic public visibility: device policy and moderation still determine publication. The client has no access to private server credentials and cannot bypass these rules.

Run isolated transport tests with `python3 -m unittest discover -s tests/examples -v`. They use in-memory responses, never Mapbox, Geoapify, hosted identity, a real device or a database. A real HTTPS/device interoperability test remains separate from these checks.

## Read public CO₂ observations for a viewport

This read-only integration uses the public snapshot API and Python's standard library. Run it against a local API to inspect the latest approved observations in a Sydney bounding box. Each row gives a venue ID, observation time and CO₂ concentration. An empty viewport produces just the column headings. If the response is truncated, use a smaller bounding box.

```sh
python3 - <<'PY'
import csv
import json
import sys
from urllib.parse import urlencode
from urllib.request import urlopen

bounds = urlencode({"west": 151.19, "south": -33.89, "east": 151.23, "north": -33.85})
with urlopen(f"http://localhost:8080/api/v1/map/snapshot?{bounds}", timeout=10) as response:
    snapshot = json.load(response)
if snapshot["truncated"]:
    sys.exit("Narrow the bounding box to read all observations.")
rows = csv.writer(sys.stdout)
rows.writerow(["venue_id", "observed_at", "co2_ppm"])
for point in snapshot["points"]:
    rows.writerow([point["id"], point["observedAt"], point["co2"]])
PY
```

For a deployed instance, use its HTTPS API origin. See the [snapshot schema](../contracts/schemas/Snapshot.schema.json) for the response fields and the [API contract](../contracts/openapi.json) for metric and time filters.

### Export other measurements

Run [viewport_csv.py](viewport_csv.py) from the repository root against your local API. Select one of `co2`, `humidity`, `temperature` or `pm25`. Bounds are west, south, east and north in degrees. This program fetches one bounded public snapshot, retains zeros, omits absent readings and refuses partial exports. It uses neither a device credential nor external map tiles.

```sh
python3 examples/viewport_csv.py --metric humidity --bounds 151.19 -33.89 151.23 -33.85
```

Add `--include-revision` to append a `revision` column when comparing exports.
It contains each point's revision, which can differ from the snapshot revision.
Without the flag, the CSV still has three columns.

### Example data

The [organisation application](../contracts/examples/organization.json) and [guest observation](../contracts/examples/guest-reading.json) are synthetic examples for offline validation. The observation intentionally omits CO₂ and records zero PM₂.₅. Validate the files against [OrgRegistrationInput](../contracts/schemas/OrgRegistrationInput.schema.json) and [GuestInput](../contracts/schemas/GuestInput.schema.json). Never submit examples to a hosted endpoint. The [participation test](../tests/workspace/participation.spec.ts) demonstrates approvals, key management and publication against a temporary local database.
