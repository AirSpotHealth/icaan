-- Place/venue categories (AirSpot-compatible place_type taxonomy + library).
-- Keeps existing 7-arg filtered_tile and 8-arg metric_tile signatures untouched
-- while adding category-filtered variants and exposing place_type on venue details
-- and review items.

ALTER TABLE app.venues
  ADD COLUMN IF NOT EXISTS place_type text
    CHECK(place_type IS NULL OR place_type IN (
      'healthcare', 'education', 'library', 'office', 'food_drink',
      'retail', 'transport', 'fitness', 'entertainment', 'beauticians', 'other'
    ));

CREATE INDEX IF NOT EXISTS venues_place_type_idx
  ON app.venues(place_type)
  WHERE status = 'public' AND place_type IS NOT NULL;

ALTER TABLE app.submissions
  ADD COLUMN IF NOT EXISTS place_type text
    CHECK(place_type IS NULL OR place_type IN (
      'healthcare', 'education', 'library', 'office', 'food_drink',
      'retail', 'transport', 'fitness', 'entertainment', 'beauticians', 'other'
    ));

-- Expose place_type on public venue detail.
DROP FUNCTION app.public_venue(uuid);
CREATE FUNCTION app.public_venue(venue uuid)
RETURNS TABLE(
  id uuid, name text, address text,
  longitude double precision, latitude double precision,
  co2 double precision, observed_at timestamptz, revision bigint,
  temperature double precision, humidity double precision, pm25 double precision,
  place_type text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
  SELECT v.id, v.name, v.address, ST_X(v.location), ST_Y(v.location),
         l.co2, l.observed_at, l.revision, l.temperature, l.humidity, l.pm25,
         v.place_type
  FROM app.venues v JOIN app.latest l ON l.venue_id = v.id
  WHERE v.id = venue AND v.status = 'public'
$$;

-- Category-filtered snapshot projections (used when placeType query filter is set).
CREATE FUNCTION app.public_latest_by_type(place_type_filter text)
RETURNS TABLE(
  id uuid, name text, address text,
  longitude double precision, latitude double precision,
  co2 double precision, observed_at timestamptz, revision bigint
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
  SELECT v.id, v.name, v.address, ST_X(v.location), ST_Y(v.location),
         l.co2, l.observed_at, l.revision
  FROM app.venues v JOIN app.latest l ON l.venue_id = v.id
  WHERE v.status = 'public'
    AND (place_type_filter IS NULL OR v.place_type = place_type_filter)
$$;

CREATE FUNCTION app.public_map_measurement_by_type(metric text, place_type_filter text)
RETURNS TABLE(
  id uuid, name text, address text,
  longitude double precision, latitude double precision,
  co2 double precision, observed_at timestamptz, revision bigint,
  value double precision
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
  SELECT v.id, v.name, v.address, ST_X(v.location), ST_Y(v.location),
         l.co2, l.observed_at, l.revision,
         CASE metric
           WHEN 'temperature' THEN l.temperature
           WHEN 'humidity' THEN l.humidity
           WHEN 'pm25' THEN l.pm25
         END AS value
  FROM app.venues v JOIN app.latest l ON l.venue_id = v.id
  WHERE v.status = 'public'
    AND (place_type_filter IS NULL OR v.place_type = place_type_filter)
    AND CASE metric
          WHEN 'temperature' THEN l.temperature
          WHEN 'humidity' THEN l.humidity
          WHEN 'pm25' THEN l.pm25
        END IS NOT NULL
$$;

-- Category-filtered vector tiles (leaves 7-arg filtered_tile & 8-arg metric_tile intact).
CREATE FUNCTION app.filtered_tile_by_type(
  z int, x int, y int,
  min_co2 double precision, max_co2 double precision,
  since_at timestamptz, until_at timestamptz,
  place_type_filter text
) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,ST_Transform(v.location,3857) geom
 FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env
 WHERE v.status='public'
   AND (place_type_filter IS NULL OR v.place_type=place_type_filter)
   AND l.co2 IS NOT NULL AND l.co2 BETWEEN min_co2 AND max_co2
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

CREATE FUNCTION app.metric_tile_by_type(
  z int, x int, y int,
  min_co2 double precision, max_co2 double precision,
  since_at timestamptz, until_at timestamptz,
  metric text,
  place_type_filter text
) RETURNS bytea LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
WITH env AS(SELECT ST_TileEnvelope(z,x,y) box),pts AS(
 SELECT v.id,v.name,l.co2,l.observed_at,CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END value,ST_Transform(v.location,3857) geom
 FROM app.venues v JOIN app.latest l ON l.venue_id=v.id,env
 WHERE v.status='public'
   AND (place_type_filter IS NULL OR v.place_type=place_type_filter)
   AND CASE metric WHEN 'temperature' THEN l.temperature WHEN 'humidity' THEN l.humidity WHEN 'pm25' THEN l.pm25 END IS NOT NULL
   AND ((l.co2 IS NULL AND min_co2 <= 0 AND max_co2 >= 100000) OR (l.co2 IS NOT NULL AND l.co2 BETWEEN min_co2 AND max_co2))
   AND (since_at IS NULL OR l.observed_at>=since_at)
   AND (until_at IS NULL OR l.observed_at<until_at)
   AND v.location && ST_Transform(box,4326)),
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

-- Preserve place_type when a reviewer publishes a submission (and backfill if existing venue had none).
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

-- Accept optional place_type on guest submissions.
DROP FUNCTION app.submit_guest_observation(
  uuid, text, text, text, double precision, double precision,
  double precision, double precision, double precision, double precision,
  timestamptz, text, text, uuid, text, uuid, text, boolean
);
CREATE FUNCTION app.submit_guest_observation(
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
    SELECT 1 FROM app.public_latest()
    WHERE app.public_latest.id = p_existing_venue
      AND abs(latitude - p_latitude) < 0.0001
      AND abs(longitude - p_longitude) < 0.0001
  ) THEN
    RAISE EXCEPTION 'Selected location unavailable' USING ERRCODE='22023';
  END IF;

  IF coalesce(p_device_verified, false) AND p_handoff_kid IS NOT NULL AND p_handoff_org_id IS NOT NULL THEN
    SELECT k.auto_publish INTO v_auto_publish
    FROM app.handoff_keys k
    WHERE k.kid = p_handoff_kid AND k.org_id = p_handoff_org_id AND NOT k.revoked;
    v_auto_publish := coalesce(v_auto_publish, false);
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

-- Surface placeType in reviewer inbox.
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

CREATE OR REPLACE FUNCTION app.review_queue() RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object(
   'revisesId',s.revises_id,
   'priorReviewNote',prior.review_note,
   'venueId',s.existing_venue,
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
 WHERE s.status='pending' ORDER BY s.created_at,s.id LIMIT 100;
END $$;

REVOKE ALL ON FUNCTION
  app.public_venue(uuid),
  app.public_latest_by_type(text),
  app.public_map_measurement_by_type(text, text),
  app.filtered_tile_by_type(int, int, int, double precision, double precision, timestamptz, timestamptz, text),
  app.metric_tile_by_type(int, int, int, double precision, double precision, timestamptz, timestamptz, text, text),
  app.submit_guest_observation(
    uuid, text, text, text, double precision, double precision,
    double precision, double precision, double precision, double precision,
    timestamptz, text, text, uuid, text, uuid, text, boolean, text
  )
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.public_venue(uuid),
  app.public_latest_by_type(text),
  app.public_map_measurement_by_type(text, text),
  app.filtered_tile_by_type(int, int, int, double precision, double precision, timestamptz, timestamptz, text),
  app.metric_tile_by_type(int, int, int, double precision, double precision, timestamptz, timestamptz, text, text),
  app.submit_guest_observation(
    uuid, text, text, text, double precision, double precision,
    double precision, double precision, double precision, double precision,
    timestamptz, text, text, uuid, text, uuid, text, boolean, text
  )
TO icaan_api;
