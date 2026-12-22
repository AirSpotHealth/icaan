# Account controls

Apply migration 043 before deploying the API or web app. Test with a disposable account in a separate Cognito user pool before rollout. Verify the access token includes a stable origin_jti across refresh, auth_time, a verified email and permission to call GetUser and DeleteUser. Check native reset delivery and confirmation, Google sign-in, sign-out after refresh, and a complete disposable-user deletion. Never record codes, passwords, bearer tokens, or authentication request bodies.

## Behaviour

* Sessions appear after their first verified API request. iCAAN stores a hash of the token family and shows approximate last activity, updated at most once every five minutes. A revoked family cannot re-enter iCAAN. Login age is limited to 30 days. The list does not reflect provider sign-ins that never reached iCAAN.
* Email users request and confirm a code in Security. Google users manage passwords with Google. After confirmation the API invalidates known sessions and rejects authentication times up to and including the reset second. If the provider succeeds but the local update fails, check the session cutoff before assuming other devices were signed out.
* Credit defaults to private. Consent is recorded at submission and linked to the exact published device and event. Only the current username can appear on a venue’s latest reading. Withdrawal removes existing personal links. Re-enabling applies to future submissions. Existing organization source credits are independent.
* Deletion requires typing DELETE and a login no more than ten minutes old. A sole organization owner or last reviewer must arrange a replacement. Published measurements, organization records, review audit references, revoked identity links and a minimal account tombstone remain. Personal submissions, photos, profile, memberships and sessions are removed. Backup retention still applies.

## Interrupted deletion

Check for rows in app.account_controls with deleting_at set and deleted_at null. Access stays locked after an ambiguous provider response. Verify the original issuer and provider subject independently against the correct user pool. Never match by email. An authorized operator can use a transaction with transaction-local app.subject set to the verified canonical UUID and call app.account_action(NULL, 'finish', NULL) only after confirming provider deletion. Use 'cancel' only after conclusively verifying the original user is still active and no deletion is pending. Check the return value and affected rows before commit. If uncertain, keep the lock and escalate.

## Local verification

Run scripts/participation.py against the empty migrated local template to test the browser and Go handlers. For interactive review use a disposable clone named icaan_controls_test on loopback. Set INTEGRATION_DATABASE_URL and ADMIN_TEST_URL for the runtime and admin roles on that clone. Run the following from services/api.

    ICAAN_CONTROL_PREVIEW=1 go test -count=1 -timeout=0 -run '^TestLocalAccountPreview$' ./internal/httpapi

From the repository root, after building the standalone web app, run the following commands separately.

    ICAAN_BROWSER_API=http://127.0.0.1:3315 pnpm exec playwright test --config playwright.workspace.config.ts controls.spec.ts
    ICAAN_BROWSER_API=http://127.0.0.1:3315 node tests/workspace/server.mjs

Open http://127.0.0.1:3315/local-preview for a fresh test login. Only the test binary simulates the provider. No email is sent. Use a disposable password. Never expose either server outside loopback.
