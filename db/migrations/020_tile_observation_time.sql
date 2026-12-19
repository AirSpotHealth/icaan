-- Store the observation instant so cached tiles can display their current age.
CREATE OR REPLACE FUNCTION app.filtered_tile(z int,x int,y int,min_co2 double precision,max_co2 double precision,since_at timestamptz,until_at timestamptz) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND l.co2 BETWEEN min_co2 AND max_co2 AND (since_at IS NULL OR l.observed_at>=since_at) AND (until_at IS NULL OR l.observed_at<until_at) AND v.location && ST_Transform(box,4326)),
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
 SELECT v.id,v.name,l.co2,l.observed_at,CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END value,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END IS NOT NULL AND l.co2 BETWEEN min_co2 AND max_co2 AND (since_at IS NULL OR l.observed_at>=since_at) AND (until_at IS NULL OR l.observed_at<until_at) AND v.location && ST_Transform(box,4326)),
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
