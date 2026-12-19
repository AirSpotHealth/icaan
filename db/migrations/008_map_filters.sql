CREATE FUNCTION app.filtered_tile(z int,x int,y int,min_co2 double precision,max_co2 double precision,since_at timestamptz,until_at timestamptz) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND l.co2 BETWEEN min_co2 AND max_co2 AND (since_at IS NULL OR l.observed_at>=since_at) AND (until_at IS NULL OR l.observed_at<until_at) AND v.location && ST_Transform(box,4326)),
features AS(
 SELECT min(id::text) id,min(name) name,avg(co2) co2,count(*)::integer count,ST_Centroid(ST_Collect(geom)) geom FROM pts
 GROUP BY CASE WHEN z>=13 THEN id::text ELSE floor(ST_X(geom)/(40075016.68557849/power(2,z)/16))::text||':'||floor(ST_Y(geom)/(40075016.68557849/power(2,z)/16))::text END),
mvt AS(SELECT id,CASE WHEN count=1 THEN name ELSE '' END name,co2,count,ST_AsMVTGeom(geom,box,4096,64,true) geom FROM features,env)
SELECT coalesce(ST_AsMVT(mvt,'venues',4096,'geom'),'\x'::bytea) FROM mvt
$$;
REVOKE ALL ON FUNCTION app.filtered_tile(int,int,int,double precision,double precision,timestamptz,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.filtered_tile(int,int,int,double precision,double precision,timestamptz,timestamptz) TO icaan_api;
