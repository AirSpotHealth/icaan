-- A move closes the old interval. Late uploads must keep its publication policy.
ALTER TABLE app.assignments ADD COLUMN publish_at_venue boolean;

CREATE FUNCTION app.configure_sensor(target_org uuid, sensor uuid, previous uuid,
    destination uuid, venue_name text, lat float8, lng float8, starts timestamptz,
    publish boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  actor uuid := nullif(current_setting('app.subject',true),'')::uuid;
  current_link app.assignments%ROWTYPE;
  old_policy boolean;
BEGIN
  PERFORM 1 FROM app.identities i JOIN app.organizations o ON o.id=i.org_id
    WHERE i.subject=actor AND i.org_id=target_org AND i.role='owner' AND o.status='approved'
    FOR SHARE OF i,o;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  -- Serialise with revocation, other moves and the ingest transaction's FOR SHARE.
  SELECT d.auto_publish INTO old_policy FROM app.devices d
    WHERE d.id=sensor AND d.org_id=target_org AND NOT d.revoked FOR UPDATE;
  IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  SELECT * INTO current_link FROM app.assignments a WHERE a.device_id=sensor
    AND upper_inf(a.valid_during) AND NOT isempty(a.valid_during);
  starts := coalesce(starts,clock_timestamp());
  IF previous IS DISTINCT FROM current_link.venue_id
      OR starts <= lower(current_link.valid_during)
      OR starts > clock_timestamp() OR starts < now()-interval '89 days'
      OR EXISTS (SELECT FROM app.measurements m WHERE m.device_id=sensor
                 AND m.observed_at >= starts) THEN
    RAISE EXCEPTION 'Assignment changed or would rewrite observations' USING ERRCODE='P0001';
  END IF;
  IF publish IS NULL THEN RAISE invalid_parameter_value; END IF;
  IF destination IS NULL THEN
    IF venue_name IS NULL OR length(btrim(venue_name)) NOT BETWEEN 2 AND 120
        OR lat IS NULL OR lng IS NULL OR lat NOT BETWEEN -85.051128 AND 85.051128
        OR lng NOT BETWEEN -180 AND 180 THEN RAISE invalid_parameter_value; END IF;
    INSERT INTO app.venues(org_id,name,location,status)
      VALUES(target_org,btrim(venue_name),public.ST_SetSRID(public.ST_MakePoint(lng,lat),4326),'public')
      RETURNING id INTO destination;
  ELSE
    PERFORM 1 FROM app.venues v WHERE v.id=destination AND v.org_id=target_org
      AND v.status='public' FOR SHARE;
    IF NOT FOUND THEN RAISE insufficient_privilege; END IF;
  END IF;
  -- Older deployments used a single device flag, including for already
  -- closed assignments. Freeze every legacy interval before changing it.
  UPDATE app.assignments SET publish_at_venue=old_policy
    WHERE device_id=sensor AND publish_at_venue IS NULL;
  IF current_link.venue_id IS NOT NULL THEN
    UPDATE app.assignments SET valid_during=tstzrange(lower(current_link.valid_during),starts,'[)')
      WHERE device_id=sensor AND valid_during=current_link.valid_during;
  END IF;
  INSERT INTO app.assignments(device_id,venue_id,valid_during,publish_at_venue)
    VALUES(sensor,destination,tstzrange(starts,NULL,'[)'),publish);
  UPDATE app.devices SET auto_publish=publish WHERE id=sensor;
  RETURN destination;
END $$;
REVOKE ALL ON FUNCTION app.configure_sensor(uuid,uuid,uuid,uuid,text,float8,float8,timestamptz,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.configure_sensor(uuid,uuid,uuid,uuid,text,float8,float8,timestamptz,boolean) TO icaan_api;

-- Owner-only setup. Never return private or pending venue metadata, hashes or credentials.
CREATE FUNCTION app.sensor_setup(target_org uuid, sensor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM app.identities i JOIN app.organizations o ON o.id=i.org_id
    JOIN app.devices d ON d.org_id=o.id
    WHERE i.subject=nullif(current_setting('app.subject',true),'')::uuid
    AND i.org_id=target_org AND i.role='owner' AND o.status='approved'
    AND d.id=sensor AND NOT d.revoked) THEN RAISE insufficient_privilege; END IF;
  RETURN jsonb_build_object(
    'venues',coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'name',v.name,
      'latitude',public.ST_Y(v.location),'longitude',public.ST_X(v.location)) ORDER BY v.name,v.id)
      FROM app.venues v WHERE v.org_id=target_org AND v.status='public'),'[]'),
    'pending',coalesce((SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(t))) FROM (
      SELECT m.event_id AS id,m.observed_at AS "observedAt",m.co2,m.temperature,m.humidity,m.pm25,
             v.id AS "venueId",v.name AS "venueName"
      FROM app.measurements m JOIN app.venues v ON v.id=m.venue_id
      WHERE m.org_id=target_org AND m.device_id=sensor AND v.org_id=target_org AND v.status='public'
        AND NOT m.published AND m.co2 IS NOT NULL
      ORDER BY m.observed_at DESC,m.event_id LIMIT 10) t),'[]'));
END $$;
REVOKE ALL ON FUNCTION app.sensor_setup(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sensor_setup(uuid,uuid) TO icaan_api;

CREATE OR REPLACE FUNCTION app.list_my_organizations()
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
    'id', o.id,
    'name', o.name,
    'role', i.role,
    'category', o.category,
    'website', o.website,
    'region', o.region,
    'contactEmail', o.contact_email,
    'description', o.description,
    'status', o.status,
    'reviewNote', o.review_note,
    'devices', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', d.id,
        'label', d.label,
        'revoked', d.revoked,
        'autoPublish', d.auto_publish,
        'createdAt', d.created_at
      ) || coalesce((
          SELECT jsonb_build_object('venueId',v.id,'venueName',v.name)
          FROM app.assignments a JOIN app.venues v ON v.id=a.venue_id
          WHERE a.device_id=d.id AND v.org_id=o.id AND v.status='public'
             AND a.valid_during @> now()
        ),'{}'::jsonb) ORDER BY d.created_at DESC, d.id)
      FROM app.devices d WHERE d.org_id = o.id
    ), '[]'::jsonb),
    'handoffKeys', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kid', k.kid,
        'label', k.label,
        'algorithm', k.algorithm,
        'revoked', k.revoked,
        'autoPublish', k.auto_publish,
        'createdAt', k.created_at
      ) ORDER BY k.created_at DESC, k.kid)
      FROM app.handoff_keys k WHERE k.org_id = o.id
    ), '[]'::jsonb)
  )
  FROM app.identities i
  JOIN app.organizations o ON o.id = i.org_id
  WHERE i.subject = sub
  ORDER BY o.created_at DESC, o.name;
END $$;
