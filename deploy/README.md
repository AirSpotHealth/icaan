# Production release

This repository runs checks only. [An optional production job](production-job.yml.example) shows how an independent operator can connect a protected release workflow to its own infrastructure. It is inactive. Set up branch restrictions, trusted reviewers and an isolated production environment before enabling deployment.

## Production inputs

Use an x86-64 Sydney Linux host with Docker Compose v2, SSM Agent, AWS CLI, flock, curl and PostgreSQL clients matching the production server major version. Configure its instance role for Systems Manager and read access to the two private ECR repositories, `icaan/api` and `icaan/web`. Enable encrypted persistent storage for release files, database storage and backups. Configure log rotation and storage monitoring.

In the selected Sydney Region, use the CloudFormation template `deploy/production-release.yml` with the exact GitHub owner/repository and production instance ID. It expects the project’s GitHub Actions OIDC provider with audience `sts.amazonaws.com` to exist. Review the change set with IAM capability and use the `ProductionDeployRoleArn` output for GitHub. The template creates both private repositories and retains them when the stack is removed. Existing repositories with those names require import or reconciliation before creation.

Install `deploy/activate.sh` at `/opt/icaan/deploy/activate.sh` as root. Register `deploy/ssm-document.yml` as the SSM Command document `ICAAN-DeployProduction`. Configure the GitHub production environment with `PRODUCTION_DEPLOY_ROLE_ARN`, `PRODUCTION_INSTANCE`, `NEXT_PUBLIC_API_URL` and the URL-restricted public `NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN`. Restrict the OIDC trust subject to the chosen repository's production environment and restrict that environment to the protected default branch. The deploy role needs push/describe access for those two repositories, ECR login, and permission to invoke this specific SSM document on this specific instance and observe the command result.

Create root-readable files under `/etc/icaan`:

- `release.env` supplies the Sydney ECR `REGISTRY` and the admin libpq `PGSERVICE`. The matching service and password files must be available to root. Pre-create the unprivileged login `icaan_runtime` with the password used by the API. The migration runner grants its application role after schema installation.
- `api.env` supplies the restricted `DATABASE_URL`, HTTPS `WEB_ORIGIN`, production identity configuration, server-side Geoapify key and explicit search quota.
- `web.env` supplies the same HTTPS origin and production identity/session settings. Keep server credentials outside the images and GitHub build arguments.

The database must support the versions of PostGIS and TimescaleDB used by the migrations. Application containers must be able to reach the runtime database endpoint. Install Caddy with the supplied Caddyfile and set `ICAAN_HOSTNAME`. Point the public DNS record at the production host and allow inbound HTTPS and certificate issuance. Use the resulting origin as the build-time public API URL. Caddy routes public map/API requests and WebSockets to Go and account/API routes to Next.js.

### Publication and client addresses

The production Compose file enables automatic publication of new community readings and keeps organisation applications under review. Its explicit values override the host environment files. Reverting to manual publication requires changing `AUTO_APPROVE_SUBMISSIONS` in this Compose file and releasing both services. Pending applications and declined corrections retain their review requirements.

Both services bind to loopback host ports behind Caddy. The production stack enables `TRUST_PROXY`. Caddy must replace incoming X-Forwarded-For with its socket peer. When that address matches `CLOUDFLARE_PROXY_CIDRS`, the web and API services use a valid CF-Connecting-IP visitor address. The web service passes only the resolved client address to the API. For other peers the edge header is ignored. Keep the origin ports closed to outside traffic and disable proxy trust for any deployment without a sanitising proxy.

Check the [IPv4](https://www.cloudflare.com/ips-v4) and [IPv6](https://www.cloudflare.com/ips-v6) lists against the production Compose configuration when updating the edge. Leave the list empty for deployments without Cloudflare. Confirm separate clients at the same edge get independent quotas before rollout.

## Receiving AirSpot app links

Configure `ICAAN_AIRSPOT_HANDOFF_JSON` only in the Go API runtime environment. Its JSON object maps the authorised app key ID to its base64url-encoded 32-byte key. In Compose env files enclose the JSON in single quotes. Keep production values out of the web runtime, build arguments, tests and source control. Remove a retired key and restart the API to stop accepting it. Organisation keys remain separate.

The app opens the map with a URL fragment. Avoid logging or sharing these links. The fragment can include up to 500 compressed samples. The browser removes it and posts the fields and browser time zone over HTTPS to the verification endpoint. AirSpot imports prefill a community contribution. They confer no reviewer, organisation or device privileges. Only the confirmed observation is submitted. No raw device ID or history is copied into the reading.

A chart selection uses the app’s local clock and the browser’s time zone at the measurement date. The app and browser should be on the same phone in the same zone. Repeated local times require a unique matching epoch in the history. A notification uses the last matching sample from an ordered history. Empty history without a selected sample fails closed. Choose the measurement location and confirm the observation time before publishing. Run `python3 scripts/participation.py` on the disposable stack for browser coverage.

## Activation and recovery

Activation pulls both digests, takes a protected consistent pre-migration dump, applies pending migrations transactionally, starts the services and checks local health. If the first release starts only partially, activation brings the candidate stack down. On later failures it restarts the previous release, waits for Compose health and probes the API again. A failed rollback health check is reported in the SSM command output. A local fault-injection rehearsal exercised successful promotion, partial first start, recovery after a failed candidate health check and failure of the rollback health check. It used temporary directories and command doubles for external services. Schema changes must support the previous binaries during this rollback window. Reverting an incompatible data migration requires a deliberate restore from the pre-migration dump. Keep a separate off-host production backup according to the recovery policy and use the encrypted local copy workflow in the deployment guide to test a restore.

Verify the public HTTPS origin, a public venue, a WebSocket subscription and production identity once the CI/CD release has finished. The initial production deployment requires an actual repository, DNS, database, host, credentials and OIDC trust.

### Cognito sign-in

Set `ICAAN_COGNITO_CLIENT` on both services, `ICAAN_COGNITO_POOL` on the API and
`ICAAN_COGNITO_DOMAIN` (HTTPS origin without trailing slash) on the web service.
Use a public authorization-code client with PKCE, the exact callback
`WEB_ORIGIN/api/account/cognito/callback` and scopes `openid email aws.cognito.signin.user.admin`.
Enable email verification before changes, email codes, self-registration and
the Google provider. The Google callback is `ICAAN_COGNITO_DOMAIN/oauth2/idpresponse`.
Keep provider secrets in Cognito. Verify SES delivery and password recovery.

Migration 042 preserves reviewed subjects. The API checks the issuer, client,
token type, expiry, active Cognito session, verified email and immutable subject.
A new verified subject receives a stable local ID without privileges. Revoked or
ambiguous mappings fail closed. Keep the identity link table in every backup.
Never link by matching email addresses. Retired provider sessions require sign-in
again. The browser test provider is restricted to the isolated loopback fixture.

After release, verify both login methods, an unprivileged signup, reviewer access,
organization isolation, session renewal and logout. Remove old identity variables
from the host after validating the release. Keep the prior configuration in
protected rollback storage until the rollback window closes.
