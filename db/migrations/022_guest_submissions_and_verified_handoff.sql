-- Guest (anonymous) submissions with IP-hashed rate limiting,
-- and cryptographically verified org handoff attribution (+ optional auto-publish).

ALTER TABLE app.handoff_keys
  ADD COLUMN IF NOT EXISTS auto_publish boolean NOT NULL DEFAULT false;

ALTER TABLE app.submissions
  ADD COLUMN IF NOT EXISTS handoff_kid text REFERENCES app.handoff_keys(kid),
  ADD COLUMN IF NOT EXISTS handoff_org_id uuid REFERENCES app.organizations(id),
  ADD COLUMN IF NOT EXISTS handoff_device_id text NOT NULL DEFAULT '' CHECK(length(handoff_device_id) <= 160),
  ADD COLUMN IF NOT EXISTS device_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false;

ALTER TABLE app.measurements
  ADD COLUMN IF NOT EXISTS device_verified boolean NOT NULL DEFAULT false;

CREATE TABLE app.guest_submission_rate (
  ip_hash text NOT NULL,
  day date NOT NULL,
  used integer NOT NULL CHECK(used >= 0),
  PRIMARY KEY(ip_hash, day)
);
REVOKE ALL ON TABLE app.guest_submission_rate FROM PUBLIC, icaan_api;

DROP FUNCTION IF EXISTS app.lookup_handoff_key(text);
CREATE FUNCTION app.lookup_handoff_key(key_kid text)
RETURNS TABLE(org_id uuid, org_name text, label text, secret_b64 text, algorithm text, auto_publish boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
  SELECT k.org_id, o.name, k.label, k.secret_b64, k.algorithm, k.auto_publish
  FROM app.handoff_keys k
  JOIN app.organizations o ON o.id = k.org_id
  WHERE k.kid = key_kid AND NOT k.revoked
$$;

-- Anonymous guest submission: always enters pending review unless backed by an
-- auto-publish-enabled verified org handoff key. Rate-limited per hashed IP.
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
  p_device_verified boolean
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
      INSERT INTO app.venues(org_id, name, address, location, status)
      VALUES(p_handoff_org_id, coalesce(nullif(btrim(p_name), ''), 'Pinned location'), coalesce(p_address, ''), ST_SetSRID(ST_MakePoint(p_longitude, p_latitude), 4326), 'public')
      RETURNING app.venues.id INTO v_venue;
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
    handoff_kid, handoff_org_id, handoff_device_id, device_verified, is_anonymous
  ) VALUES (
    p_id, anon_subject, coalesce(nullif(btrim(p_name), ''), 'Pinned location'), coalesce(p_address, ''),
    p_latitude, p_longitude, p_co2, p_temperature, p_humidity, p_pm25,
    p_observed_at, coalesce(p_instrument, ''), coalesce(p_notes, ''), v_status,
    p_existing_venue, CASE WHEN v_status = 'published' THEN v_venue ELSE NULL END,
    p_handoff_kid, p_handoff_org_id, coalesce(p_handoff_device_id, ''), coalesce(p_device_verified, false), true
  ) ON CONFLICT DO NOTHING;

  RETURN QUERY SELECT p_id, v_status, coalesce(p_device_verified, false), CASE WHEN v_status = 'published' THEN v_venue ELSE NULL END;
END $$;

-- Surface anonymous + verified-handoff metadata to reviewers in /review.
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
   'handoffDeviceId',nullif(s.handoff_device_id,'')
 )
 FROM app.submissions s
 LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id
 LEFT JOIN app.organizations ho ON ho.id=s.handoff_org_id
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
   'handoffDeviceId',nullif(s.handoff_device_id,'')
 )
 FROM app.submissions s
 LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id
 LEFT JOIN app.organizations ho ON ho.id=s.handoff_org_id
 WHERE s.status='pending' ORDER BY s.created_at,s.id LIMIT 100;
END $$;

REVOKE ALL ON FUNCTION
  app.lookup_handoff_key(text),
  app.submit_guest_observation(uuid,text,text,text,double precision,double precision,double precision,double precision,double precision,double precision,timestamptz,text,text,uuid,text,uuid,text,boolean)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.lookup_handoff_key(text),
  app.submit_guest_observation(uuid,text,text,text,double precision,double precision,double precision,double precision,double precision,double precision,timestamptz,text,text,uuid,text,uuid,text,boolean)
TO icaan_api;
