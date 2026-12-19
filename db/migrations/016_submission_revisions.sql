-- Corrections are append-only and scoped to the same contributor account.
ALTER TABLE app.submissions ADD COLUMN revises_id uuid,
 ADD CONSTRAINT submission_revision_owner FOREIGN KEY(subject,revises_id) REFERENCES app.submissions(subject,id),
 ADD CONSTRAINT submission_revision_not_self CHECK(revises_id IS DISTINCT FROM id);
CREATE UNIQUE INDEX submissions_one_revision ON app.submissions(subject,revises_id) WHERE revises_id IS NOT NULL;
CREATE FUNCTION app.validate_submission_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
DECLARE prior_status text;
BEGIN
 IF NEW.revises_id IS NOT NULL THEN
  SELECT status INTO prior_status FROM app.submissions
   WHERE subject=NEW.subject AND id=NEW.revises_id;
  IF prior_status IS DISTINCT FROM 'rejected' THEN
   RAISE EXCEPTION 'Only a declined reading belonging to this account can be revised' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.validate_submission_revision() FROM PUBLIC;
CREATE TRIGGER submission_revision_guard BEFORE INSERT ON app.submissions
 FOR EACH ROW EXECUTE FUNCTION app.validate_submission_revision();

CREATE OR REPLACE FUNCTION app.review_queue_page(after_at timestamptz,after_subject uuid,after_id uuid,page_size integer)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 IF page_size IS NULL OR page_size<1 OR page_size>101 OR
    (num_nonnulls(after_at,after_subject,after_id) NOT IN (0,3)) THEN
  RAISE EXCEPTION 'Invalid review page' USING ERRCODE='22023';
 END IF;
 RETURN QUERY SELECT jsonb_build_object('revisesId',s.revises_id,'priorReviewNote',prior.review_note,'venueId',s.existing_venue,'id',s.id,'subject',s.subject,'name',s.name,'address',s.address,'latitude',s.latitude,'longitude',s.longitude,'co2',s.co2,'temperature',s.temperature,'humidity',s.humidity,'pm25',s.pm25,'observedAt',s.observed_at,'instrument',s.instrument,'notes',s.notes,'status',s.status,'createdAt',s.created_at)
 FROM app.submissions s LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id WHERE s.status='pending'
 AND (after_at IS NULL OR (s.created_at,s.subject,s.id)>(after_at,after_subject,after_id))
 ORDER BY s.created_at,s.subject,s.id LIMIT page_size;
END $$;

CREATE OR REPLACE FUNCTION app.review_queue() RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object('revisesId',s.revises_id,'priorReviewNote',prior.review_note,'venueId',s.existing_venue,'id',s.id,'subject',s.subject,'name',s.name,'address',s.address,'latitude',s.latitude,'longitude',s.longitude,'co2',s.co2,'temperature',s.temperature,'humidity',s.humidity,'pm25',s.pm25,'observedAt',s.observed_at,'instrument',s.instrument,'notes',s.notes,'status',s.status,'createdAt',s.created_at)
 FROM app.submissions s LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id WHERE s.status='pending' ORDER BY s.created_at,s.id LIMIT 100;
END $$;
