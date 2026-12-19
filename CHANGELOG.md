# Changelog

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
