# Developer onboarding

Start with `python3 scripts/demo.py` in a fresh Git clone for a [disposable sensor trial](airgradient.md). For a persistent installation [appoint the first reviewer](reviewer.md). See the [AI exercises](independent-trial.md) for prompts and expected results.

Start with [README local setup](../README.md#local-setup), [architecture](architecture.md) and [database invariants](database.md). The project is an isolated ICAAN repository; sibling AirSpot applications and production data are outside local development changes.

For a provider-free rehearsal, follow the [WP1 verification guide](wp1-verification.md) in a clean checkout. It covers the browser, the real local API, guest publication, organisation applications and recovery.

## First session

1. Read `AGENTS.md`, `README.md` and `CONTRIBUTING.md`. Check `git status` before editing so existing work is preserved.
2. Install the pinned toolchain/package versions listed in README. Run `scripts/init-local.py` only for a new local environment; inspect the script before rerunning it over existing configuration.
3. Start local Compose PostgreSQL, apply migrations and use the documented restricted runtime login. Keep owner/archive credentials out of the web/API. The server checks dangerous role privileges on startup.
4. Start Go and a completed web production build as described in README. Inspect `/healthz` and open the local app. A new empty database should be empty; do not add a synthetic public fallback to make it appear populated.
5. Configure separate provider keys only when needed. Mapbox is a public restricted build-time token; Geoapify and identity configuration are server-only. Real sign-in needs an approved identity project and callback configuration. Never reuse production secrets by copying another project's `.env`.
6. Create the isolated `icaan_test` database before loading any real/private records into its template. Follow README tests; do not run destructive fixture checks against `icaan` or a remote URL.

## Working areas

| Change | Start here |
| --- | --- |
| Map UI and single reading dialog | `apps/web/components/map-shell.tsx`, `map-canvas.tsx`, `reading-dialog.tsx` |
| Public location/history | `location-details.tsx`, `history.tsx`, `app/venues/[id]/page.tsx` |
| Identity/cookies | `apps/web/lib/services/`, account HTTP routes |
| API validation/authorisation | `services/api/internal/httpapi/` and `services/api/lib/services/` |
| Database/public projections | `db/migrations/` |
| Contracts/generated client | `contracts/openapi.json`, `pnpm generate` |
| Archive/recovery | `services/archive/`, `scripts/rehearse-restore.py` |
| Evidence and release gates | `docs/performance.md`, `docs/deployment.md` |

Database work belongs in service modules. Public read paths must use reviewed allowlisted projections. Do not hide provider outages, missing records or missing optional measurements behind invented values.

## Check a UI change

Use a stable completed build. Stop the old preview, rebuild, then restart before checking screenshots/interaction. Never build against the same generated output while tests are exercising a dev server. Default browser checks block mapping providers; keep this guard. Check 320/768/1024/1440px layouts, keyboard focus, errors and the one-dialog path without remounting the map.

Use the checks relevant to the change and record their actual result. A fixture screenshot demonstrates layout, not real provider performance. Do not run builds, browser suites or other load generators concurrently with an uncontended benchmark. A progress file is not a completed performance result.
