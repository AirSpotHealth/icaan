-- Only confirmed, deliberately listed locations may appear before a reading.
ALTER TABLE app.venues ADD COLUMN listed_without_readings boolean NOT NULL DEFAULT false;
CREATE TABLE app.venue_versions(
  version_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  venue_id uuid NOT NULL REFERENCES app.venues ON DELETE CASCADE,
  org_id uuid NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  name text NOT NULL, address text NOT NULL, place_type text, location geometry(Point,4326) NOT NULL,
  provider text, provider_id text
);
CREATE INDEX venue_version_history ON app.venue_versions(venue_id,recorded_at DESC,version_id DESC);
ALTER TABLE app.venue_versions ENABLE ROW LEVEL SECURITY;
CREATE POLICY version_org ON app.venue_versions FOR SELECT USING(org_id=app.org_id());
GRANT SELECT ON app.venue_versions TO icaan_api;
INSERT INTO app.venue_versions(venue_id,org_id,name,address,place_type,location,provider,provider_id)
 SELECT id,org_id,name,address,place_type,location,provider,provider_id FROM app.venues;

CREATE OR REPLACE FUNCTION app.record_venue_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF TG_OP='INSERT' OR ROW(OLD.org_id,OLD.name,OLD.address,OLD.place_type,public.ST_AsEWKB(OLD.location),OLD.provider,OLD.provider_id)
 IS DISTINCT FROM ROW(NEW.org_id,NEW.name,NEW.address,NEW.place_type,public.ST_AsEWKB(NEW.location),NEW.provider,NEW.provider_id) THEN
   INSERT INTO app.venue_versions(venue_id,org_id,name,address,place_type,location,provider,provider_id)
   VALUES(NEW.id,NEW.org_id,NEW.name,NEW.address,NEW.place_type,NEW.location,NEW.provider,NEW.provider_id);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.record_venue_version() FROM PUBLIC;
CREATE TRIGGER version_venue AFTER INSERT OR UPDATE ON app.venues FOR EACH ROW EXECUTE FUNCTION app.record_venue_version();

-- An external place identifier is distinct from an imported reading identifier.
CREATE TABLE app.place_links(
 source text NOT NULL, source_id text NOT NULL, venue_id uuid NOT NULL REFERENCES app.venues,
 PRIMARY KEY(source,source_id)
);
ALTER TABLE app.place_links ENABLE ROW LEVEL SECURITY;
CREATE INDEX public_match_geo ON app.venues USING gist((location::geography)) WHERE status='public';
CREATE FUNCTION app.place_text(t text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
 SET search_path=pg_catalog AS $$ SELECT trim(regexp_replace(lower(coalesce(t,'')),'[^[:alnum:]]+',' ','g')) $$;

-- Public candidates only. Never infer identity from a building address alone.
CREATE FUNCTION app.place_candidates(label text, addr text, lat float8, lng float8, category text)
RETURNS TABLE(id uuid,name text,address text,metres float8,confident boolean)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,app AS $$
 WITH input AS (SELECT ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography pt,
   app.place_text(label) n,app.place_text(addr) a),
 nearby AS (SELECT v.*,i.*,app.place_text(v.name) vn,app.place_text(v.address) va,
   ST_Distance(v.location::geography,pt) d FROM app.venues v CROSS JOIN input i
   WHERE v.status='public' AND ST_DWithin(v.location::geography,pt,25)
     AND (v.listed_without_readings OR EXISTS(SELECT FROM app.latest l WHERE l.venue_id=v.id)))
 SELECT id,name,address,d,
    n=vn AND length(n)>=3 AND n NOT IN ('pinned location','unknown','location')
    AND (a='' OR va='' OR a=va) AND (category IS NULL OR place_type IS NULL OR place_type=category)
    AND (d<=10 OR (a<>'' AND a=va))
 FROM nearby WHERE (a<>'' AND a=va) OR (n<>'' AND vn<>'' AND
   (n=vn OR position(n in vn)>0 OR position(vn in n)>0))
 ORDER BY d,id LIMIT 12
$$;
REVOKE ALL ON FUNCTION app.place_candidates(text,text,float8,float8,text) FROM PUBLIC;
