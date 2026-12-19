# ICAAN Map conventions

- Read README.md, docs/onboarding.md and the relevant tests before implementation.
- Database access belongs in lib/services; enforce user and organisation context with RLS.
- Never expose service-role credentials to browsers. Never copy production secrets into this repository.
- Use real approved datasets. No mock production fallbacks. Label test fixtures and never publish them as real venues.
- Keep public map responses separate from private, pending and organisation-scoped data. Shared caches must never contain those records.
- Record before/after measurements for performance claims, with hardware, network, dataset, cache state and build version.
- Keep map rendering separate from React interface state. Evaluate native GPU layers before using per-point HTML markers.
- Run browser checks against a stable server. Do not run `next build` concurrently with checks using `next dev`: generated-file changes can reload the page and erase interaction state. Prefer the completed production build for final verification.
- Preserve the existing AirSpot application and data until migration is verified and deployment is authorised.

## Project workflows

Read the workflow relevant to the task; commands run from this repository root:

- [Local setup](skills/icaan-local-setup/SKILL.md): onboarding, environment boundaries and local verification.
- [API and integrations](skills/icaan-api-integration/SKILL.md): contracts, device upload examples, validation and identity/migration boundaries.
- [Map performance](skills/icaan-map-performance/SKILL.md): map UI/renderer invariants, provider-free checks and evidence requirements.

These files guide work within the user's requested scope. They do not grant permission to publish code/data, provision paid services, link accounts or run unbudgeted provider tests.
