# iCAAN

Explore indoor air quality at a venue, see how readings change over time, or add a reading from your monitor. iCAAN also accepts batches from connected sensors and streams updates to the part of the map you can see.

[Explore the map](https://icaan.io) · [Latest release](https://github.com/AirSpotHealth/icaan/releases/latest) · [Changelog](CHANGELOG.md) · [Run locally](#local-setup) · [Read the API](contracts/openapi.json) · [Try an example](examples/README.md) · [Contribute](CONTRIBUTING.md)

[WP2 implementation and verification](docs/wp2-verification.md) covers the unreleased history changes.

## Try a sensor locally

With the [prerequisites](#local-setup) installed, run these commands in a terminal on macOS or Linux with a local Docker engine.

```sh
git clone https://github.com/AirSpotHealth/icaan.git
cd icaan
python3 scripts/demo.py
```

Open [the local demo](http://127.0.0.1:3380) when ready. Start as **Owner**, apply for an organisation and switch to **Reviewer** to approve it. [Connect a simulated or real AirGradient monitor](docs/airgradient.md) and publish your first reading. Ctrl+C removes this disposable database. The demo uses a local grid and simulated identities. It needs no mapping tokens, AirSpot account or hosted database. Use a trusted computer with ports 3380, 3381 and 55439 free.

For an automated check, install the locked packages and Chromium from the repository root, then run the walkthrough.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
python3 scripts/demo.py --check
```

## Where to start

| I want to… | Start here |
| --- | --- |
| Run an independent map | [Onboarding](docs/onboarding.md) and [forking](docs/forking.md) |
| Understand how a reading reaches the map | [Architecture diagram](docs/architecture.md), [database](docs/database.md) and [publication rules](docs/community-review.md) |
| Connect a sensor or export measurements | [Batch upload and CSV examples](examples/README.md), [OpenAPI 3.1](contracts/openapi.json) and [JSON Schemas](contracts/schemas) |
| Check what has been tested | [Verification](docs/wp1-verification.md) and [performance](docs/performance.md) |
| Plan a deployment | [Deployment](docs/deployment.md) and [migration and rollback](docs/migration-runbook.md) |

The normal installation is separate from the demo. The public repository contains the Next.js website, Go API, database migrations, archive worker, tests and deployment examples. It starts with an empty database. Use your own provider credentials for a live basemap, external search or hosted sign-in. The [isolated test suite](docs/wp1-verification.md) runs without provider accounts.

Project code is available under the [MIT licence](LICENSE). Read the [third-party notices](THIRD_PARTY.md), [code of conduct](CODE_OF_CONDUCT.md) and [private reporting instructions](SECURITY.md).

## AI coding workflows

[llms.txt](llms.txt) indexes the project. [AGENTS.md](AGENTS.md) links to three workflows for [setup](skills/icaan-local-setup/SKILL.md), [API integrations](skills/icaan-api-integration/SKILL.md) and [map performance](skills/icaan-map-performance/SKILL.md). They use repository-relative paths and normal project commands.

Try the [three example prompts and expected results](docs/independent-trial.md). Codex and Claude Code have project discovery links. Other assistants can open each SKILL.md directly.

## Local setup

```sh
git clone https://github.com/AirSpotHealth/icaan.git
cd icaan
```

Use Git, Bash, OpenSSL, Node 22.18+, pnpm 10.25.0, Go 1.27.3, Docker Compose v2 and Python 3.13. The pinned archive libraries do not have wheels for Python 3.15.

Compose uses the project name `icaan` by default. For a separate checkout, export a unique `COMPOSE_PROJECT_NAME` in each terminal before setup. Keep port 55432 free. For the integration checks, stop the API and keep the migrated database empty so the checks can clone it.

```sh
python3 scripts/init-local.py
pnpm install --frozen-lockfile
docker compose up -d --wait db
bash scripts/migrate.sh
```

Configure `.env` locally. Never commit it or paste keys into chat:

- `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`: preview public `pk.` token, restricted to `http://localhost:3000`; default public/read scopes, no secret scopes. Rebuild after changing it.
- `GEOAPIFY_API_KEY`: separate project key, used only by Go. Restart the API after changing it. Browser-referrer restrictions are not appropriate for this server-side call; use supported server restrictions.
- `SEARCH_DAILY_LIMIT`: total upstream request budget, not number of users/searches. Each combined lookup normally uses two credits; failures also count.
- Use the [Cognito settings](deploy/README.md#cognito-sign-in) for iCAAN accounts. Leave them blank for provider-free tests. Device authentication works independently.

In one terminal, start the API.

```sh
python3 scripts/run-api.py
```

In another terminal, build and start the site.

```sh
pnpm build
pnpm --filter @icaan/web start
```

For a persistent installation, [appoint a reviewer](docs/reviewer.md) and [connect a device](docs/airgradient.md). Open http://localhost:3000. The web start command serves Next's standalone build with its static assets. An empty database produces an honest empty state. Missing Mapbox credentials produce an explicit configuration notice, never a fabricated map.

To run the API in Docker instead of the host Go process, complete the local database/migration steps above, stop any host API using port 8080, then run `docker compose --profile app up -d --build api`. Check `http://localhost:8080/healthz`. The API receives the configured web origin, identity settings and search budget from `.env`. To also run the web in Docker, stop any host web process using port 3000 and run `docker compose --profile app up -d --build --wait api web`. This builds the web from the frozen lockfile, so host Node/pnpm/Go are not needed for the container path; Docker Compose, Python and Bash are still needed for local setup/migrations. This local container path is not a hosted deployment. See the [clean-container rehearsal](docs/deployment.md#portable-web-container).

A fresh checkout has no venue data. The [examples](examples/README.md) are labelled synthetic files for offline use. The participation runner creates its own disposable database. Do not copy an existing environment, backup or provider credentials into this tree.

## Posting readings

With the local launcher or Compose, new guest and account readings publish immediately. Use `AUTO_APPROVE_SUBMISSIONS=false` for the manual queue. Existing pending readings, revisions and organisation applications keep their review workflow. On an existing venue choose **Add a reading here** to keep its history together. A new pin creates a separate location. Anyone can flag the displayed observation using **Report this reading**.

See [publication and limits](docs/community-review.md#publication-and-limits) before serving users. Never connect a test run to the public database.

## Checks

```sh
pnpm generate
pnpm check:schemas
python3 -m unittest discover -s tests/contracts -v
python3 -m unittest discover -s tests/examples -v
pnpm typecheck
pnpm test
# Create once, before loading any real data into the template database:
docker compose exec -T db createdb -U postgres -T icaan icaan_test
python3 scripts/go-check.py --integration
pnpm exec playwright install chromium
# pnpm test:e2e also needs a separately authorised local dataset.
# Isolated test build only. Stop normal web processes first. Never deploy this build.
NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN=pk.isolated-browser-tests NEXT_PUBLIC_API_URL=http://127.0.0.1:3301 pnpm build
pnpm exec playwright test --config playwright.offline.config.ts
pnpm exec playwright test --config playwright.workspace.config.ts
# Follow docs/wp1-verification.md for the isolated build and empty database.
python3 scripts/participation.py
```

CI runs the disposable demo, offline map checks and isolated desktop/mobile account, Google-return, recovery, submission/revision, review and venue-detail journeys on every push and pull request. Its build uses a deliberately invalid public map token, local HTTPS identity/API fixtures and intercepted provider traffic; no hosted account, database or mapping credentials are required. Failed traces are retained for seven days. This fixture build is a test artifact and must never be deployed. Real-provider, physical-device and hosted-auth acceptance remain separate gates.

Integration helpers reject non-test database names. Tests must not be pointed at production. Browser venue/history tests currently use the local licensed preview import; they are not a clean-database smoke test.

The [device upload example](examples/README.md) demonstrates bounded retries using the exact original batch and a complete acknowledgement check. It defaults to a dry run; bundled synthetic documentation data is never seeded or displayed as a real reading.

For measured HTTP/WebSocket load, archive round-trip, storage comparison and real-provider browser/search tests, see [bench/README.md](bench/README.md). Reports separate measured local evidence from untested release targets. External tests are OFF by default; further provider calls need an explicit agreed budget.

## Deployment and migration

See the [release guide](docs/releases.md) for versioning, installing a tagged revision and checking downloads.

Public CI runs checks only. Use [Docker Compose](docker-compose.yml) locally. The [release example](deploy/README.md) is for operators configuring their own infrastructure. See [deployment and recovery](docs/deployment.md) before choosing a target.

The runtime database login must be neither owner nor superuser nor BYPASSRLS. Privileged migrations/archive jobs use separate credentials. Timescale's tested RLS incompatibility with compression/continuous aggregates is an unresolved production sizing constraint. The current code preserves tenant isolation and maintains summaries explicitly.

Before importing data, review the [migration checklist](docs/migration-runbook.md) and rehearse rollback with an authorised dataset.

The MIT licence covers the project code. Mapbox GL JS remains under its own proprietary terms. No licence is implied for third-party dependencies or provider data.
