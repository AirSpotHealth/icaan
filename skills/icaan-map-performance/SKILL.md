---
name: icaan-map-performance
description: Diagnose or change ICAAN map rendering and live-data performance using quota-safe browser checks and reproducible local benchmarks. Use for map UI, tile, viewport and live-update work.
---

# ICAAN map performance

Read [AGENTS.md](../../AGENTS.md), the relevant [performance evidence](../../docs/performance.md), [benchmark guide](../../bench/README.md) and [verification guide](../../docs/wp1-verification.md). Identify the slow journey and its current evidence before choosing a change.

## Protect the interaction and renderer

Keep the basemap instance mounted while search, filters, location details and the single reading dialog change. Camera movement belongs to the renderer; avoid per-frame React state and per-reading DOM markers. Points, counts and reading labels use GPU layers. Inspect `map-canvas.tsx`, `map-reading-labels.ts` and their existing tests before adding another rendering path.

Preserve exact broad-area counts and bounded labels. A selected metric must agree across tiles, viewport snapshots, live overlays, lists, CSV and shared links. Missing values stay absent; old tiles must not show values under a newly selected unit. Keep revision, reconnect, resynchronisation and public-withdrawal protections intact.

Keep the map controls compact and the contribution route one tap into one dialog. Test keyboard focus, close/cancel, empty/error states and 320px layouts as well as desktop. Prefer in-context controls over adding status badges or another permanent panel.

## Choose the smallest meaningful measurement

Use a stable production build. Stop/rebuild/restart deliberately; never run a build against output being used by browser tests. Inspect live benchmark process handles before starting another load run. Do not compete with an uncontended benchmark using other builds or tests.

Default browser fixtures block external Mapbox/Geoapify calls. Keep those guards; a styling or interaction check needs no paid provider requests. Suitable targeted checks include:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=pk.isolated-browser-tests NEXT_PUBLIC_API_URL=http://127.0.0.1:3301 pnpm build
pnpm exec playwright test --config playwright.offline.config.ts tests/map-measurements.spec.ts tests/map-reading-labels.spec.ts
pnpm exec playwright test --config playwright.workspace.config.ts tests/contribute.spec.ts
```

Run in a separate clean checkout with ports 3300–3302 free. Each configuration starts its own servers. Never deploy this build. Omit the file names to run all cases in that configuration.

The separate `node tests/database/map-labels.mjs` tile check needs isolated `icaan_test` and `psycopg`. If the default Python lacks it, set `ICAAN_TEST_PYTHON` to a Python 3.13 environment installed from `services/archive/requirements.txt`, following the benchmark guide. Inspect each test's prerequisites before running it. Fixture rendering is useful for correctness but cannot establish real basemap load time.

For a backend/live change, use the local mixed-load runner when relevant:

```sh
python3 scripts/performance-check.py --minutes 1
```

This exercises 1,000 devices and 100 WebSocket viewers against the restricted database role. It measures acknowledgement-to-socket receipt, not commit-to-visible browser paint. Do not repeat the hour-long soak for an unrelated CSS change. Full 90-day storage testing has a separate disk/capacity guard; do not bypass it or relabel a small fixture as full-scale evidence.

Actual provider or physical-device measurement needs a declared profile and a total request budget. Use the explicitly bounded commands in the benchmark guide only within an agreed budget; never enable provider traffic across the whole browser suite. Preserve attribution.

## Report evidence precisely

Record revision/build, dataset and metric, region, hardware/browser, network, CPU throttling, cold/warm cache, sample count, p95, dropped frames/long tasks and failures. Compare before and after under equivalent conditions. An emulated phone or software GPU is not physical mobile hardware; a UI screenshot is not a speed measurement. Document unresolved targets without claiming the production release gate has passed.
