# Reproducible performance checks

Run from the repository root. Keep synthetic data isolated; never use production credentials. Raw reports/screenshots live in ignored `artifacts/`; reviewed evidence is summarised in `docs/performance.md`.

## HTTP/WebSocket mixed load

Create `icaan_test` using README instructions, then:

```sh
python3 scripts/performance-check.py --minutes 1
# One-hour local soak (no paid providers):
python3 scripts/performance-check.py --minutes 60
```

Requires Go in PATH (or `GO_BINARY`). Tests 1,000 synchronised authenticated uploads, then 1,000 per minute for the requested 1–60 minutes, with 100 live connections and 1,200 mixed detail/history/tile queries per minute. Both runtime and administrator URLs must point to local `icaan_test`. The real Go HTTP/WebSocket handlers use PostgreSQL and the restricted runtime role, with the race detector enabled. Retries honour the two-second Retry-After plus jitter. The load runner executes only this test with a 65-minute outer timeout, avoiding concurrent integration-test mutations.

Measures acknowledgement-to-socket receipt, not browser paint. At 60 minutes, verifies 61,000 stored/acknowledged events and 6.1 million expected deliveries. Fixed-size monotonic timestamp arrays bound the generator's receipt tracking. Fails on missing deliveries, failed requests/streams, count mismatch, p95 socket delay over 5 seconds, detail/history p95 over 500 ms, or a sustained run falling more than five seconds behind its schedule. Removes only its own fixtures and their outbox rows afterwards.

Reports: `artifacts/mixed-load-Nm.json`; progress: `artifacts/mixed-load-Nm.json.progress.json`, updated atomically every 30 seconds. The final report records source revision/hash, cache conditions, achieved upload rate and periodic heap/goroutine/pool samples. Heap includes the API plus generator but excludes the race detector's native memory and the database process. A progress file alone does not prove a live process or a completed test. Do not start concurrent load runs against the same database. Full 90-day capacity, physical browser rendering and managed-instance resource/cost gates remain separate.

## Storage and archive

```sh
python3.13 -m venv .venv
.venv/bin/pip install -r services/archive/requirements.txt
docker compose exec -T db createdb -U postgres icaan_bench
.venv/bin/python scripts/run-storage-benchmark.py --days 1
.venv/bin/python scripts/archive-check.py --integration
```

Storage uses equal production-width raw columns/indexes, but direct owner SQL; it excludes event-key registry/outbox/metadata and is not an ingestion capacity benchmark. Fixtures are retained. Full comparison: `--days 90` on a suitably sized isolated host, at least 150 GiB free as a conservative safety guard. Do not infer full-scale acceptance from the one-day sample. Archive integration uses real PostgreSQL and Parquet, replacing only remote object transport; R2 network/credentials and managed recovery still require verification.

## Browser and providers

Start the API and production web build, then run checks one at a time without restarting services mid-run:

```sh
pnpm test:e2e # external hosts blocked; internal-only searches
# Only after agreeing a TOTAL provider test budget:
node bench/browser.mjs --allow-provider-requests --runs=1
python3 bench/search.py --allow-provider-requests --max-credits=2
```

Completed benchmark: 20 cold contexts (further repeats are stopped to conserve quota). The runner now permits at most three explicitly opted-in loads. Profile: Pixel 7 emulation, 4x CPU slowdown, 9 Mbps down / 2 Mbps up / 80ms latency. Requires a real Mapbox token and visible map container; fails instead of timing a blank map. Reports ready time, animation-frame intervals, long tasks and HTTP errors. Uses the actual licensed preview dataset (75 venues/603 readings), not dense/full-scale proof. Real physical devices, cold/warm AU/EU/US runs, dense data and commit-to-visible-paint remain gates.

Search smoke sample uses nine well-known landmarks across AU/EU/NA through our real API; it is not independently verified coverage. Provider cache state is unknown. Expand `coverage.csv` to 240 independently checked cases (80 per region, half addresses/half named venues), with source and expected match/location. Require >=95% addresses and >=90% named venues in the top five in each region. Do not count any nonempty response as a correct match. Current full-sample coverage is unverified.

## Provider-free production map journeys

Build with the isolated token and benchmark probe, then run against a fresh server. Stop any other server listening on port 3000 first. Run these checks serially on an otherwise idle host.

```sh
NEXT_PUBLIC_ICAAN_RENDER_BENCH=1 \
  NEXT_PUBLIC_API_URL=http://localhost:8080 \
  NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=pk.eyJ1IjoiaXNvbGF0ZWQtZml4dHVyZSIsImEiOiJmaXh0dXJlIn0.invalid pnpm build
CI=1 ICAAN_MAP_JOURNEY_BENCH=1 ICAAN_BENCH_LABEL=before \
  pnpm exec playwright test tests/map-journey-performance.spec.ts --workers=1
CI=1 ICAAN_RENDER_BENCH=1 \
  pnpm exec playwright test tests/map-label-performance.spec.ts --workers=1
```

Use a distinct `ICAAN_BENCH_LABEL` for the comparison build. Set `ICAAN_EXPECT_STABLE_LABEL_LAYOUT=1` on the build with the age refresh change to verify that ordinary camera settles leave the label layout alone and that metric, zoom and tab visibility changes refresh it when due. There is no API or database prerequisite. The journey profiles the actual app with one synthetic timestamped MVT venue, a background-only basemap and a mocked public socket. Each profile has three cold/warm pairs and verifies Chromium cache reuse for warm static assets. Search timing starts at the internal request and excludes debounce. Live timing starts in the receiving browser and ends when the new overlay is queryable in the renderer. Frame intervals and render events are proxies for presented frames. The separate 10,000-point benchmark compares circles, values and values with ages on the same warm pan/zoom path.

Reports are written to `artifacts/map-journey-<label>-<profile>.json` and `artifacts/reading-label-performance-compact-<profile>.json`. The probe is compiled out when `NEXT_PUBLIC_ICAAN_RENDER_BENCH` is absent. The benchmark build is for local profiling only.

For a mobile control, repeat the dense benchmark with `ICAAN_DENSE_BASELINE=1` and `--project=mobile`. It writes a separate `reading-label-performance-control-mobile.json` using the original six-pixel point radius.

Run `node tests/database/map-labels.mjs` with the local test database available and `ICAAN_TEST_PYTHON` pointing to Python with psycopg. The rollback-only fixture times tile, snapshot, revision, search, detail and hourly history reads. The command writes individual samples to `artifacts/map-label-database.json` and fails if any measured current query exceeds 200 ms.

## Provider-free live rendering check

With the local API and a completed production web build running, use:

```sh
node bench/live-rendering.mjs --runs=3 --report=artifacts/live-rendering.json --expect-no-empty-refresh
```

This isolates redundant tile refresh work: an empty local style, real local public MVT data, and synthetic WebSocket revisions. All external HTTP/WebSocket traffic is blocked. No data is written. Each run sends ten unchanged-viewport messages at one per second, then verifies stale-message rejection, a changed point, resync and a count change. Unchanged deltas must request zero tiles; the affected paths must still refresh. Reports include build, device/CPU profile, tile requests, frame intervals and long tasks. This is not a real-basemap FPS/load-time benchmark or commit-to-paint proof. Run it without other browser/load tests or builds competing for the host.

## Cost worksheet

Fill `cost.json` with measured total storage, dedup/outbox growth, compute, archive accumulation, backups, egress and tax. Mapbox maps/Geoapify search are selected, but production capacity remains gated. Budget alerts are not hard caps. Do not shorten retention or weaken durability/isolation to fit $150/month.


The manual GitHub Actions workflow accepts 1, 10 or 60 sustained minutes and preserves `artifacts/mixed-load-*.json`, including separately named progress snapshots on failure. Normal push/PR checks do not run the long soak. The workflow allows 90 minutes for the checks plus a requested hour-long run; the Go load test still has its own bounded timeout.
