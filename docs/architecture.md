# ICAAN architecture

The Sydney pilot runs a separate web application, Go service and PostgreSQL database. Supabase Auth supplies identity. See [current verification](wp1-verification.md) and the [deployment guide](deployment.md).

## Runtime boundaries

```mermaid
flowchart LR
  Sensor[Sensor or uploader] -->|Authenticated HTTPS batch| API[Go API]
  Browser[Browser / Mapbox GL JS] -->|Public tiles, details, history, viewport live| API
  Browser -->|Pages and account actions| Web[Next.js]
  Browser -->|Basemap assets| Mapbox[Mapbox]
  Web -->|Bearer-authenticated service calls| API
  Web -->|Email / Google identity flows| Auth[ICAAN Supabase Auth · Sydney]
  API -->|Validate bearer identity| Auth
  API -->|Place search| Mapbox
  API -->|Search fallback| Geoapify[Geoapify]
  API -->|Restricted service role| DB[(PostgreSQL / PostGIS / Timescale)]
  DB --> Latest[Latest published observations]
  DB --> Raw[Append-only measurements]
  DB --> Outbox[Transactional outbox]
  Archive[Privileged archive worker] -->|Read sealed chunks| DB
  Archive -->|Parquet + checksum read-back| S3[Private Amazon S3 archive in Sydney]
```

Next.js renders public location pages and account/review workspaces. Its server handlers manage identity cookies and forward authenticated operations to Go. React controls map interactions; camera movement and point rendering stay in Mapbox's GPU renderer. Opening forms, changing filters and receiving ordinary live changes must not recreate the map.

The Go service owns validation, authorisation and database access through `services/api/lib/services`. User identity comes from the configured Auth provider; organisation membership and independent reviewer permission are database decisions. The optional legacy-token bridge authenticates against one explicitly configured former provider and resolves a reviewed issuer/subject link to an ICAAN subject. It is disabled until configured and linked; it does not migrate passwords or change browser sign-in. See the [identity migration runbook](migration-runbook.md#2-identity-and-permissions).

Mapbox supplies the renderer/basemap. The Go API first checks internal venues. External search uses Mapbox Search when configured and can fall back to Geoapify. Neither stores ICAAN sensor history or controls publication. Internal location search continues independently of external search. Browser tests block these paid services by default.

## Data and publication

Venue/account/device metadata, the latest published observation and raw history are distinct. The latest projection is one eligible observation, including its optional metrics and time; missing metrics are not carried forward from an older event. Raw events retain the device-to-venue assignment effective at observation time. See [database notes](database.md).

An authenticated batch validates ownership, revocation, event identity, timestamps, units and size before writing. Accepted measurements, eligible latest changes and outbox revisions commit together. Retries with the same event and payload are idempotent; conflicting reuse is rejected. Older/backfilled data cannot overwrite newer map state. Bounded admission returns retryable overload responses rather than acknowledging dropped work.

Upload/community input field names and requiredness are generated from OpenAPI. The HTTP boundary rejects omitted required fields, explicit nulls, duplicate or unknown keys, invalid UTF-8 and multiple JSON values before storage. It does not turn missing CO₂/coordinates into zero. Explicit zero readings/coordinates/optional metrics, `backfill: false` and an empty `qualityFlags` array remain valid. Community clients must send empty strings for required-but-empty address/instrument/notes fields and omit absent optional metrics; server-owned review/publication fields are not accepted. Typed decoding and service checks still enforce scalar types, ranges, timestamps and permissions; this boundary is not a general JSON Schema interpreter.

The local launcher and Compose enable automatic publication for new guest and signed-in observations. The standalone API requires explicit `AUTO_APPROVE_SUBMISSIONS=true` for this mode. When disabled, an independent reviewer makes the decision unless a verified handoff has publication enabled. A retry retains the original decision. Revisions of declined observations still require review. See [publication and limits](community-review.md#publication-and-limits). AUTO_APPROVE_ORGS controls automatic organisation approval separately. Publication atomically updates the decision, history, eligible latest state and outbox. Selecting an existing published location preserves its identity. Unlinked observations use public venue candidates. A single confident candidate can be reused automatically. Ambiguous matches wait for review. No reward is awarded for pending data. A contributor can correct a declined observation by submitting a new ID with `revisesId`. The original decision and feedback stay intact. Migration 016 enforces same-subject attribution, a declined parent and one direct revision per parent with a composite foreign key, trigger and unique index. A declined revision can itself be revised. Service-level account locking serializes concurrent requests; unchanged retries retain their identity. Own-reading responses include `revisedById`; the private reviewer queue includes the earlier feedback. These fields never enter public map projections.

## Reads and live consistency

When a late device sample or an older approved submission enters public history, the outbox records the venue. The service intersects changed IDs with the current public viewport and sends the current point again. The message revision advances so an open chart refreshes. The point revision continues to identify the newest reading for reporting. Truncated snapshots, excessive changes and outbox query failures trigger a resynchronisation.

Public SQL functions allowlist fields and exclude private/pending venues. Tiles aggregate broad zooms and expose individual venues at closer zoom. Snapshots are bounded to 2,000 points. The UI location list displays 25 at a time and exports only its loaded bounded snapshot. Details load on demand; custom history queries use consecutive pages of at most 31 days and return CO₂ plus available temperature, humidity and PM₂.₅ aggregates with independent counts. Metric switching reuses that response and does not reload the basemap.

Viewport subscriptions use revisions and reconnect/resynchronisation. A watermark is not a complete point snapshot. Unaffected global revisions advance state without refreshing tiles; affected changes refresh a bounded GPU overlay and public tiles. Open details coalesce relevant changes to at most one automatic request per second, with one request in flight. Older detail responses cannot rewind a newer observation. Withdrawn locations remove the displayed values.

The outbox is durable; socket delivery is transient. A service restart must recover from committed database state, and the browser must resynchronise. Local drain/restart tests exist; hosted lifecycle behaviour and commit-to-foreground-paint acceptance remain unverified.

## Lifecycle and recovery

The online raw-data target is 365 days. Ordinary ingestion accepts at most 364 days of backfill, leaving a seal interval for archival. Historical summaries are maintained explicitly: the evaluated Timescale version's RLS limitations prevent assuming continuous aggregates or compression are available with this secure layout.

The archive worker writes compressed Parquet, reads the object back to verify checksum/count, refreshes summaries and records the manifest before deleting the corresponding online chunk. No unverified automatic deletion policy is installed. Monthly S3 round-trip, long-term archive growth, asynchronous tenant export and managed recovery remain release gates. Privileged imports must not mutate a chunk while it is being sealed/archived.

## Deployment and operational limits

The hosted pilot and local installations have separate databases and credentials. See [deployment](deployment.md) and the [migration runbook](migration-runbook.md) before moving data.

No Kubernetes, Kafka, Redis or separate search cluster is required by the current implementation. Shared-process limiters, single-region recovery, provider quotas and storage cost must be assessed at release. The US$150 target is not evidence of measured capacity. [Performance evidence](performance.md) distinguishes local checks, failed/unfinished runs and open acceptance targets.
