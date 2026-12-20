---
name: icaan-local-setup
description: Set up or diagnose a local ICAAN checkout and verify its documented developer workflow. Use for onboarding and an independent local setup rehearsal.
---

# ICAAN local setup

For an independent trial run `python3 scripts/demo.py` from a Git clone with the README prerequisites. For unattended verification install dependencies with `pnpm install --frozen-lockfile`, run `pnpm exec playwright install chromium` then `python3 scripts/demo.py --check`. Verify creation and removal of the disposable project. See [first reviewer](../../docs/reviewer.md) for a persistent installation.

Work from the ICAAN repository root, identified by `package.json` name `icaan-map`. Start with [AGENTS.md](../../AGENTS.md), [onboarding](../../docs/onboarding.md) and the [README](../../README.md). Inspect current files and running processes before assuming a setup step is missing. Preserve existing environment files and unrelated changes.

## Establish the environment

- Use the pinned package manager and the toolchain versions in README and CI. `GO_BINARY` can point to an existing Go executable for the Python helpers. Do not copy a previous developer's absolute toolchain paths.
- For a new checkout, `python3 scripts/init-local.py` creates random local database credentials and refuses to replace an existing `.env`. Follow README's install, Compose and migration sequence. Keep credentials out of output and version control.
- Runtime database connections use the restricted login; migration/archive ownership belongs to separate processes. Supabase supplies identity, while the local sensor/submission database is PostgreSQL in Compose. Do not create another hosted Supabase project merely to run local tests.
- The empty application and isolated tests can run without real provider credentials. A real basemap needs a restricted Mapbox public token; Geoapify stays server-side. Account fixtures do not verify real email or Google sign-in.
- Create `icaan_test` from the pristine migrated local database **before** importing any real records, as README describes. If the template is already populated, use a separate clean local environment; do not clone private/real data into destructive tests.

## Run and verify

Start the API and completed web build using README. `/healthz` is the API health route. Check root/account pages, the honest empty state, and private-route rejection without credentials. Missing configuration must be visible rather than disguised by sample public readings.

For checks that do not require a database or mapping provider:

```sh
pnpm check:schemas
python3 -m unittest discover -s tests/contracts -v
python3 -m unittest discover -s tests/examples -v
python3 -m unittest discover -s services/migration -v
pnpm typecheck
pnpm test
```

Database checks use `python3 scripts/go-check.py --integration` only with local `icaan_test`. Account/review UI checks use `pnpm exec playwright test --config playwright.workspace.config.ts`; read its fixture server first and provide the isolated build described in CI. Do not rebuild the same output while another browser session/test is using it.

## Delivery boundary

Record checkout revision, tool versions, actual commands, observed failures and any manual steps needed. A successful local rehearsal is local evidence; hosted deployment, real account delivery, restored backups and physical-mobile performance require their own checks.

For deployment requests, read [deployment](../../docs/deployment.md) and [forking](../../docs/forking.md). Sydney is the agreed API/database region. Verify current provider availability and the capacity/cost gates before provisioning. Cloudflare artifacts must use the repository's `build:cloudflare` wrapper, which excludes server credentials; do not bypass it with a raw adapter build. The historical Frankfurt configuration is not the current deployment choice.
