-- Preserve explicit measured-place selection; never infer a venue by its name.
ALTER TABLE app.submissions ADD COLUMN existing_venue uuid REFERENCES app.venues;
CREATE OR REPLACE FUNCTION app.review_queue() RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('venueId',s.existing_venue,'id',s.id,'subject',s.subject,'name',s.name,'address',s.address,'latitude',s.latitude,'longitude',s.longitude,'co2',s.co2,'temperature',s.temperature,'humidity',s.humidity,'pm25',s.pm25,'observedAt',s.observed_at,'instrument',s.instrument,'notes',s.notes,'status',s.status,'createdAt',s.created_at)
 FROM app.submissions s WHERE status='pending' ORDER BY created_at,id LIMIT 100;
END $$;
CREATE OR REPLACE FUNCTION app.review_submission(owner_id uuid,submission_id uuid,decision text,note text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE s app.submissions%ROWTYPE; actor uuid; venue uuid; org uuid; device uuid; rev bigint;
BEGIN
 actor := nullif(current_setting('app.subject',true),'')::uuid;
 IF NOT app.is_reviewer() OR actor=owner_id THEN RAISE EXCEPTION 'Independent reviewer required' USING ERRCODE='42501'; END IF;
 IF decision IS NULL OR note IS NULL OR decision NOT IN ('published','rejected') OR length(note)>1000 OR (decision='rejected' AND length(trim(note))=0) THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM app.submissions WHERE subject=owner_id AND id=submission_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='42501'; END IF;
 IF s.status<>'pending' THEN
  IF s.status<>decision OR s.review_note<>note THEN RAISE EXCEPTION 'Already reviewed' USING ERRCODE='23505'; END IF;
  RETURN jsonb_build_object('status',s.status,'venueId',s.published_venue);
 END IF;
 IF decision='published' THEN
  IF s.existing_venue IS NOT NULL THEN
   SELECT v.id,v.org_id INTO venue,org FROM app.venues v
    WHERE v.id=s.existing_venue AND v.status='public'
    AND ST_DWithin(v.location::geography,ST_SetSRID(ST_MakePoint(s.longitude,s.latitude),4326)::geography,25)
    FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Selected location is no longer available' USING ERRCODE='23505'; END IF;
  ELSE
   SELECT org_id INTO org FROM app.community_config;
   INSERT INTO app.venues(org_id,name,address,location,status) VALUES(org,s.name,s.address,ST_SetSRID(ST_MakePoint(s.longitude,s.latitude),4326),'public') RETURNING id INTO venue;
  END IF;
  -- A revoked attribution identity, never an upload credential.
  INSERT INTO app.devices(org_id,key_hash,revoked) VALUES(org,gen_random_uuid()::text,true) RETURNING id INTO device;
  INSERT INTO app.measurements(org_id,device_id,event_id,venue_id,observed_at,co2,temperature,humidity,pm25,source,published)
   VALUES(org,device,s.id,venue,s.observed_at,s.co2,s.temperature,s.humidity,s.pm25,'community',true);
  UPDATE app.revision SET value=value+1 RETURNING value INTO rev;
  INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,temperature,humidity,pm25,revision)
   VALUES(venue,org,device,s.id,s.observed_at,s.co2,s.temperature,s.humidity,s.pm25,rev)
   ON CONFLICT(venue_id) DO UPDATE SET device_id=excluded.device_id,event_id=excluded.event_id,
    observed_at=excluded.observed_at,co2=excluded.co2,temperature=excluded.temperature,
    humidity=excluded.humidity,pm25=excluded.pm25,revision=excluded.revision
   WHERE (excluded.observed_at,excluded.event_id)>(app.latest.observed_at,app.latest.event_id);
  INSERT INTO app.summary_dirty VALUES(time_bucket(INTERVAL '1 day',s.observed_at)) ON CONFLICT DO NOTHING;
  INSERT INTO app.outbox(revision,venue_ids,resync) VALUES(rev,ARRAY[venue],true);
 END IF;
 UPDATE app.submissions SET status=decision,reviewer=actor,reviewed_at=now(),review_note=note,published_venue=venue WHERE subject=owner_id AND id=submission_id;
 RETURN jsonb_build_object('status',decision,'venueId',venue);
END $$;
