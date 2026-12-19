CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
CREATE ROLE icaan_api NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE SCHEMA app;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO icaan_api;
CREATE FUNCTION app.org_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.org_id',true),'')::uuid $$;
CREATE TABLE app.organizations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text NOT NULL);
CREATE TABLE app.identities(subject uuid NOT NULL, org_id uuid NOT NULL REFERENCES app.organizations, role text NOT NULL CHECK(role IN ('owner','editor','viewer')),PRIMARY KEY(subject,org_id));
CREATE TABLE app.venues(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),org_id uuid NOT NULL REFERENCES app.organizations,name text NOT NULL,address text NOT NULL DEFAULT '',location geometry(Point,4326) NOT NULL,status text NOT NULL DEFAULT 'pending' CHECK(status IN ('public','pending','private')),provider text,provider_id text);
CREATE INDEX venues_location ON app.venues USING gist(location);
CREATE INDEX venues_name ON app.venues(lower(name) text_pattern_ops);
CREATE TABLE app.devices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),org_id uuid NOT NULL REFERENCES app.organizations,key_hash text UNIQUE NOT NULL,revoked boolean NOT NULL DEFAULT false,auto_publish boolean NOT NULL DEFAULT false);
CREATE TABLE app.assignments(device_id uuid NOT NULL REFERENCES app.devices,venue_id uuid NOT NULL REFERENCES app.venues,valid_during tstzrange NOT NULL,EXCLUDE USING gist(device_id WITH =,valid_during WITH &&));
CREATE TABLE app.revision(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),value bigint NOT NULL DEFAULT 0);
INSERT INTO app.revision VALUES(true,0);
CREATE TABLE app.event_keys(device_id uuid NOT NULL,event_id uuid NOT NULL,org_id uuid NOT NULL,payload_hash text NOT NULL,observed_at timestamptz NOT NULL,PRIMARY KEY(device_id,event_id));
CREATE TABLE app.measurements(org_id uuid NOT NULL,device_id uuid NOT NULL,event_id uuid NOT NULL,venue_id uuid NOT NULL,observed_at timestamptz NOT NULL,received_at timestamptz NOT NULL DEFAULT now(),co2 double precision NOT NULL,temperature double precision,humidity double precision,pm25 double precision,source text NOT NULL,schema_version integer NOT NULL DEFAULT 1,quality_flags text[] NOT NULL DEFAULT '{}',published boolean NOT NULL,PRIMARY KEY(device_id,observed_at,event_id));
SELECT create_hypertable('app.measurements',by_range('observed_at',INTERVAL '1 day'));
CREATE INDEX measurements_venue_time ON app.measurements(venue_id,observed_at DESC);
CREATE TABLE app.latest(venue_id uuid PRIMARY KEY REFERENCES app.venues,org_id uuid NOT NULL,device_id uuid NOT NULL,event_id uuid NOT NULL,observed_at timestamptz NOT NULL,co2 double precision NOT NULL,temperature double precision,humidity double precision,pm25 double precision,revision bigint NOT NULL);
CREATE TABLE app.outbox(revision bigint PRIMARY KEY,created_at timestamptz NOT NULL DEFAULT now(),venue_ids uuid[] NOT NULL);
CREATE TABLE app.search_usage(day date PRIMARY KEY,used integer NOT NULL CHECK(used>=0));
CREATE TABLE app.archive_manifests(chunk_name text PRIMARY KEY,object_key text NOT NULL,sha256 text NOT NULL,row_count bigint NOT NULL,verified_at timestamptz NOT NULL,range_start timestamptz NOT NULL,range_end timestamptz NOT NULL);

-- Runtime role never owns tables and never bypasses tenant policies.
ALTER TABLE app.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.venues ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.event_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.latest ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_scope ON app.organizations TO icaan_api USING(id=app.org_id());
CREATE POLICY identity_scope ON app.identities TO icaan_api USING(org_id=app.org_id());
CREATE POLICY venue_scope ON app.venues TO icaan_api USING(org_id=app.org_id());
CREATE POLICY device_scope ON app.devices TO icaan_api USING(org_id=app.org_id());
CREATE POLICY assignment_scope ON app.assignments TO icaan_api USING(EXISTS(SELECT 1 FROM app.devices d WHERE d.id=device_id AND d.org_id=app.org_id()));
CREATE POLICY measurement_scope ON app.measurements TO icaan_api USING(org_id=app.org_id()) WITH CHECK(org_id=app.org_id());
CREATE POLICY key_scope ON app.event_keys TO icaan_api USING(org_id=app.org_id()) WITH CHECK(org_id=app.org_id());
CREATE POLICY latest_scope ON app.latest TO icaan_api USING(org_id=app.org_id()) WITH CHECK(org_id=app.org_id());
GRANT SELECT ON app.devices,app.assignments,app.venues,app.identities TO icaan_api;
GRANT SELECT,INSERT ON app.measurements,app.event_keys TO icaan_api;
GRANT SELECT,INSERT,UPDATE ON app.latest TO icaan_api;
GRANT SELECT,UPDATE ON app.revision TO icaan_api;
GRANT SELECT,INSERT ON app.outbox TO icaan_api;

CREATE FUNCTION app.authenticate_device(hash text) RETURNS TABLE(id uuid,org_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,app AS $$ SELECT id,org_id FROM app.devices WHERE key_hash=hash AND NOT revoked $$;
CREATE FUNCTION app.authenticate_user(sub uuid,device uuid) RETURNS TABLE(id uuid,org_id uuid) LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,app AS $$ SELECT d.id,d.org_id FROM app.devices d JOIN app.identities i ON i.org_id=d.org_id WHERE d.id=device AND i.subject=sub AND i.role IN ('owner','editor') AND NOT d.revoked $$;
CREATE FUNCTION app.take_search_credit(maximum integer) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE n integer;
BEGIN
 INSERT INTO app.search_usage VALUES((now() AT TIME ZONE 'UTC')::date,1) ON CONFLICT(day) DO UPDATE SET used=app.search_usage.used+1 WHERE app.search_usage.used<maximum RETURNING used INTO n;
 RETURN n IS NOT NULL AND maximum>0;
END $$;

-- Deliberately allowlisted public projection. Never return org/device identity.
CREATE FUNCTION app.public_latest() RETURNS TABLE(id uuid,name text,address text,longitude double precision,latitude double precision,co2 double precision,observed_at timestamptz,revision bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 SELECT v.id,v.name,v.address,ST_X(v.location),ST_Y(v.location),l.co2,l.observed_at,l.revision FROM app.venues v JOIN app.latest l ON l.venue_id=v.id WHERE v.status='public'
$$;
CREATE FUNCTION app.public_history(venue uuid,start_at timestamptz,end_at timestamptz) RETURNS TABLE("time" timestamptz,co2 double precision,count bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 SELECT time_bucket(INTERVAL '1 hour',m.observed_at),avg(m.co2),count(*) FROM app.measurements m JOIN app.venues v ON v.id=m.venue_id WHERE v.id=venue AND v.status='public' AND m.published AND m.observed_at>=start_at AND m.observed_at<end_at GROUP BY 1 ORDER BY 1
$$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.org_id(),app.authenticate_device(text),app.authenticate_user(uuid,uuid),app.public_latest(),app.public_history(uuid,timestamptz,timestamptz),app.take_search_credit(integer) TO icaan_api;
