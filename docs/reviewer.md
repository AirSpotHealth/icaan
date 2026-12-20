# Appoint the first reviewer on your own installation

An operator needs one confirmed reviewer and a different applicant. The [local demo](airgradient.md#try-it-without-hardware) handles both automatically. Never use its identities on another system.

1. Set up your own hosted Supabase Auth project with email confirmation. Set `AIRSPOT_AUTH_URL` to that project's HTTPS URL and `AIRSPOT_AUTH_ANON_KEY` to its public anonymous key on both the web server and API. These names are historical. Leave legacy identity settings blank. Set the identity project’s Site URL and the application’s `WEB_ORIGIN` to your own web origin (locally `http://localhost:3000`). Configure the [callback URLs](deployment.md#accounts-and-community-observations) if enabling optional Google login or password recovery. Use `AUTO_APPROVE_ORGS=false`. Restart both servers.
2. Ask the nominated reviewer to create and confirm an account through your site. Verify the person through a separate trusted channel. In **Authentication → Users** of that exact provider, check the confirmed account and copy its **User UID**. Never use an email, organisation ID, device ID, unverified token or ID copied from an issue. Record who authorised access and when.
3. Open a privileged psql session to **your iCAAN application database**, separate from the identity provider. For an isolated local installation use `docker compose exec db psql -X -U postgres -d icaan`. Verify the target with `\conninfo`. The application login cannot grant this role.

```sql
\set ON_ERROR_STOP on
\prompt 'Confirmed reviewer UUID > ' subject
INSERT INTO app.reviewers(subject) VALUES (:'subject'::uuid)
  ON CONFLICT DO NOTHING;
SELECT EXISTS (SELECT 1 FROM app.reviewers WHERE subject = :'subject'::uuid);
```

4. Expect `t`. Sign in again as the reviewer and open `/review`. In a separate browser profile, confirm the applicant has no reviewer access, then apply at `/organizations`. The applicant should see a pending status and no device key controls. Approve the application as reviewer and refresh the applicant's page. The owner can now [connect a sensor](airgradient.md). The owner decides which device readings to publish. A platform reviewer alone cannot administer that device.
5. To remove access, verify the target and subject again, then run the following in psql. Expect one removed row for an existing grant. Refresh the review screen and confirm that the authenticated review API now denies access. Use another authorised reviewer for outstanding applications.

```sql
\set ON_ERROR_STOP on
\prompt 'Reviewer UUID to revoke > ' subject
DELETE FROM app.reviewers WHERE subject = :'subject'::uuid RETURNING subject;
```

A reviewer can inspect private submissions and photos. Keep the list short. Removing review permission does not revoke other membership roles or end a sign-in session. Reconcile these UUIDs before changing identity providers.
