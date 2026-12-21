-- Keep the submitted venue unchanged for exact retries. Resolve only at publication.
CREATE OR REPLACE FUNCTION app.auto_publish_submission(owner_id uuid, submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE candidates uuid[]; strong boolean;
  s app.submissions%ROWTYPE;
  venue uuid;
  org uuid;
  device uuid;
  rev bigint;
BEGIN
  SELECT * INTO s FROM app.submissions WHERE subject = owner_id AND id = submission_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='42501';
  END IF;
  IF s.status = 'published' THEN
    RETURN jsonb_build_object('status', s.status, 'venueId', s.published_venue);
  END IF;
  IF s.status <> 'pending' THEN
    RAISE EXCEPTION 'Submission is not pending' USING ERRCODE='23505';
  END IF;

  IF s.existing_venue IS NULL THEN
    PERFORM pg_advisory_xact_lock(47130032);
    SELECT array_agg(c.id),bool_and(c.confident) INTO candidates, strong
      FROM app.place_candidates(s.name,s.address,s.latitude,s.longitude,s.place_type) c;
    IF cardinality(candidates)=1 AND strong THEN
      s.existing_venue:=candidates[1];
    ELSIF candidates IS NOT NULL THEN
      RETURN jsonb_build_object('status','pending');
    END IF;
  END IF;
  IF s.existing_venue IS NOT NULL THEN
    SELECT v.id, v.org_id INTO venue, org FROM app.venues v
     WHERE v.id = s.existing_venue AND v.status = 'public'
       AND ST_DWithin(v.location::geography, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography, 25)
     FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected location is no longer available' USING ERRCODE='23505';
    END IF;
    IF s.place_type IS NOT NULL THEN
      UPDATE app.venues SET place_type = s.place_type WHERE id = venue AND place_type IS NULL;
    END IF;
  ELSE
    SELECT org_id INTO org FROM app.community_config;
    INSERT INTO app.venues(org_id, name, address, location, status, place_type)
      VALUES(org, s.name, s.address, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 'public', s.place_type)
      RETURNING id INTO venue;
  END IF;

  INSERT INTO app.devices(org_id, key_hash, revoked)
    VALUES(org, gen_random_uuid()::text, true)
    RETURNING id INTO device;

  INSERT INTO app.measurements(org_id, device_id, event_id, venue_id, observed_at, co2, temperature, humidity, pm25, source, published, device_verified)
    VALUES(org, device, s.id, venue, s.observed_at, s.co2, s.temperature, s.humidity, s.pm25, 'community', true, coalesce(s.device_verified, false));

  UPDATE app.revision SET value = value + 1 RETURNING value INTO rev;

  INSERT INTO app.latest(venue_id, org_id, device_id, event_id, observed_at, co2, temperature, humidity, pm25, revision)
    VALUES(venue, org, device, s.id, s.observed_at, s.co2, s.temperature, s.humidity, s.pm25, rev)
    ON CONFLICT(venue_id) DO UPDATE SET
      device_id = excluded.device_id,
      event_id = excluded.event_id,
      observed_at = excluded.observed_at,
      co2 = excluded.co2,
      temperature = excluded.temperature,
      humidity = excluded.humidity,
      pm25 = excluded.pm25,
      revision = excluded.revision
    WHERE (excluded.observed_at, excluded.event_id) > (app.latest.observed_at, app.latest.event_id);

  INSERT INTO app.summary_dirty VALUES(time_bucket(INTERVAL '1 day', s.observed_at)) ON CONFLICT DO NOTHING;
  INSERT INTO app.outbox(revision, venue_ids, resync) VALUES(rev, ARRAY[venue], true);

  UPDATE app.submissions
    SET status = 'published',
        reviewed_at = now(),
        review_note = 'Auto-approved',
        published_venue = venue
    WHERE subject = owner_id AND id = submission_id;

  RETURN jsonb_build_object('status', 'published', 'venueId', venue);
END $$;
CREATE OR REPLACE FUNCTION app.review_submission(owner_id uuid,submission_id uuid,decision text,note text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE candidates uuid[]; strong boolean; choice text:=nullif(current_setting('app.match_choice',true),''); s app.submissions%ROWTYPE; actor uuid; venue uuid; org uuid; device uuid; rev bigint;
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
  IF s.existing_venue IS NULL THEN
    PERFORM pg_advisory_xact_lock(47130032);
    SELECT array_agg(c.id),bool_and(c.confident) INTO candidates, strong
      FROM app.place_candidates(s.name,s.address,s.latitude,s.longitude,s.place_type) c;
    IF choice='new' THEN
      NULL;
    ELSIF choice IS NOT NULL THEN
      IF candidates IS NULL OR NOT(choice::uuid=ANY(candidates)) THEN
        RAISE EXCEPTION 'Candidate changed' USING ERRCODE='23505';
      END IF;
      s.existing_venue:=choice::uuid;
    ELSIF cardinality(candidates)=1 AND strong THEN
      s.existing_venue:=candidates[1];
    ELSIF candidates IS NOT NULL THEN
      RAISE EXCEPTION 'Choose a venue' USING ERRCODE='23505';
    END IF;
  END IF;

  IF s.existing_venue IS NOT NULL THEN
   SELECT v.id,v.org_id INTO venue,org FROM app.venues v
    WHERE v.id=s.existing_venue AND v.status='public'
    AND ST_DWithin(v.location::geography,ST_SetSRID(ST_MakePoint(s.longitude,s.latitude),4326)::geography,25)
    FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Selected location is no longer available' USING ERRCODE='23505'; END IF;
   IF s.place_type IS NOT NULL THEN
    UPDATE app.venues SET place_type=s.place_type WHERE id=venue AND place_type IS NULL;
   END IF;
  ELSE
   SELECT org_id INTO org FROM app.community_config;
   INSERT INTO app.venues(org_id,name,address,location,status,place_type)
    VALUES(org,s.name,s.address,ST_SetSRID(ST_MakePoint(s.longitude,s.latitude),4326),'public',s.place_type)
    RETURNING id INTO venue;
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
CREATE OR REPLACE FUNCTION app.review_queue_page(after_at timestamptz,after_subject uuid,after_id uuid,page_size integer)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 IF page_size IS NULL OR page_size<1 OR page_size>101 OR
    (num_nonnulls(after_at,after_subject,after_id) NOT IN (0,3)) THEN
  RAISE EXCEPTION 'Invalid review page' USING ERRCODE='22023';
 END IF;
 RETURN QUERY SELECT jsonb_build_object(
   'revisesId',s.revises_id,
   'priorReviewNote',prior.review_note,
   'venueId',s.existing_venue,
   'candidates',CASE WHEN s.existing_venue IS NULL THEN
     (SELECT coalesce(jsonb_agg(to_jsonb(c)),'[]'::jsonb)
      FROM app.place_candidates(s.name,s.address,s.latitude,s.longitude,s.place_type) c)
     ELSE '[]'::jsonb END,
   'id',s.id,
   'subject',s.subject,
   'name',s.name,
   'address',s.address,
   'placeType',s.place_type,
   'latitude',s.latitude,
   'longitude',s.longitude,
   'co2',s.co2,
   'temperature',s.temperature,
   'humidity',s.humidity,
   'pm25',s.pm25,
   'observedAt',s.observed_at,
   'instrument',s.instrument,
   'notes',s.notes,
   'status',s.status,
   'createdAt',s.created_at,
   'isAnonymous',s.is_anonymous,
   'deviceVerified',s.device_verified,
   'handoffOrgName',ho.name,
   'handoffDeviceId',nullif(s.handoff_device_id,''),
   'submitterUsername',pr.username,
   'photoId',(SELECT sp.id FROM app.submission_photos sp WHERE sp.subject=s.subject AND sp.submission_id=s.id ORDER BY sp.created_at DESC LIMIT 1)
 )
 FROM app.submissions s
 LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id
 LEFT JOIN app.organizations ho ON ho.id=s.handoff_org_id
 LEFT JOIN app.profiles pr ON pr.subject=s.subject
 WHERE s.status='pending'
 AND (after_at IS NULL OR (s.created_at,s.subject,s.id)>(after_at,after_subject,after_id))
 ORDER BY s.created_at,s.subject,s.id LIMIT page_size;
END $$;
CREATE OR REPLACE FUNCTION app.submit_guest_observation(
  p_id uuid,
  p_ip_hash text,
  p_name text,
  p_address text,
  p_latitude double precision,
  p_longitude double precision,
  p_co2 double precision,
  p_temperature double precision,
  p_humidity double precision,
  p_pm25 double precision,
  p_observed_at timestamptz,
  p_instrument text,
  p_notes text,
  p_existing_venue uuid,
  p_handoff_kid text,
  p_handoff_org_id uuid,
  p_handoff_device_id text,
  p_device_verified boolean,
  p_place_type text DEFAULT NULL
) RETURNS TABLE(id uuid, status text, device_verified boolean, published_venue_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE
  anon_subject CONSTANT uuid := '00000000-0000-0000-0000-000000000000'::uuid;
  previous app.submissions%ROWTYPE;
  used_today integer;
  v_auto_publish boolean := false;
  v_venue uuid := p_existing_venue;
  v_device uuid;
  v_rev bigint;
  v_status text := 'pending';
  v_place_type text := nullif(btrim(coalesce(p_place_type, '')), '');
BEGIN
  IF p_ip_hash IS NULL OR length(p_ip_hash) < 16 THEN
    RAISE EXCEPTION 'Invalid rate limit key' USING ERRCODE='22023';
  END IF;

  -- Serialise deliveries of the same event before quota or publication side effects.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO previous FROM app.submissions s WHERE s.subject = anon_subject AND s.id = p_id;
  IF FOUND THEN
    IF ROW(previous.name,previous.address,previous.latitude,previous.longitude,
           previous.co2,previous.temperature,previous.humidity,previous.pm25,previous.observed_at,
           previous.instrument,previous.notes,previous.existing_venue,previous.place_type)
       IS DISTINCT FROM
       ROW(btrim(p_name),p_address,p_latitude,p_longitude,p_co2,p_temperature,p_humidity,
           p_pm25,p_observed_at,p_instrument,p_notes,p_existing_venue,v_place_type) THEN
      RAISE EXCEPTION 'Submission ID reused' USING ERRCODE='23505';
    END IF;
    RETURN QUERY SELECT previous.id,previous.status,previous.device_verified,previous.published_venue;
    RETURN;
  END IF;

  INSERT INTO app.guest_submission_rate(ip_hash, day, used)
  VALUES(p_ip_hash, (now() AT TIME ZONE 'UTC')::date, 1)
  ON CONFLICT(ip_hash, day) DO UPDATE
    SET used = app.guest_submission_rate.used + 1
    WHERE app.guest_submission_rate.used < 20
  RETURNING used INTO used_today;

  IF used_today IS NULL THEN
    RAISE EXCEPTION 'Daily guest submission limit reached' USING ERRCODE='42501';
  END IF;

  IF p_existing_venue IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.public_latest() AS location
    WHERE location.id = p_existing_venue
      AND abs(location.latitude - p_latitude) < 0.0001
      AND abs(location.longitude - p_longitude) < 0.0001
  ) THEN
    RAISE EXCEPTION 'Selected location unavailable' USING ERRCODE='22023';
  END IF;

  IF coalesce(p_device_verified, false) AND p_handoff_kid IS NOT NULL AND p_handoff_org_id IS NOT NULL THEN
    SELECT k.auto_publish INTO v_auto_publish
    FROM app.handoff_keys k
    WHERE k.kid = p_handoff_kid AND k.org_id = p_handoff_org_id AND NOT k.revoked;
    v_auto_publish := coalesce(v_auto_publish, false);
  END IF;

  IF v_auto_publish AND v_venue IS NULL THEN
    PERFORM pg_advisory_xact_lock(47130032);
    SELECT CASE WHEN count(*)=1 AND bool_and(c.confident) THEN (array_agg(c.id))[1] END,
           count(*)=0 OR (count(*)=1 AND bool_and(c.confident))
      INTO v_venue,v_auto_publish
      FROM app.place_candidates(p_name,p_address,p_latitude,p_longitude,v_place_type) c;
  END IF;
  IF v_auto_publish THEN
    v_status := 'published';
    IF v_venue IS NULL THEN
      INSERT INTO app.venues(org_id, name, address, location, status, place_type)
      VALUES(p_handoff_org_id, coalesce(nullif(btrim(p_name), ''), 'Pinned location'), coalesce(p_address, ''), ST_SetSRID(ST_MakePoint(p_longitude, p_latitude), 4326), 'public', v_place_type)
      RETURNING app.venues.id INTO v_venue;
    ELSIF v_place_type IS NOT NULL THEN
      UPDATE app.venues SET place_type = v_place_type WHERE app.venues.id = v_venue AND app.venues.place_type IS NULL;
    END IF;
    SELECT d.id INTO v_device FROM app.devices d WHERE d.org_id = p_handoff_org_id AND NOT d.revoked ORDER BY d.created_at LIMIT 1;
    IF v_device IS NULL THEN
      INSERT INTO app.devices(org_id, label, key_hash, revoked, auto_publish)
      VALUES(p_handoff_org_id, 'Verified Handoff', encode(digest(p_handoff_org_id::text || ':handoff', 'sha256'), 'hex'), false, true)
      ON CONFLICT(key_hash) DO UPDATE SET org_id = EXCLUDED.org_id
      RETURNING app.devices.id INTO v_device;
    END IF;
    UPDATE app.revision SET value = value + 1 RETURNING value INTO v_rev;
    INSERT INTO app.measurements(org_id, device_id, event_id, venue_id, observed_at, co2, temperature, humidity, pm25, source, published, device_verified)
    VALUES(p_handoff_org_id, v_device, p_id, v_venue, p_observed_at, p_co2, p_temperature, p_humidity, p_pm25, 'verified_handoff', true, true)
    ON CONFLICT DO NOTHING;
    INSERT INTO app.latest(venue_id, org_id, device_id, event_id, observed_at, co2, temperature, humidity, pm25, revision)
    VALUES(v_venue, p_handoff_org_id, v_device, p_id, p_observed_at, p_co2, p_temperature, p_humidity, p_pm25, v_rev)
    ON CONFLICT(venue_id) DO UPDATE
      SET org_id = EXCLUDED.org_id,
          device_id = EXCLUDED.device_id,
          event_id = EXCLUDED.event_id,
          observed_at = EXCLUDED.observed_at,
          co2 = EXCLUDED.co2,
          temperature = EXCLUDED.temperature,
          humidity = EXCLUDED.humidity,
          pm25 = EXCLUDED.pm25,
          revision = EXCLUDED.revision
      WHERE EXCLUDED.observed_at >= app.latest.observed_at;
    INSERT INTO app.outbox(revision, venue_ids) VALUES(v_rev, ARRAY[v_venue]);
  END IF;

  INSERT INTO app.submissions(
    id, subject, name, address, latitude, longitude, co2, temperature, humidity, pm25,
    observed_at, instrument, notes, status, existing_venue, published_venue,
    handoff_kid, handoff_org_id, handoff_device_id, device_verified, is_anonymous, place_type
  ) VALUES (
    p_id, anon_subject, coalesce(nullif(btrim(p_name), ''), 'Pinned location'), coalesce(p_address, ''),
    p_latitude, p_longitude, p_co2, p_temperature, p_humidity, p_pm25,
    p_observed_at, coalesce(p_instrument, ''), coalesce(p_notes, ''), v_status,
    p_existing_venue, CASE WHEN v_status = 'published' THEN v_venue ELSE NULL END,
    p_handoff_kid, p_handoff_org_id, coalesce(p_handoff_device_id, ''), coalesce(p_device_verified, false), true, v_place_type
  ) ON CONFLICT DO NOTHING;

  RETURN QUERY SELECT p_id, v_status, coalesce(p_device_verified, false), CASE WHEN v_status = 'published' THEN v_venue ELSE NULL END;
END $$;
