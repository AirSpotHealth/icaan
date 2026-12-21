-- Validate existing chunks too. A dangling record must abort the migration.
ALTER TABLE app.measurements ADD CONSTRAINT measurements_venue_fk
 FOREIGN KEY (venue_id) REFERENCES app.venues(id) ON DELETE RESTRICT;

CREATE TABLE app.venue_aliases (
 previous_id uuid PRIMARY KEY REFERENCES app.venues,
 canonical_id uuid NOT NULL REFERENCES app.venues,
 reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(previous_id <> canonical_id)
);
CREATE INDEX aliases_by_destination ON app.venue_aliases(canonical_id);
ALTER TABLE app.venue_aliases ENABLE ROW LEVEL SECURITY;

-- Resolve only reviewed public redirects. The caller still uses the existing
-- public detail/history functions, including their publication checks.
CREATE FUNCTION app.public_venue_id(requested uuid) RETURNS uuid
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
 SELECT coalesce((SELECT a.canonical_id FROM app.venue_aliases a
   JOIN app.venues old ON old.id=a.previous_id
   JOIN app.venues dest ON dest.id=a.canonical_id
   WHERE a.previous_id=requested AND old.org_id=dest.org_id
     AND old.status='private' AND dest.status='public'),requested)
$$;
REVOKE ALL ON FUNCTION app.public_venue_id(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_venue_id(uuid) TO icaan_api;
