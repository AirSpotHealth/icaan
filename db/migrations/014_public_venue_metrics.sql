-- Optional measurements belong to this same latest eligible observation.
-- Keep the frequently requested map projection compact and unchanged.
CREATE FUNCTION app.public_venue(venue uuid)
RETURNS TABLE(id uuid,name text,address text,longitude double precision,latitude double precision,co2 double precision,observed_at timestamptz,revision bigint,temperature double precision,humidity double precision,pm25 double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 SELECT v.id,v.name,v.address,ST_X(v.location),ST_Y(v.location),l.co2,l.observed_at,l.revision,l.temperature,l.humidity,l.pm25
 FROM app.venues v JOIN app.latest l ON l.venue_id=v.id
 WHERE v.id=venue AND v.status='public'
$$;
REVOKE ALL ON FUNCTION app.public_venue(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_venue(uuid) TO icaan_api;
