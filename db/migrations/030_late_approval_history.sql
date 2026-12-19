-- Organisation owners can approve a specific pending event. Visibility of the
-- venue remains a separate control; approval never makes a private venue public.
CREATE OR REPLACE FUNCTION app.approve_measurement(device uuid,event uuid,observed timestamptz)
RETURNS TABLE(revision bigint,changed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE m app.measurements%ROWTYPE; rev bigint;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM app.identities WHERE subject=nullif(current_setting('app.actor_id',true),'')::uuid AND org_id=app.org_id() AND role='owner') THEN
 RAISE EXCEPTION 'Owner permission required' USING ERRCODE='42501'; END IF;
 UPDATE app.revision SET value=value+1 RETURNING value INTO rev;
 SELECT * INTO m FROM app.measurements WHERE device_id=device AND event_id=event AND observed_at=observed AND org_id=app.org_id() FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Measurement not available' USING ERRCODE='42501'; END IF;
 IF NOT m.published THEN
  UPDATE app.measurements SET published=true WHERE device_id=device AND event_id=event AND observed_at=observed;
  INSERT INTO app.summary_dirty VALUES(public.time_bucket(INTERVAL '1 day',observed)) ON CONFLICT DO NOTHING;
 END IF;
 INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,temperature,humidity,pm25,revision)
 VALUES(m.venue_id,m.org_id,m.device_id,m.event_id,m.observed_at,m.co2,m.temperature,m.humidity,m.pm25,rev)
 ON CONFLICT(venue_id) DO UPDATE SET device_id=excluded.device_id,event_id=excluded.event_id,observed_at=excluded.observed_at,co2=excluded.co2,temperature=excluded.temperature,humidity=excluded.humidity,pm25=excluded.pm25,revision=excluded.revision
 WHERE (excluded.observed_at,excluded.event_id)>(app.latest.observed_at,app.latest.event_id);
 -- A newly approved older reading changes history without replacing the latest point.
 INSERT INTO app.outbox(revision,venue_ids) VALUES(rev,CASE WHEN NOT m.published THEN ARRAY[m.venue_id] ELSE '{}'::uuid[] END);
 RETURN QUERY SELECT rev,NOT m.published;
END $$;
REVOKE ALL ON FUNCTION app.approve_measurement(uuid,uuid,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.approve_measurement(uuid,uuid,timestamptz) TO icaan_api;
