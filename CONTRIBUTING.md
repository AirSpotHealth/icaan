# Contributing to ICAAN

Looking for a first task? Try the [CSV exercise or an AirGradient hardware check](docs/independent-trial.md#first-contributions). Include reproduction steps and describe where you needed help.

This repository is under active implementation. See [verification guide](docs/wp1-verification.md), [onboarding](docs/onboarding.md) and [architecture](docs/architecture.md). The project uses the [MIT licence](LICENSE). The contribution instructions do not grant a licence to third-party code, datasets or branding.

## Propose and implement a change

Explain the user problem and the expected result. Check the existing [map and submission behaviour](docs/community-review.md) before adding another interaction or service. Keep the public map and reading dialog simple; put advanced actions in context.

Work on a focused branch and preserve other in-progress changes. Keep patches reviewable and separate unrelated formatting/refactoring. Use real approved records for public previews and isolated labelled fixtures for tests. Do not commit secrets, private observations, copied credentials or generated artifact directories.

Database operations belong in service modules. Tenant scope must be enforced in the database as well as application checks. Public responses must exclude private/pending records and contributor/device identities. Keep runtime roles separate from migration/archive ownership. Review new `SECURITY DEFINER` functions as security-sensitive code.

API changes update `contracts/openapi.json` and regenerate with `pnpm generate`. This exports standalone Draft 2020-12 JSON Schemas, the TypeScript client and Go input-field tables without rewriting OpenAPI. Commit the source and generated files together; `pnpm check:schemas` detects missing, stale and unexpected exports without changing files. The event schema retains its `contracts/measurement.schema.json` path; other components are under `contracts/schemas/`. Go field tables enforce allowed names and requiredness for uploads and community submissions; strict typed decoding and service checks still enforce types, ranges and context. Extending those requests with nullable/union fields requires updating the decoder before generation will accept the change. Add numbered migrations rather than editing applied migrations. Record compatibility, units, pagination and error behaviour. Schema validation does not replace contextual service checks such as ownership, timestamp windows and historical device assignment.

## Evidence in a change

Describe the final behaviour, how it was checked and material limitations. Use meaningful unit/integration/browser tests appropriate to the change; do not add tests that merely duplicate implementation text. Verify accessibility, narrow layouts, errors and empty states for UI changes.

Run checks against stable built output. Default tests block external providers. Real Mapbox/Geoapify checks require an explicit bounded quota budget; never turn off the guard for an entire suite. Do not compete with an ongoing performance run using builds or other benchmarks. Record dataset/build/network/hardware/cache conditions for performance claims.

Review privacy, correctness, compatibility and operational recovery before merging. A green build does not prove full-scale performance, production recovery or acceptance of the design. Update the relevant docs and checklist only to the level supported by evidence.

## Security issues and conduct

Report security concerns [privately](SECURITY.md). Follow the [code of conduct](CODE_OF_CONDUCT.md).
