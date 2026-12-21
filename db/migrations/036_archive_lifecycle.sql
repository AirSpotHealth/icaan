-- Preserve first verified entry even if another copy is verified later.
ALTER TABLE app.archive_manifests ADD COLUMN archived_at timestamptz,
 ADD COLUMN expired_at timestamptz;
UPDATE app.archive_manifests SET archived_at=verified_at;
ALTER TABLE app.archive_manifests ALTER COLUMN archived_at SET DEFAULT clock_timestamp(),
 ALTER COLUMN archived_at SET NOT NULL;
CREATE INDEX archive_expiration ON app.archive_manifests(archived_at) WHERE expired_at IS NULL;

CREATE TABLE app.duplicate_decisions(
 preview_event uuid PRIMARY KEY, canonical_event uuid, decided_at timestamptz NOT NULL DEFAULT now(),
 outcome text NOT NULL CHECK(outcome IN ('duplicate','independent')),
 reason text NOT NULL CHECK(reason IN ('verified_source','reviewed')),
 CHECK(preview_event IS DISTINCT FROM canonical_event)
);
ALTER TABLE app.duplicate_decisions ENABLE ROW LEVEL SECURITY;
