# Community review

## Publication and limits

The local launcher and Compose enable immediate publication for new readings. For a standalone release set `AUTO_APPROVE_SUBMISSIONS=true` explicitly and keep `AUTO_APPROVE_ORGS=false`. A failed publication rolls back the submission and quota change. A retry cannot republish a pending or declined reading. Corrections to declined readings require review.

The selected location, time and measurements can become public at once. Notes and images stay private. A photo uploads separately so an upload failure leaves the reading intact. For guest attachments use a new random UUID as `X-Photo-Key` on both requests within 15 minutes. The API decodes JPEG, PNG or WebP up to 512 KiB and 2048 pixels per side and stores a re-encoded JPEG. Choose **Retry photo** in the open dialog after a failure. An identical retry returns the same photo ID even if the initial response was lost. The API stores the JPEG in PostgreSQL in `app.submission_photos`. Only reviewers and the submitting account can retrieve it. A guest upload key grants no read access.

The map and venue page accept reports for the latest public revision. A changed observation returns 409. Duplicate reasons for the same revision collapse. Reviewers open **Reported readings** in `/review` to inspect the oldest 50, including the original values when superseded. Marking a report checked records the reviewer and time. It leaves the reading visible. Escalate corrections and privacy removals to the operator separately.

| Scope | Limit |
| --- | --- |
| Guest submissions | 20 per client address per UTC day, persisted in PostgreSQL |
| Account submissions | 100 per account in a rolling 24 hours, persisted in PostgreSQL |
| Per client address per minute | 600 ordinary reads, 3,000 tiles, 90 searches, 180 other writes, 30 photo uploads, 10 reports, 20 attempts each for email authentication, Google sign-in initiation, recovery requests and password updates |
| Device batches | 120 per authenticated device per minute and eight concurrent uploads per API process |

Short windows are process-local. Honour HTTP 429 and `Retry-After`, preserve submission IDs and use backoff. For multiple replicas, enforce shared limits at ingress. Set `TRUST_PROXY=true` on both web and API only when direct access is closed and the trusted proxy replaces untrusted forwarding headers with the client address. The Go service also requires a private or loopback peer. Without that setting, proxied clients can share the proxy’s bucket. Check two client addresses at rollout. Some server-side calls without forwarded addresses share a budget.

## Accounts and review

Choose a place or tap the map to open a single reading form. A guest can submit without an account. A signed-in contributor can see their history and correct a declined reading. Manual review keeps submissions private until approval. Reviewers cannot approve their own submissions.

An organisation must be approved before its members can issue device keys. The AirSpot link handler can prefill a community reading. The person chooses where it was measured and confirms the entry. See [link handling](../deploy/README.md#receiving-airspot-app-links).

## Optional authentication

Use a separate Supabase Auth project. Configure `AIRSPOT_AUTH_URL` and `AIRSPOT_AUTH_ANON_KEY` in the ignored local environment. Never use a service-role key. Restart the API and web server after changing configuration. See [email templates](../supabase/templates/README.md) and [password recovery](deployment.md#password-recovery).

In Supabase Auth, enable email confirmation, set Site URL to `http://localhost:3000/account`, and allow the local Google callback including its nonce query (`http://localhost:3000/api/account/google/callback**` for this local-only preview). Use exact deployed-origin restrictions when deploying. In Google Cloud, configure a web OAuth client with the Supabase callback `https://PROJECT_REF.supabase.co/auth/v1/callback`; store that client ID/secret in Supabase’s Google provider, not the application. Enable `GOOGLE_AUTH_ENABLED=true` locally for the controlled verification run once provider configuration is complete.
