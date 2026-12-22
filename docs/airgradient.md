# Connect an AirGradient monitor

Use a computer on the same trusted network as the monitor. It reads the monitor's local HTTP API and sends measurements to your iCAAN API. The monitor needs no iCAAN password, firmware changes or AirSpot app. The computer must stay on for continuous polling.

## Try it without hardware

From a Git clone with the [prerequisites](../README.md#local-setup), run `python3 scripts/demo.py`. Wait for the local simulation message and open [the demo](http://127.0.0.1:3380). No hosted sign-in or provider keys are needed. The coloured grid replaces the basemap. The library and monitor values are simulated. The API, database, permissions, chart and CSV export are real application code.

1. Choose **Owner** in the top bar. Register a group called Practice network. Choose **Reviewer**, open **Applications** and approve that organisation. Switch back to **Owner**.
2. Choose **Manage** beside Practice network, open **API keys**, then select **Create API key** and **Generate API key**. Save both the device ID and API key privately. The key appears once. Dismiss it with **I have saved this key**. A key labelled **Needs a venue** cannot upload yet.
3. In **Devices**, select **Assign venue**. Name the room Practice room. Use latitude `-33.881` and longitude `151.202` in this demo only. Leave the start time blank and automatic publication unchecked. Select **Save venue**.
4. In a second terminal at the repository root, run the following in Bash or Zsh. Paste the ID and then the key at the two prompts. The key stays out of shell history.

```sh
export ICAAN_API_URL=http://127.0.0.1:3381
printf 'Device ID > '
read -r ICAAN_DEVICE_ID
printf 'Device API key (hidden) > '
read -rs ICAAN_DEVICE_TOKEN
printf '\n'
export ICAAN_DEVICE_ID ICAAN_DEVICE_TOKEN
python3 examples/airgradient.py http://127.0.0.1:3381 --send
unset ICAAN_DEVICE_TOKEN
```

5. Expect `accepted: 1`. Under **Manage sensor**, refresh the readings. Check 713 ppm and PM₂.₅ of zero. Choose **Publish reading**, then **View on map** and open the history chart. In the second terminal, `python3 examples/viewport_csv.py --origin http://127.0.0.1:3381` should include readings of 625 and 713 ppm.
6. Press Ctrl+C in the first terminal to stop the demo and remove its volume. Run it again to start from scratch. Every run generates new IDs and credentials. Never reuse demo values on a shared map.

To automate those steps, run `pnpm install --frozen-lockfile`, `pnpm exec playwright install chromium`, then `python3 scripts/demo.py --check`. On Linux you may need Playwright's OS dependencies. The demo uses a temporary build of Git-tracked files, local Docker and free loopback ports 3380, 3381 and 55439. It downloads development dependencies when needed. Use a trusted local computer, never a shared server, public tunnel or remote Docker context. Anyone on that computer can act as either demo user. If interrupted by a power failure, identify the exact random `icaandemo…` project in `docker compose ls -a` before removing only that demo's containers and volume.

## Check a physical monitor

- [ ] Record the model, firmware and test date. [AirGradient's firmware guide](https://github.com/Open-Air-Foundation/firmware-one-openair/blob/master/docs/local-server.md) describes the ONE and Open Air local API from 3.0.10. This adapter needs a CO₂ sensor returning `rco2`. A PM-only monitor cannot submit this batch type.
- [ ] Wait for warm-up. Synchronise the computer clock. Set `MONITOR=http://192.168.1.42` using your actual private IPv4 address, or use `http://airgradient_SERIAL.local` with the device serial. No trailing slash. Try the IP if mDNS fails. Keep the unencrypted monitor interface on your LAN.
- [ ] Run `python3 examples/airgradient.py "$MONITOR"`. This reads `/measures/current` once, with no upload. Compare the output with the local JSON. The display may use corrected values. No cloud API key is needed.
- [ ] First repeat the demo above with a real monitor, replacing only the sensor URL in the Python command with `"$MONITOR"`. Use the demo API origin and expect the observed values. Check the owner queue, time, map and chart. Record discrepancies privately. Stop the demo.
- [ ] For persistent use, choose an authorised instance running v0.2.0 or later. For [your own installation](forking.md), configure [identity and the first reviewer](reviewer.md). Use the normal website to apply and have a separate reviewer approve the group. Generate a device API key. Only an approved owner can assign a public venue. Choose an existing venue belonging to the group or enter an authorised public name and decimal coordinates. Never use the demo coordinates for a real site.
- [ ] Repeat the terminal prompts with the new device ID and key. Set `ICAAN_API_URL` to the API's HTTPS origin without a path, or `http://localhost:8080` on a local installation. Run `python3 examples/airgradient.py "$MONITOR" --send`. Check the accepted count and publish the first reading manually. In a signed-out window, verify the venue, values and time. Never publish a home address or raw sensor identifiers without authorisation.
- [ ] For ongoing reporting, choose **Manage sensor**, confirm the venue and opt into automatic publication if appropriate. Save changes. Run `python3 examples/airgradient.py "$MONITOR" --send --interval 60`. Confirm a second observation in history. For multiple monitors, stagger start times across the minute to avoid a burst of simultaneous uploads and retries. Ctrl+C stops polling. Unset the token after use. A permanent installation needs a supervised process with private environment settings and failure monitoring.

## What is sent

| Monitor field | iCAAN field | Meaning |
| --- | --- | --- |
| `rco2` | `co2` | CO₂ in ppm. The adapter rejects missing, zero or negative warm-up/error values. |
| `atmp` | `temperature` | Raw °C. Negative temperatures are valid. |
| `rhum` | `humidity` | Raw relative humidity in percent |
| `pm02` | `pm25` | PM₂.₅ mass in µg/m³, distinct from particle counts |

Missing or null optional fields and a −1 sentinel for humidity or particle mass are omitted. Other invalid values stop the poll. Zero humidity and PM₂.₅ are preserved. The bridge uses raw fields, source `AirGradient`, schema version 1 and an empty quality flag list. Serial, Wi-Fi information and calibration settings stay off the upload. Each successful local poll is a new observation stamped in UTC at poll time. The endpoint gives current values, so the adapter cannot reconstruct missed samples or detect a frozen device. Use one poller per device.

## Moves, retries and key changes

The [API contract](../contracts/openapi.json) documents GET and POST `/api/v1/organizations/{id}/devices/{deviceId}/assignment`. Use the owner's bearer session for setup and approval. POST either `venueId` or `name`, `latitude` and `longitude`, with an explicit `autoPublish`. For moves or policy changes include `previousVenueId`. The optional `effectiveAt` is an RFC 3339 timestamp. The UI accepts local time. The new interval starts at that instant and earlier readings retain their venue and publication policy. The start cannot be in the future, more than 364 days ago or at/before an existing observation for the device. Pause the poller during a move. Resolve a 409 by refreshing and checking times. The owner queue shows the latest ten pending items per active sensor. Publishing reveals earlier items. For older items with known IDs, owners can also use the measurement approval endpoint.

The adapter writes a private `~/.icaan/outbox/DEVICE_ID.json` before sending. This contains local network metadata and the immutable batch, never the key. Transient failures use the [uploader's bounded retries](../examples/upload_batch.py). After failure the process stops. Fix the cause and rerun the same command. It replays the saved bytes before polling again. A duplicate or skipped sample also completes delivery. Poll every three minutes with `--interval 180`. The server skips readings less than 60 seconds apart for one device. A single run that replays a sample exits after delivery. Keep the outbox on a private local filesystem supporting hard links. Do not run two processes for the same key.

- **401** — check the device credential and revocation. **403** — check the organisation, device ID and assignment at the recorded time. **409** — reconcile an event mismatch before continuing. **429** — respect the retry delay.
- A sample older than 24 hours needs a backfill. Preserve the original file and check whether it already committed. For an undelivered sample within 364 days, export the saved `body` JSON to a private batch file, change only the batch's `backfill` to true and use [upload_batch.py](../examples/README.md). Reconcile the acknowledgement before moving the pending file out of the queue. Never invent a new time or event ID to bypass a conflict.
- For routine rotation, stop polling, drain the outbox and review remaining readings before revoking. Create a replacement device key, assign the same venue, switch **both** ID and token, verify one fresh sample, then revoke the old key. For a suspected leak revoke immediately. A revoked device cannot upload or be managed. A replacement has a new device ID, so never replay old files under it.
