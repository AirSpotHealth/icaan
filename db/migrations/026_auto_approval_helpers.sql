-- Server-side auto-approval helpers (invoked only when AUTO_APPROVE_SUBMISSIONS
-- or AUTO_APPROVE_ORGS is enabled in the API environment). Keeps independent
-- moderation workflows intact when disabled.

CREATE FUNCTION app.auto_publish_submission(owner_id uuid, submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
DECLARE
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

CREATE FUNCTION app.auto_approve_organization(target_org_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  UPDATE app.organizations
    SET status = 'approved',
        review_note = 'Auto-approved',
        reviewed_at = now()
    WHERE id = target_org_id AND status = 'pending';
END $$;

REVOKE ALL ON FUNCTION
  app.auto_publish_submission(uuid, uuid),
  app.auto_approve_organization(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.auto_publish_submission(uuid, uuid),
  app.auto_approve_organization(uuid)
TO icaan_api;
