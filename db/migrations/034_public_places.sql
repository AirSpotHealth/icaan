CREATE OR REPLACE FUNCTION app.public_latest() RETURNS TABLE(id uuid,name text,address text,longitude double precision,latitude double precision,co2 double precision,observed_at timestamptz,revision bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 SELECT v.id,v.name,v.address,ST_X(v.location),ST_Y(v.location),l.co2,l.observed_at,coalesce(l.revision,0) FROM app.venues v LEFT JOIN app.latest l ON l.venue_id=v.id WHERE v.status='public' AND (l.venue_id IS NOT NULL OR v.listed_without_readings)
$$;
CREATE OR REPLACE FUNCTION app.public_latest_by_type(place_type_filter text)
RETURNS TABLE(
  id uuid, name text, address text,
  longitude double precision, latitude double precision,
  co2 double precision, observed_at timestamptz, revision bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
  SELECT v.id, v.name, v.address, ST_X(v.location), ST_Y(v.location),
         l.co2, l.observed_at, coalesce(l.revision,0)
  FROM app.venues v LEFT JOIN app.latest l ON l.venue_id = v.id
  WHERE v.status = 'public' AND (l.venue_id IS NOT NULL OR v.listed_without_readings)
    AND (place_type_filter IS NULL OR v.place_type = place_type_filter)
$$;
CREATE OR REPLACE FUNCTION app.public_venue(venue uuid)
RETURNS TABLE(
  id uuid, name text, address text,
  longitude double precision, latitude double precision,
  co2 double precision, observed_at timestamptz, revision bigint,
  temperature double precision, humidity double precision, pm25 double precision,
  place_type text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
  SELECT v.id, v.name, v.address, ST_X(v.location), ST_Y(v.location),
         l.co2, l.observed_at, coalesce(l.revision,0), l.temperature, l.humidity, l.pm25,
         v.place_type
  FROM app.venues v LEFT JOIN app.latest l ON l.venue_id = v.id
  WHERE v.id = venue AND v.status = 'public' AND (l.venue_id IS NOT NULL OR v.listed_without_readings)
$$;
CREATE OR REPLACE FUNCTION app.filtered_tile_by_type(
  z int, x int, y int,
  min_co2 double precision, max_co2 double precision,
  since_at timestamptz, until_at timestamptz,
  place_type_filter text
) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,ST_Transform(v.location,3857) geom
 FROM app.venues v LEFT JOIN app.latest l ON l.venue_id=v.id,env
 WHERE v.status='public' AND (l.venue_id IS NOT NULL OR v.listed_without_readings)
   AND (place_type_filter IS NULL OR v.place_type=place_type_filter)
   AND (l.co2 BETWEEN min_co2 AND max_co2 OR (l.venue_id IS NULL AND min_co2=0 AND max_co2=100000))
   AND (since_at IS NULL OR l.observed_at>=since_at)
   AND (until_at IS NULL OR l.observed_at<until_at)
   AND v.location && ST_Transform(box,4326)),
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

-- New confirmed markers and changes to an existing listing must invalidate map caches.
CREATE TRIGGER listed_place_insert AFTER INSERT ON app.venues
 FOR EACH ROW WHEN (NEW.listed_without_readings AND NEW.status='public')
 EXECUTE FUNCTION app.venue_changed();
CREATE TRIGGER listed_place_change AFTER UPDATE OF listed_without_readings,place_type ON app.venues
 FOR EACH ROW WHEN (OLD.listed_without_readings IS DISTINCT FROM NEW.listed_without_readings OR OLD.place_type IS DISTINCT FROM NEW.place_type)
 EXECUTE FUNCTION app.venue_changed();
