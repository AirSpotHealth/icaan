-- Reviewer-only keyset traversal. The subject tie-breaker matters because a
-- submission ID is unique only within its contributor account.
CREATE INDEX submissions_pending_page ON app.submissions(created_at,subject,id) WHERE status='pending';
CREATE FUNCTION app.review_queue_page(after_at timestamptz,after_subject uuid,after_id uuid,page_size integer)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 IF page_size IS NULL OR page_size<1 OR page_size>101 OR
    (num_nonnulls(after_at,after_subject,after_id) NOT IN (0,3)) THEN
  RAISE EXCEPTION 'Invalid review page' USING ERRCODE='22023';
 END IF;
 RETURN QUERY SELECT jsonb_build_object('venueId',s.existing_venue,'id',s.id,'subject',s.subject,'name',s.name,'address',s.address,'latitude',s.latitude,'longitude',s.longitude,'co2',s.co2,'temperature',s.temperature,'humidity',s.humidity,'pm25',s.pm25,'observedAt',s.observed_at,'instrument',s.instrument,'notes',s.notes,'status',s.status,'createdAt',s.created_at)
 FROM app.submissions s WHERE s.status='pending'
 AND (after_at IS NULL OR (s.created_at,s.subject,s.id)>(after_at,after_subject,after_id))
 ORDER BY s.created_at,s.subject,s.id LIMIT page_size;
END $$;
REVOKE ALL ON FUNCTION app.review_queue_page(timestamptz,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.review_queue_page(timestamptz,uuid,uuid,integer) TO icaan_api;
