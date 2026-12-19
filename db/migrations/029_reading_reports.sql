-- Only the service functions can see report metadata. No free text or identity
-- enters the public projection, even after a reviewer checks a report.
CREATE TABLE app.reading_reports (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), venue_id uuid NOT NULL REFERENCES app.venues,
 revision bigint NOT NULL, observed_at timestamptz NOT NULL, reason text NOT NULL
 CHECK(reason IN ('value','location','time','duplicate','privacy')),
 co2 double precision, temperature double precision, humidity double precision, pm25 double precision,
 created_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz, checked_by uuid,
 UNIQUE(venue_id,revision,reason)
);
ALTER TABLE app.reading_reports ENABLE ROW LEVEL SECURITY;
CREATE INDEX open_reading_reports ON app.reading_reports(created_at,id) WHERE checked_at IS NULL;
REVOKE ALL ON app.reading_reports FROM PUBLIC,icaan_api;

CREATE FUNCTION app.report_reading(target uuid,expected bigint,issue text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  PERFORM 1 FROM app.latest l JOIN app.venues v ON v.id=l.venue_id
    WHERE v.id=target AND v.status='public' AND l.revision=expected FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO app.reading_reports(venue_id,revision,observed_at,reason,co2,temperature,humidity,pm25)
    SELECT venue_id,revision,observed_at,issue,co2,temperature,humidity,pm25
    FROM app.latest WHERE venue_id=target AND revision=expected ON CONFLICT DO NOTHING;
  RETURN true;
END $$;

CREATE FUNCTION app.open_reports() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
  RETURN (SELECT coalesce(jsonb_agg(item ORDER BY created_at,id),'[]'::jsonb) FROM (
    SELECT r.id,r.created_at,jsonb_strip_nulls(jsonb_build_object(
      'id',r.id,'venueId',r.venue_id,'name',v.name,'reason',r.reason,'observedAt',r.observed_at,
      'co2',r.co2,'temperature',r.temperature,'humidity',r.humidity,'pm25',r.pm25,
      'current',coalesce(l.revision=r.revision,false))) AS item
    FROM app.reading_reports r JOIN app.venues v ON v.id=r.venue_id
    LEFT JOIN app.latest l ON l.venue_id=r.venue_id
    WHERE r.checked_at IS NULL AND v.status='public' ORDER BY r.created_at,r.id LIMIT 50
  ) q);
END $$;

CREATE FUNCTION app.check_report(target uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
  UPDATE app.reading_reports SET checked_at=now(),checked_by=current_setting('app.subject')::uuid
    WHERE id=target AND checked_at IS NULL;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.report_reading(uuid,bigint,text),app.open_reports(),app.check_report(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.report_reading(uuid,bigint,text),app.open_reports(),app.check_report(uuid) TO icaan_api;

-- Bind anonymous photo writes to an independent upload key from initial submission.
-- The old guest reading ID is not proof of ownership.
ALTER TABLE app.submissions ADD COLUMN photo_key_hash text;
CREATE FUNCTION app.bind_photo_key() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.is_anonymous THEN NEW.photo_key_hash := nullif(current_setting('app.photo_key_hash',true),''); END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bind_photo_key BEFORE INSERT ON app.submissions FOR EACH ROW EXECUTE FUNCTION app.bind_photo_key();
CREATE OR REPLACE FUNCTION app.attach_submission_photo(p_submission_id uuid,p_subject uuid,p_content_type text,p_data bytea)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE previous app.submission_photos%ROWTYPE;
BEGIN
  PERFORM 1 FROM app.submissions s WHERE s.subject=p_subject AND s.id=p_submission_id
    AND (NOT s.is_anonymous OR (s.photo_key_hash=current_setting('app.photo_key_hash',true)
      AND s.created_at >= now()-interval '15 minutes')) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Submission unavailable' USING ERRCODE='22023'; END IF;
  SELECT * INTO previous FROM app.submission_photos WHERE subject=p_subject AND submission_id=p_submission_id LIMIT 1;
  IF FOUND THEN
    IF previous.data=p_data AND previous.content_type=p_content_type THEN RETURN previous.id; END IF;
    RAISE EXCEPTION 'Photo already attached' USING ERRCODE='23505';
  END IF;
  INSERT INTO app.submission_photos(submission_id,subject,content_type,data)
    VALUES(p_submission_id,p_subject,p_content_type,p_data) RETURNING id INTO previous.id;
  RETURN previous.id;
END $$;
