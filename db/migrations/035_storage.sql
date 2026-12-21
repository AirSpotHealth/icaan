CREATE INDEX event_interval_check ON app.event_keys(device_id,observed_at);
CREATE TABLE app.storage_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 online_days integer NOT NULL CHECK(online_days BETWEEN 2 AND 365)
);
INSERT INTO app.storage_policy(online_days) VALUES(365);
GRANT SELECT ON app.storage_policy TO icaan_api;
CREATE FUNCTION app.upload_window() RETURNS interval LANGUAGE sql STABLE SET search_path=pg_catalog,app
 AS $$ SELECT make_interval(hours=>(online_days-1)*24) FROM app.storage_policy $$;
REVOKE ALL ON FUNCTION app.upload_window() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.upload_window() TO icaan_api;
-- Prevent inserts in a sealed period, including after shortening the online window.
CREATE FUNCTION app.check_seal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT pg_try_advisory_xact_lock_shared(52811492,floor(extract(epoch FROM NEW.observed_at)/86400)::int) THEN RAISE EXCEPTION 'Archiving period' USING ERRCODE='40001'; END IF;
 IF EXISTS (SELECT FROM app.archive_manifests WHERE NEW.observed_at>=range_start AND NEW.observed_at<range_end) THEN
   RAISE EXCEPTION 'Archived period requires controlled recovery' USING ERRCODE='22023';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.check_seal() FROM PUBLIC;
CREATE TRIGGER check_seal BEFORE INSERT OR UPDATE ON app.measurements FOR EACH ROW EXECUTE FUNCTION app.check_seal();
CREATE OR REPLACE FUNCTION app.configure_sensor(target_org uuid, sensor uuid, previous uuid,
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
      OR starts > clock_timestamp() OR starts < now()-app.upload_window()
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
