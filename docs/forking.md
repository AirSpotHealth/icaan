# Independent deployment and forking guide

To run locally without providers, start with the [disposable demo](airgradient.md). For your own instance [appoint a reviewer](reviewer.md) before opening organisation applications.

Start with the [MIT licence](../LICENSE) and [third-party notices](../THIRD_PARTY.md). Retain the copyright and licence notice when redistributing project code. The [WP1 rehearsal](wp1-verification.md) describes setup from a source archive and a small extension. Independent production hosting requires your own configuration.

## Operator-owned configuration

An independent operator needs its own application database, identity project, map token, search key, archive bucket, hosting accounts, domain, email delivery and monitoring. No AirSpot-managed secret or hosted backend is bundled as a dependency. Keep production and preview credentials/datasets separate.

Use the same supported application boundaries: Next.js web, Go API, PostgreSQL/PostGIS with the evaluated time-series layout, Mapbox and the search adapter. A provider/renderer change needs its own compatibility/performance/licence assessment. Software release terms do not grant use of AirSpot branding, private data, provider datasets or other operators' accounts.

## Procedure

1. Confirm release licence, dependency/provider terms, intended data permissions and branding before publishing a derivative.
2. Follow [onboarding](onboarding.md) using an empty local database and restricted roles. Use clearly labelled isolated fixtures for tests. Do not clone ignored `.env`, reviewer credentials, generated production data or `artifacts/` into a distributable bundle.
3. Choose an appropriate region and measured capacity for your deployment. Review the example configuration for regional assumptions.
4. Configure the operator's identity redirects, Google client, email confirmation/delivery, password recovery and HTTPS origins. OAuth secrets stay at the identity provider. Verify real flows before enabling them for users.
5. Apply migrations with separate administrative credentials. Give the API only its restricted runtime role. Follow the [deployment guide](deployment.md) for service health, shutdown, TLS and archive credentials.
6. Build with the operator's restricted Mapbox public token/API URL and configure server-only API/auth/search settings. Verify attribution and quota controls. Inspect actual deployed region/resource counts and costs.
7. Run isolated correctness/security tests, then the agreed real-data/provider/load profile with an explicit test budget. Rehearse database and archive recovery on an independent target.
8. Follow the [migration runbook](migration-runbook.md) if importing existing accounts or data. A clean install does not prove a migration.
9. Record service ownership, support contacts, updates/backups, RPO/RTO, known limits and rollback before release. Keep public read and private write/session caches separate.

## Extending safely

Add or change public contracts in OpenAPI and regenerate the client; do not hand-edit generated TypeScript. Keep new migrations additive and review RLS/definer-function grants. Put new input validation and database access in service modules. Require approval before making imported/private data public. External place references must not replace canonical venue IDs.

Avoid sending point-by-point React/HTML markers or full-dataset updates to every viewer. Preserve viewport/zoom filtering, bounded requests, source revisions and reconnect resynchronisation. Measure an extension under representative load; framework choice alone is not performance evidence.
