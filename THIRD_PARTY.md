# Third-party software and data

The [MIT licence](LICENSE) applies to ICAAN project code. The source package excludes installed dependencies, database content, backups and credentials. Review each dependency’s licence and retain the required attribution when distributing a compiled application or container.

| Component | Where to check |
| --- | --- |
| Web, renderer and browser tooling | [Package manifest](apps/web/package.json) and [exact versions](pnpm-lock.yaml). [Mapbox GL JS 3.32.0](https://github.com/mapbox/mapbox-gl-js/blob/v3.32.0/LICENSE.txt) has separate proprietary terms. The lockfile references the SDK. The SDK, basemap tiles and search results are not bundled here. Keep map attribution and use operator-owned restricted keys. |
| Go service | [Modules](services/api/go.mod) and their upstream licence files. |
| Archive | [Python packages](services/archive/requirements.txt) and their distribution metadata. |
| Database | [Compose image](docker-compose.yml) and the upstream notices for PostgreSQL, PostGIS and TimescaleDB. |
| Hosted services | Check the applicable Mapbox, Geoapify and identity provider agreements for permitted use and attribution before enabling an integration. |

The sample observations in the examples are synthetic. The repository grants no rights to production readings, provider datasets, trademarks or access to hosted accounts. Replace the iCAAN wordmark and account email branding when operating your own service.

## Dependency inventory

The following versions were resolved on macOS arm64. The web inventory covers production packages on this platform. Other platforms can select different native packages. Rows show package metadata for review. Verify the actual licence files for the intended build. In particular, the Mapbox package includes separate terms in its LICENSE file.

| Web package | Version | Licence information |
| --- | --- | --- |
| @img/colour | 1.1.0 | MIT |
| @img/sharp-darwin-arm64 | 0.35.5 | Apache-2.0 |
| @img/sharp-libvips-darwin-arm64 | 1.3.4 | LGPL-3.0-or-later |
| @next/env | 16.4.5 | MIT |
| @next/swc-darwin-arm64 | 16.4.5 | MIT |
| @playwright/test | 1.64.1 | Apache-2.0 |
| @swc/helpers | 0.5.23 | Apache-2.0 |
| @types/node | 22.19.0 | MIT |
| baseline-browser-mapping | 2.11.35 | Apache-2.0 |
| caniuse-lite | 1.0.30001820 | CC-BY-4.0 |
| client-only | 0.0.1 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| mapbox-gl | 3.32.0 | [Mapbox Web SDK terms](https://github.com/mapbox/mapbox-gl-js/blob/v3.32.0/LICENSE.txt) |
| nanoid | 3.3.20 | MIT |
| next | 16.4.5 | MIT |
| openapi-fetch | 0.14.0 | MIT |
| openapi-typescript-helpers | 0.0.15 | MIT |
| picocolors | 1.1.1 | ISC |
| playwright | 1.64.1 | Apache-2.0 |
| playwright-core | 1.64.1 | Apache-2.0 |
| postcss | 8.5.23 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| scheduler | 0.28.0 | MIT |
| semver | 7.8.6 | ISC |
| sharp | 0.35.5 | Apache-2.0 |
| source-map-js | 1.2.2 | BSD-3-Clause |
| styled-jsx | 5.1.6 | MIT |
| tslib | 2.9.1 | 0BSD |
| undici-types | 6.21.0 | MIT |

| Go module linked by the server | Version | Licence file in module |
| --- | --- | --- |
| github.com/coder/websocket | v1.8.14 | LICENSE.txt |
| github.com/jackc/pgpassfile | v1.0.0 | LICENSE |
| github.com/jackc/pgservicefile | v0.0.0-20240606120523-5a60cdf6a761 | LICENSE |
| github.com/jackc/pgx/v5 | v5.7.6 | LICENSE |
| github.com/jackc/puddle/v2 | v2.2.2 | LICENSE |
| golang.org/x/crypto | v0.37.0 | LICENSE |
| golang.org/x/image | v0.35.0 | LICENSE |
| golang.org/x/sync | v0.19.0 | LICENSE |
| golang.org/x/text | v0.33.0 | LICENSE |

Pinned direct dependencies of the archive utility are listed in [requirements.txt](services/archive/requirements.txt). Review native packages and container layers on the deployment platform before distributing binaries.
