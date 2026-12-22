-- Only verified requests enter these functions. No bearer tokens, device
-- fingerprints, email addresses or network addresses are stored here.
CREATE TABLE app.account_controls(
 subject uuid PRIMARY KEY, credit boolean NOT NULL DEFAULT false,
 reject_through bigint NOT NULL DEFAULT 0,
 deleting_at timestamptz, deleted_at timestamptz
);
CREATE TABLE app.account_sessions(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 subject uuid NOT NULL REFERENCES app.account_controls,
 family text NOT NULL CHECK(length(family)=64), authenticated bigint NOT NULL,
 seen timestamptz NOT NULL DEFAULT now(), revoked boolean NOT NULL DEFAULT false,
 UNIQUE(subject,family)
);
CREATE TABLE app.personal_credit(
 subject uuid NOT NULL, submission uuid NOT NULL, device uuid UNIQUE,
 PRIMARY KEY(subject,submission),
 FOREIGN KEY(subject,submission) REFERENCES app.submissions(subject,id) ON DELETE CASCADE
);
ALTER TABLE app.account_controls ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.account_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.personal_credit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.account_controls,app.account_sessions,app.personal_credit FROM PUBLIC,icaan_api;

CREATE FUNCTION app.account_session(fingerprint text,login bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE actor uuid:=current_setting('app.subject')::uuid; sid uuid;
BEGIN
 IF login>extract(epoch from now())+60 OR login<extract(epoch from now()-interval '30 days') THEN RETURN NULL; END IF;
 INSERT INTO app.account_controls(subject) VALUES(actor) ON CONFLICT DO NOTHING;
 PERFORM 1 FROM app.account_controls WHERE subject=actor AND deleting_at IS NULL AND reject_through<login FOR SHARE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 INSERT INTO app.account_sessions(subject,family,authenticated) VALUES(actor,fingerprint,login)
 ON CONFLICT(subject,family) DO UPDATE SET seen=now()
 WHERE NOT account_sessions.revoked AND account_sessions.authenticated=login
 AND account_sessions.seen<now()-interval '5 minutes';
 SELECT id INTO sid FROM app.account_sessions WHERE subject=actor AND family=fingerprint AND authenticated=login AND NOT revoked;
 RETURN sid;
END $$;

CREATE FUNCTION app.account_action(sid uuid,op text,target uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE actor uuid:=current_setting('app.subject')::uuid; settings app.account_controls; result jsonb;
BEGIN
 IF op='prepare' THEN
  -- Serialize simultaneous departures across co-owners and reviewers.
  PERFORM pg_advisory_xact_lock(19433618);
 END IF;
 SELECT * INTO settings FROM app.account_controls WHERE subject=actor FOR UPDATE;
 IF NOT FOUND OR settings.deleted_at IS NOT NULL THEN RETURN NULL; END IF;
 IF op IN ('finish','cancel') THEN
  IF settings.deleting_at IS NULL THEN RETURN NULL; END IF;
  IF op='cancel' THEN
   UPDATE app.account_controls SET deleting_at=NULL WHERE subject=actor;
  ELSE
   DELETE FROM app.submissions WHERE subject=actor;
   DELETE FROM app.profiles WHERE subject=actor;
   DELETE FROM app.identities WHERE subject=actor;
   DELETE FROM app.reviewers WHERE subject=actor;
   DELETE FROM app.account_sessions WHERE subject=actor;
   UPDATE app.identity_links SET revoked_at=now() WHERE target_subject=actor AND revoked_at IS NULL;
   UPDATE app.account_controls SET credit=false,deleted_at=now() WHERE subject=actor;
  END IF;
  RETURN '{}'::jsonb;
 END IF;
 IF settings.deleting_at IS NOT NULL OR NOT EXISTS(SELECT FROM app.account_sessions
    WHERE subject=actor AND id=sid AND NOT revoked) THEN RETURN NULL; END IF;
 IF op='prepare' THEN
  IF EXISTS(SELECT FROM app.identities mine WHERE mine.subject=actor AND mine.role='owner'
   AND NOT EXISTS(SELECT FROM app.identities other LEFT JOIN app.account_controls c ON c.subject=other.subject
    WHERE other.org_id=mine.org_id AND other.role='owner' AND other.subject<>actor AND c.deleting_at IS NULL))
  THEN RETURN '{"blocked":"owner"}'; END IF;
  IF EXISTS(SELECT FROM app.reviewers WHERE subject=actor) AND NOT EXISTS(
   SELECT FROM app.reviewers r LEFT JOIN app.account_controls c USING(subject)
   WHERE r.subject<>actor AND c.deleting_at IS NULL)
  THEN RETURN '{"blocked":"reviewer"}'; END IF;
  UPDATE app.account_controls SET deleting_at=now() WHERE subject=actor;
  RETURN '{}'::jsonb;
 ELSIF op IN ('on','off') THEN
  IF op='on' AND NOT EXISTS(SELECT FROM app.profiles WHERE subject=actor) THEN RETURN '{"blocked":"profile"}'; END IF;
  UPDATE app.account_controls SET credit=(op='on') WHERE subject=actor;
  IF op='off' THEN DELETE FROM app.personal_credit WHERE subject=actor; END IF;
 ELSIF op='revoke' THEN
  UPDATE app.account_sessions SET revoked=true WHERE subject=actor AND id=target AND id<>sid AND NOT revoked;
  IF NOT FOUND THEN RETURN NULL; END IF;
 ELSIF op='logout' THEN
  UPDATE app.account_sessions SET revoked=true WHERE id=sid;
  RETURN '{}'::jsonb;
 ELSIF op='reset' THEN
  UPDATE app.account_controls SET reject_through=floor(extract(epoch from clock_timestamp())) WHERE subject=actor;
  UPDATE app.account_sessions SET revoked=true WHERE subject=actor;
  RETURN '{}'::jsonb;
 ELSIF op<>'list' THEN RETURN NULL;
 END IF;
 DELETE FROM app.account_sessions WHERE subject=actor AND authenticated<extract(epoch from now()-interval '30 days');
 SELECT jsonb_build_object('credit',c.credit,'sessions',
  (SELECT jsonb_agg(jsonb_build_object('id',s.id,'current',s.id=sid,'lastSeen',s.seen,
    'name',CASE WHEN s.id=sid THEN 'This session' ELSE 'Other session' END) ORDER BY (s.id=sid) DESC,s.seen DESC)
   FROM app.account_sessions s WHERE s.subject=actor AND NOT s.revoked))
 INTO result FROM app.account_controls c WHERE c.subject=actor;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION app.account_session(text,bigint),app.account_action(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.account_session(text,bigint),app.account_action(uuid,text,uuid) TO icaan_api;

-- Block stale writes racing account removal, including previously authorised requests.
CREATE FUNCTION app.guard_account_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE control app.account_controls;
BEGIN
 SELECT * INTO control FROM app.account_controls WHERE subject=NEW.subject FOR SHARE;
 IF control.deleting_at IS NOT NULL THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='42501'; END IF;
 IF TG_TABLE_NAME='submissions' AND control.credit THEN
  INSERT INTO app.personal_credit(subject,submission) VALUES(NEW.subject,NEW.id);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.guard_account_write() FROM PUBLIC;
CREATE TRIGGER account_submission AFTER INSERT ON app.submissions FOR EACH ROW EXECUTE FUNCTION app.guard_account_write();
CREATE TRIGGER account_membership AFTER INSERT OR UPDATE ON app.identities FOR EACH ROW EXECUTE FUNCTION app.guard_account_write();
CREATE TRIGGER account_profile AFTER INSERT OR UPDATE ON app.profiles FOR EACH ROW EXECUTE FUNCTION app.guard_account_write();
CREATE TRIGGER account_reviewer AFTER INSERT ON app.reviewers FOR EACH ROW EXECUTE FUNCTION app.guard_account_write();

-- Bind consent to the freshly created publication device. A contributor-supplied
-- event UUID alone is not unique across accounts. Preserve 033 publication logic.
CREATE OR REPLACE FUNCTION app.auto_publish_submission(owner_id uuid, submission_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
<<publication>>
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

  UPDATE app.personal_credit SET device=publication.device WHERE subject=owner_id AND submission=submission_id;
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
<<publication>>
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
  UPDATE app.personal_credit SET device=publication.device WHERE subject=owner_id AND submission=submission_id;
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

ALTER FUNCTION app.public_credit(uuid) RENAME TO source_credit;
REVOKE ALL ON FUNCTION app.source_credit(uuid) FROM icaan_api;
CREATE FUNCTION app.public_credit(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
 WITH original AS (SELECT app.source_credit(target) AS credit)
 SELECT coalesce((
  SELECT jsonb_build_object('originalSource','iCAAN community','method','Manual reading',
     'contributor','@'||p.username,'venueSources',coalesce(original.credit->'venueSources','[]'::jsonb))
  FROM app.latest l JOIN app.venues v ON v.id=l.venue_id
  JOIN app.personal_credit pc ON pc.device=l.device_id AND pc.submission=l.event_id
  JOIN app.profiles p ON p.subject=pc.subject
  JOIN app.account_controls c ON c.subject=pc.subject
  WHERE l.venue_id=target AND v.status='public' AND c.credit AND c.deleting_at IS NULL
 ),original.credit) FROM original
$$;
REVOKE ALL ON FUNCTION app.public_credit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_credit(uuid) TO icaan_api;
