CREATE FUNCTION app.lock_device(device uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$ DECLARE allowed boolean;BEGIN SELECT auto_publish INTO STRICT allowed FROM app.devices WHERE id=device AND org_id=app.org_id() AND NOT revoked FOR SHARE;RETURN allowed;END $$;
REVOKE ALL ON FUNCTION app.lock_device(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_device(uuid) TO icaan_api;
ALTER TABLE app.outbox ADD COLUMN resync boolean NOT NULL DEFAULT false;
CREATE FUNCTION app.venue_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$ DECLARE rev bigint;BEGIN UPDATE app.revision SET value=value+1 RETURNING value INTO rev;UPDATE app.latest SET revision=rev WHERE venue_id=NEW.id;INSERT INTO app.outbox(revision,venue_ids,resync) VALUES(rev,ARRAY[NEW.id],true);RETURN NEW;END $$;
CREATE TRIGGER venue_publication AFTER UPDATE OF status,name,address,location ON app.venues FOR EACH ROW EXECUTE FUNCTION app.venue_changed();
REVOKE ALL ON FUNCTION app.venue_changed() FROM PUBLIC;
CREATE FUNCTION app.public_tile(z int,x int,y int) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,ST_Transform(v.location,3857) geom FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env WHERE v.status='public' AND v.location && ST_Transform(box,4326)),
features AS(
 SELECT min(id::text) id,min(name) name,avg(co2) co2,count(*)::integer count,ST_Centroid(ST_Collect(geom)) geom FROM pts
 GROUP BY CASE WHEN z>=13 THEN id::text ELSE floor(ST_X(geom)/(40075016.68557849/power(2,z)/16))::text||':'||floor(ST_Y(geom)/(40075016.68557849/power(2,z)/16))::text END),
mvt AS(SELECT id,CASE WHEN count=1 THEN name ELSE '' END name,co2,count,ST_AsMVTGeom(geom,box,4096,64,true) geom FROM features,env)
SELECT coalesce(ST_AsMVT(mvt,'venues',4096,'geom'),'\x'::bytea) FROM mvt
$$;
REVOKE ALL ON FUNCTION app.public_tile(int,int,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_tile(int,int,int) TO icaan_api;
