# Changelog

## Unreleased

- Show original source, collection method and contributor in venue details. Accept [daily AirSpot submissions](docs/airspot-sync.md) through the organization API with source registration, replay protection and review.
- Keep a stable venue across metadata edits and review ambiguous nearby matches. Confirmed locations can invite a first contribution.
- Choose custom UTC history dates with weighted daily trends for long periods.
- Upload up to 364 days of device history by default. Read the new `skipped` count for samples spaced under one minute apart. Three minutes is recommended.
- Apply migrations 032–038 together with the updated clients and API. Review [archive controls and migration checks](docs/wp2-verification.md) before rollout.

## [0.2.0](https://github.com/AirSpotHealth/icaan/releases/tag/v0.2.0) — 2026-12-21

Run `python3 scripts/demo.py` from a Git clone to try the map, approve a new organisation and publish a simulated monitor reading on your own computer. The [walkthrough](https://github.com/AirSpotHealth/icaan/blob/v0.2.0/docs/airgradient.md) also covers a physical AirGradient monitor. Verification used a simulator. A physical monitor still needs a field test.

- Organisation owners can assign an issued key to a new or existing public venue, move sensors and choose manual or automatic publication. Late readings keep their original venue and policy.
- The Python bridge reads the local AirGradient API and saves unacknowledged events for retry. The existing batch format is unchanged.
- [Project skills and first contributions](https://github.com/AirSpotHealth/icaan/blob/v0.2.0/docs/independent-trial.md) include three tasks with expected results. Operators have a [reviewer setup guide](https://github.com/AirSpotHealth/icaan/blob/v0.2.0/docs/reviewer.md).
- Viewers looking at the same part of the public map with the same filters and revisions can share an in-progress update. Each new connection still gets its own snapshot.
- Profile editing now waits for your saved details to load. If the request fails, you can retry without risking an overwrite.
- CI includes the offline map and disposable demo. The dense tile test now runs the installed SQL, including missing CO₂, zero humidity and venue categories.

**Upgrade.** Back up and verify recovery first. Apply migration 031 before starting the updated API and web app. No new hosted services or environment variables are required. Existing assignments retain their device policy. Pause uploads during rollout. An older API cannot enforce per-interval publication policies. If rolling back after moves, keep ingestion paused until the matching API is restored or reconcile new data against a verified pre-upgrade backup. Do not drop assignment history.

This source release does not change the hosted site.

## [0.1.0](https://github.com/AirSpotHealth/icaan/releases/tag/v0.1.0) — 2026-12-19

First public release of iCAAN. Explore the [live map](https://icaan.io) or [run a map of your own](https://github.com/AirSpotHealth/icaan/blob/v0.1.0/README.md#local-setup).

### What you can do

- Find a venue and compare its latest reading with earlier measurements. The map receives updates for the visible area.
- Tap a place to share CO₂, temperature, humidity or PM₂.₅. People can contribute as guests, sign in, or report a reading for review. Notes and photos stay private.
- Apply for an organisation account. Once approved, the organisation can connect sensors and send batches. Retrying a batch preserves the original event IDs.
- Open a compatible AirSpot link, pick the measurement location and confirm the prefilled reading. The existing mobile app still opens AirSpot Map.

### For developers

Start with the [API and CSV examples](https://github.com/AirSpotHealth/icaan/tree/v0.1.0/examples), [JSON Schemas](https://github.com/AirSpotHealth/icaan/tree/v0.1.0/contracts/schemas) or [coding assistant workflows](https://github.com/AirSpotHealth/icaan/tree/v0.1.0/skills). The release includes the OpenAPI 3.1 document and its SHA-256 checksum.

### Installation and limits

A new installation starts empty. Run migrations 001–030 in order. Use your own Mapbox token for the basemap and configure your own search and sign-in providers. The [MIT licence](https://github.com/AirSpotHealth/icaan/blob/v0.1.0/LICENSE) covers project code. [Third-party terms](https://github.com/AirSpotHealth/icaan/blob/v0.1.0/THIRD_PARTY.md) apply separately.

The [test record](https://github.com/AirSpotHealth/icaan/blob/v0.1.0/docs/wp1-verification.md) distinguishes local tests from hosted checks. Physical phone performance, 90-day capacity at 1,000 devices and recovery on a separate host remain unverified.
