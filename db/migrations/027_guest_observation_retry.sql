-- Preserve the existing signature and grants. Qualify the set-returning
-- function with its own alias so PostgreSQL can plan the venue check.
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
