-- Organization self-service (orgs, device keys, open handoff keys)
-- and flexible multi-metric measurements (optional CO2 + extensible extra_metrics).

ALTER TABLE app.devices
  ADD COLUMN IF NOT EXISTS label text NOT NULL DEFAULT '' CHECK(length(label) <= 120),
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE app.handoff_keys (
  kid text PRIMARY KEY CHECK(length(kid) BETWEEN 3 AND 80 AND kid ~ '^[a-zA-Z0-9._-]+$'),
  org_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  label text NOT NULL DEFAULT '' CHECK(length(label) <= 120),
  secret_b64 text NOT NULL CHECK(length(secret_b64) BETWEEN 32 AND 128),
  algorithm text NOT NULL DEFAULT 'aes-256-gcm' CHECK(algorithm IN ('aes-256-gcm')),
  revoked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX handoff_keys_org_idx ON app.handoff_keys(org_id, created_at DESC);
ALTER TABLE app.handoff_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY handoff_key_scope ON app.handoff_keys TO icaan_api USING(org_id = app.org_id());
REVOKE ALL ON TABLE app.handoff_keys FROM PUBLIC, icaan_api;

-- Allow readings without CO2 as long as at least one indoor air quality metric is present,
-- and support extensible metrics (e.g. pm10, tvoc, nox, pressure) in extra_metrics.
ALTER TABLE app.submissions
  ALTER COLUMN co2 DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS extra_metrics jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK(jsonb_typeof(extra_metrics) = 'object'),
  ADD CONSTRAINT submissions_at_least_one_metric
    CHECK(co2 IS NOT NULL OR temperature IS NOT NULL OR humidity IS NOT NULL OR pm25 IS NOT NULL OR extra_metrics <> '{}'::jsonb);

ALTER TABLE app.measurements
  ALTER COLUMN co2 DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS extra_metrics jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK(jsonb_typeof(extra_metrics) = 'object'),
  ADD CONSTRAINT measurements_at_least_one_metric
    CHECK(co2 IS NOT NULL OR temperature IS NOT NULL OR humidity IS NOT NULL OR pm25 IS NOT NULL OR extra_metrics <> '{}'::jsonb);

ALTER TABLE app.latest
  ALTER COLUMN co2 DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS extra_metrics jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK(jsonb_typeof(extra_metrics) = 'object'),
  ADD CONSTRAINT latest_at_least_one_metric
    CHECK(co2 IS NOT NULL OR temperature IS NOT NULL OR humidity IS NOT NULL OR pm25 IS NOT NULL OR extra_metrics <> '{}'::jsonb);

-- Keep CO2 tiles strictly on rows with CO2, while non-CO2 metric tiles include rows without CO2
-- when the CO2 range is at its default full range (0..100000).
CREATE OR REPLACE FUNCTION app.filtered_tile(z int,x int,y int,min_co2 double precision,max_co2 double precision,since_at timestamptz,until_at timestamptz) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND l.co2 IS NOT NULL AND l.co2 BETWEEN min_co2 AND max_co2 AND (since_at IS NULL OR l.observed_at>=since_at) AND (until_at IS NULL OR l.observed_at<until_at) AND v.location && ST_Transform(box,4326)),
features AS(
 SELECT min(id::text) id,min(name) name,avg(co2) co2,CASE WHEN count(*)=1 THEN floor(extract(epoch FROM min(observed_at)))::bigint END observed_epoch,count(*)::integer count,ST_Centroid(ST_Collect(geom)) geom FROM pts
 GROUP BY CASE WHEN z>=13 THEN id::text ELSE floor(ST_X(geom)/(40075016.68557849/power(2,z)/16))::text||':'||floor(ST_Y(geom)/(40075016.68557849/power(2,z)/16))::text END),
labelled AS(
 SELECT *,false label_candidate FROM features WHERE z<14
 UNION ALL
 SELECT *,count=1 AND row_number() OVER (
  PARTITION BY floor(ST_X(geom)/(40075016.68557849/power(2,z)/8)+0.000001),floor(ST_Y(geom)/(40075016.68557849/power(2,z)/8)+0.000001)
  ORDER BY id)=1 label_candidate FROM features WHERE z>=14
),
mvt AS(SELECT id,observed_epoch,CASE WHEN count=1 THEN name ELSE '' END name,co2,count,label_candidate,ST_AsMVTGeom(geom,box,4096,64,true) geom FROM labelled,env)
SELECT coalesce(ST_AsMVT(mvt,'venues',4096,'geom'),'\x'::bytea) FROM mvt
$$;
REVOKE ALL ON FUNCTION app.filtered_tile(int,int,int,double precision,double precision,timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.filtered_tile(int,int,int,double precision,double precision,timestamptz,timestamptz) TO icaan_api;

CREATE OR REPLACE FUNCTION app.metric_tile(z int,x int,y int,min_co2 double precision,max_co2 double precision,since_at timestamptz,until_at timestamptz,metric text) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END value,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END IS NOT NULL AND ((l.co2 IS NULL AND min_co2 <= 0 AND max_co2 >= 100000) OR (l.co2 IS NOT NULL AND l.co2 BETWEEN min_co2 AND max_co2)) AND (since_at IS NULL OR l.observed_at>=since_at) AND (until_at IS NULL OR l.observed_at<until_at) AND v.location && ST_Transform(box,4326)),
features AS(
 SELECT min(id::text) id,min(name) name,avg(co2) co2,CASE WHEN count(*)=1 THEN floor(extract(epoch FROM min(observed_at)))::bigint END observed_epoch,avg(value) value,count(*)::integer count,ST_Centroid(ST_Collect(geom)) geom FROM pts
 GROUP BY CASE WHEN z>=13 THEN id::text ELSE floor(ST_X(geom)/(40075016.68557849/power(2,z)/16))::text||':'||floor(ST_Y(geom)/(40075016.68557849/power(2,z)/16))::text END),
labelled AS(
 SELECT *,false label_candidate FROM features WHERE z<14
 UNION ALL
 SELECT *,count=1 AND row_number() OVER (
  PARTITION BY floor(ST_X(geom)/(40075016.68557849/power(2,z)/8)+0.000001),floor(ST_Y(geom)/(40075016.68557849/power(2,z)/8)+0.000001)
  ORDER BY id)=1 label_candidate FROM features WHERE z>=14
),
mvt AS(SELECT id,observed_epoch,CASE WHEN count=1 THEN name ELSE '' END name,co2,value,metric,count,label_candidate,ST_AsMVTGeom(geom,box,4096,64,true) geom FROM labelled,env)
SELECT coalesce(ST_AsMVT(mvt,'venues',4096,'geom'),'\x'::bytea) FROM mvt
$$;
REVOKE ALL ON FUNCTION app.metric_tile(int,int,int,double precision,double precision,timestamptz,timestamptz,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.metric_tile(int,int,int,double precision,double precision,timestamptz,timestamptz,text) TO icaan_api;

-- Organization self-service functions (scoped strictly to current app.subject).
CREATE FUNCTION app.create_organization(org_name text)
RETURNS TABLE(id uuid, name text, role text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(org_name, ''));
  new_id uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF length(trimmed) < 2 OR length(trimmed) > 120 THEN
    RAISE EXCEPTION 'Organization name must be 2-120 characters' USING ERRCODE='22023';
  END IF;
  INSERT INTO app.organizations(name) VALUES(trimmed) RETURNING app.organizations.id INTO new_id;
  INSERT INTO app.identities(subject, org_id, role) VALUES(sub, new_id, 'owner');
  RETURN QUERY SELECT new_id, trimmed, 'owner'::text;
END $$;

CREATE FUNCTION app.list_my_organizations()
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
    'id', o.id,
    'name', o.name,
    'role', i.role,
    'devices', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', d.id,
        'label', d.label,
        'revoked', d.revoked,
        'autoPublish', d.auto_publish,
        'createdAt', d.created_at
      ) ORDER BY d.created_at DESC, d.id)
      FROM app.devices d WHERE d.org_id = o.id
    ), '[]'::jsonb),
    'handoffKeys', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kid', k.kid,
        'label', k.label,
        'algorithm', k.algorithm,
        'revoked', k.revoked,
        'createdAt', k.created_at
      ) ORDER BY k.created_at DESC, k.kid)
      FROM app.handoff_keys k WHERE k.org_id = o.id
    ), '[]'::jsonb)
  )
  FROM app.identities i
  JOIN app.organizations o ON o.id = i.org_id
  WHERE i.subject = sub
  ORDER BY o.name, o.id;
END $$;

CREATE FUNCTION app.create_org_device(target_org uuid, device_label text, new_key_hash text)
RETURNS TABLE(id uuid, org_id uuid, label text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(device_label, ''));
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'Organization owner or editor required' USING ERRCODE='42501';
  END IF;
  IF length(trimmed) > 120 THEN
    RAISE EXCEPTION 'Device label too long' USING ERRCODE='22023';
  END IF;
  RETURN QUERY
  INSERT INTO app.devices(org_id, label, key_hash, revoked, auto_publish)
  VALUES(target_org, trimmed, new_key_hash, false, false)
  RETURNING app.devices.id, app.devices.org_id, app.devices.label, app.devices.created_at;
END $$;

CREATE FUNCTION app.revoke_org_device(target_org uuid, target_device uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  changed integer;
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'Organization owner or editor required' USING ERRCODE='42501';
  END IF;
  UPDATE app.devices SET revoked = true WHERE id = target_device AND org_id = target_org AND NOT revoked;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed > 0;
END $$;

CREATE FUNCTION app.create_org_handoff_key(target_org uuid, key_kid text, key_label text, new_secret_b64 text)
RETURNS TABLE(kid text, org_id uuid, label text, algorithm text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(key_label, ''));
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'Organization owner or editor required' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  INSERT INTO app.handoff_keys(kid, org_id, label, secret_b64, algorithm, revoked)
  VALUES(key_kid, target_org, trimmed, new_secret_b64, 'aes-256-gcm', false)
  RETURNING app.handoff_keys.kid, app.handoff_keys.org_id, app.handoff_keys.label, app.handoff_keys.algorithm, app.handoff_keys.created_at;
END $$;

CREATE FUNCTION app.revoke_org_handoff_key(target_org uuid, key_kid text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  changed integer;
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor')
  ) THEN
    RAISE EXCEPTION 'Organization owner or editor required' USING ERRCODE='42501';
  END IF;
  UPDATE app.handoff_keys SET revoked = true WHERE kid = key_kid AND org_id = target_org AND NOT revoked;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed > 0;
END $$;

CREATE FUNCTION app.lookup_handoff_key(key_kid text)
RETURNS TABLE(org_id uuid, org_name text, label text, secret_b64 text, algorithm text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
  SELECT k.org_id, o.name, k.label, k.secret_b64, k.algorithm
  FROM app.handoff_keys k
  JOIN app.organizations o ON o.id = k.org_id
  WHERE k.kid = key_kid AND NOT k.revoked
$$;

REVOKE ALL ON FUNCTION
  app.create_organization(text),
  app.list_my_organizations(),
  app.create_org_device(uuid, text, text),
  app.revoke_org_device(uuid, uuid),
  app.create_org_handoff_key(uuid, text, text, text),
  app.revoke_org_handoff_key(uuid, text),
  app.lookup_handoff_key(text)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.create_organization(text),
  app.list_my_organizations(),
  app.create_org_device(uuid, text, text),
  app.revoke_org_device(uuid, uuid),
  app.create_org_handoff_key(uuid, text, text, text),
  app.revoke_org_handoff_key(uuid, text),
  app.lookup_handoff_key(text)
TO icaan_api;
