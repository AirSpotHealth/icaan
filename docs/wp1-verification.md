# Verification and reproducible tests

The following checks were recorded on 19 December 2026 using the Sydney pilot and isolated development builds. That snapshot covered migrations 001–030. Version 0.2.0 adds migration 031 and a [separate device walkthrough](airgradient.md). The numbers below describe specific runs. Use the CI results on your revision for current checks.

## What a contributor can run

1. Start in an empty directory containing the source tree. Use the [setup instructions](../README.md#local-setup) through migration. Keep the database empty. Create the test database once as described in the README. Use a dedicated Compose project and unused ports 55432, 3300–3302. The setup script creates credentials. Leave hosted provider variables empty.
2. Run the following on macOS or Linux with Docker, Bash, OpenSSL, Node, pnpm, Python and Go. Use a separate checkout for this test build. Its public Mapbox token deliberately cannot load real maps.

```sh
pnpm exec playwright install chromium
NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=pk.isolated-browser-tests NEXT_PUBLIC_API_URL=http://127.0.0.1:3301 pnpm build
pnpm exec playwright test --config playwright.workspace.config.ts --reporter=dot
pnpm exec playwright test --config playwright.offline.config.ts --reporter=dot
python3 scripts/participation.py
python3 scripts/go-check.py --integration
python3 scripts/performance-check.py --minutes 1
pnpm typecheck
pnpm test
pnpm check:schemas
python3 -m unittest discover -s tests/contracts
python3 -m unittest discover -s tests/examples
python3 -m unittest discover -s services/migration
```

The participation runner creates a separate `icaan_browser_test` database from the clean template and removes that clone on exit. It refuses a populated template or an existing database of that name. The Go test starts its own isolated identity provider and API. Synthetic identities exist only within the test processes. The browser uses a production build of Next.js and intercepts provider traffic. Registration and approval run through the actual service and database. Email confirmation and Google consent are simulated.

3. For the archive and recovery tests, use a Python 3.13 virtual environment with the archive requirements installed. Run against the disposable stack only.

```sh
python3.13 -m venv .venv
. .venv/bin/activate
python -m pip install -r services/archive/requirements.txt
python scripts/archive-check.py --integration
python scripts/rehearse-restore.py
ICAAN_TEST_PYTHON="$(command -v python)" node tests/database/map-labels.mjs
```

4. Build again without fixture overrides for normal use. Run the application and try the [read-only export](../examples/README.md#read-public-co₂-observations-for-a-viewport). A new database returns just the column headings.

## Evidence from this run

168 browser checks passed across two profiles. Email and Google in the automated suites use isolated providers. Repeated test runs count once. The final dialog includes a public location warning and private photo notice. We repeated the complete account and database suites and both profiles of the offline search suite after adding the notice.

| Area | Observed result |
| --- | --- |
| Startup | Fresh source archive, frozen installation, random credentials and 30 migrations applied in sequence. A clean checkout also built and started all three Docker services on isolated ports. Eight Chromium checks at 390 and 1,280 px verified the empty map, single reading dialog, disabled identity controls and no browser exceptions. Using the production publication and proxy flags in isolated Compose, a guest reading published immediately, retrying returned the same receipt and a second client could still use the report endpoint after the first reached its limit. Standalone Go and Next.js processes returned 200 for health, map, account and organisation pages. Protected organisation and review APIs returned 401 without a session. |
| Browser regression | 86 passes across desktop Chromium and emulated Pixel 7. Includes the text-only map header from 320 to 1280 pixels, guest and account entry in one dialog, Google callback binding and popup return, expired confirmation and recovery, renewal failures, saved readings, corrections and reviewer actions. Retrying a failed organisation queue preserves the reading review draft. |
| Browser through database | 32 passes on both profiles combined. Twelve ran with manual review and twenty with immediate publication. New email signup required confirmation. Google returned to the application. Organisation applications were approved or declined with feedback. Pending applicants and other tenants could not issue keys. Owners generated and revoked both key types. Returning applicants could start a second registration, close it and reopen it with their draft intact. |
| Offline map | 50 passes across both profiles. Location updates, exports, search, map presentation, filters, reading labels, sharing and guest entry use isolated responses. External provider traffic is blocked. An earlier run missed the reconnecting state during a mobile viewport change. We updated that test to disconnect the settled socket and require a different connection afterwards. The corrected case passed three consecutive runs per profile. All 50 then passed together in 2.2 minutes. These reruns count once per profile. |
| Reading entry | Empty submission blocked. CO₂, negative temperature, zero humidity and zero PM₂.₅ survived entry. A guest reading was absent from public results before review and visible afterwards. A second submission referenced that venue. A signed-in reading stayed in history after a photo failure. |
| Privacy and retries | Tested invalid times, missing coordinates, unknown fields, conflicting IDs, simultaneous duplicate delivery, repeated delivery after publication, photo access and private note exclusion. A humidity-only reading appeared in detail, history and the humidity snapshot without a fabricated CO₂ value. |
| Automatic publication | Guest and account readings publish on submission. A second observation at the same selected venue superseded the first. Two simultaneous deliveries of a late observation left a single historical reading and preserved the latest state. The API accepted all 15 non-empty combinations of four metrics for guests and accounts in manual mode. With immediate publication enabled, each browser profile submitted all 15 combinations as a guest and signed in, checking updated venue details and history across 60 submissions. |
| Reports | An anonymous report was deduplicated. Changed revisions returned 409. Unauthenticated and non-reviewer access failed. A reviewer saw the original values after a newer reading arrived and marked the report checked without changing the public observation. |
| Photos | Selected, removed and reattached a guest image. Tested invalid image data, size limit, incorrect or absent key, private access, JPEG storage, duplicate upload, a different second image and a failed upload after saving. A signed-in user retried after HTTP 503. A guest retried after the upload response was lost. Both recovered with one attachment. Simulated email and Google sign-in kept the original draft, private photo and zero humidity value, then submitted once. |
| Limits | Verified separate minute windows for API reads, writes, tiles, search, photos and reports. Email actions returned 429 with a retry interval on attempt 21 and sign-out still worked. Both container routes isolated visitors behind one simulated Cloudflare edge and applied the same limit to a visitor changing between IPv4 and IPv6 edges. A direct visitor could not change their quota by varying the edge header. Unit tests checked separate windows for Google, email, recovery and password changes, trusted client isolation and expiry. Tested the 20 guest and 100 account submission limits and retry at quota. See [operating details](community-review.md#publication-and-limits). |
| Continuous observations | Three out-of-order batches of 480 minute samples for one venue, each sent twice, left 1,440 rows. The newest CO₂ value was 1,939 ppm. All four hourly counts matched, including zero humidity. Request 121 was throttled and a revoked device was denied. This replays one day of observations in batches. |
| Automated checks | TypeScript, 77 web unit tests, all three Go packages with race detection and local integration coverage, 10 contract tests, 10 example tests, 13 migration tests and 3 archive tests passed. OpenAPI 3.1 covers the 31 registered HTTP operations. The 35 standalone component schemas and three examples passed Draft 2020-12 validation. |
| Atomicity | A forced outbox failure rolled back automatic publication for both account types. No submission, measurement, venue, latest state or guest quota debit survived. |
| Recovery | A local restore matched catalog and table fingerprints. The owner and reviewer recovered the exact bytes of a private test image. An unrelated account received no image. The verifier detected deletion of the photo, reviewer or identity link and omission of a table. This used the same cluster and roles. Object storage and disaster recovery on another host were outside this test. |
| Map | The rollback-only PostGIS test decoded a dense street tile and checked label selection against the reference grid. It excluded private and pending venues. See the [recorded run](evidence/wp1-dense-map.json). |
| Extension | The new standard-library CSV reader returned 192 observations in a bounded Sydney viewport from the public API. It rejects truncated snapshots, keeps zeros and skips omitted values. |
| Earlier pilot | On 19 December the public site, database health and a venue lookup succeeded. An existing Google account completed sign-in and opened the organisation form, own readings and reviewer queue. The public HTTPS WebSocket returned a snapshot of 192 points and a public venue returned chart data. The organisation sign-in route redirected to Google through the intended provider with an HTTPS callback and PKCE. No live application, new identity, decision or test observation was submitted. |

Local environment used macOS arm64, Node 26.14.0, pnpm 10.25.0, Go 1.27.3 and PostgreSQL 17.5 with PostGIS and TimescaleDB. The browser runs used loopback networking and isolated fixtures. The dense SQL run used a warm local database and 10,000 public venues plus two non-public controls. It does not establish browser frame rate, physical phone latency or 90-day ingestion capacity.

## Visible device updates

The local production build `xejMR6HtMTGBmh7CbcgWk` used Chromium, an isolated map style, a loopback Go API, real WebSockets and the disposable database. With a venue and chart open, the elapsed times from HTTP acknowledgement until both displayed the update were 783, 790 and 794 ms on desktop and 81, 1,305 and 793 ms on an emulated Pixel 7. These six observations include browser assertion polling. They do not establish a production percentile. A late 500 ppm observation increased the chart to five samples and left the displayed reading at 703 ppm.

## Mixed workload

The [final run](evidence/wp1-mixed-load.json) used 1,000 synthetic devices, 100 WebSocket viewers and 100 simulated read client addresses behind a loopback proxy. After a simultaneous burst, uploads continued at 16.66 events/s for one minute. The race detector was enabled. All 2,000 uploads were acknowledged and stored. All 200,000 expected socket updates arrived. The service returned 1,680 retryable overload responses with no final errors.

| Local measurement | p95 |
| --- | ---: |
| Burst upload including backoff | 8.99 s |
| Sustained upload | 99.1 ms |
| Acknowledgement to WebSocket receipt | 1.00 s |
| Venue detail | 17.4 ms |
| Chart | 21.6 ms |
| Tile | 32.3 ms |

Keep device reports staggered where possible. Simultaneous senders need retries. Browser paint and the interval from database commit to HTTP acknowledgement are outside the socket measurement. The run does not prove production capacity.

## Hosted checks

On the pilot, email signup, confirmation, sign-in and logout worked. Existing Google sign-in completed. First-time Google consent, organisation approval and separation of accounts were exercised locally with isolated identities. Two authorised temporary observations were submitted, one was retried, and the history contained two readings. A report was accepted. The temporary observations were removed.

We tested both a chart selection and a notification link on the hosted site using the AirSpot app’s URL builder and synthetic readings. The emulated phone and desktop checks verified the time, CO₂ value and instrument in the form after choosing a place. Neither test submitted a reading. A physical-device check is still outstanding.
