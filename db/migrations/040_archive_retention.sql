-- A published submission can retain its review/revision links after its
-- archived measurements expire, without retaining the measurement payload.
ALTER TABLE app.submissions
 ADD COLUMN metrics_expired_at timestamptz,
 DROP CONSTRAINT submissions_at_least_one_metric,
 ADD CONSTRAINT submissions_at_least_one_metric CHECK (
   CASE WHEN metrics_expired_at IS NULL THEN
     co2 IS NOT NULL OR temperature IS NOT NULL OR humidity IS NOT NULL OR pm25 IS NOT NULL OR extra_metrics <> '{}'::jsonb
   ELSE status='published' AND co2 IS NULL AND temperature IS NULL AND humidity IS NULL AND pm25 IS NULL AND extra_metrics='{}'::jsonb END
 );

CREATE TABLE app.archive_health (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 last_success timestamptz NOT NULL, archived integer NOT NULL, deferred integer NOT NULL, due integer NOT NULL
);
ALTER TABLE app.archive_health ENABLE ROW LEVEL SECURITY;

-- Owner-only. Called after verification of object removal. Never remove
-- summaries, sealed ranges, source credit, receipts or duplicate decisions.
CREATE FUNCTION app.finish_archive_expiry(chunk text, object_path text) RETURNS void
 LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
DECLARE m app.archive_manifests; rev bigint;
BEGIN
 SELECT * INTO STRICT m FROM app.archive_manifests WHERE chunk_name=chunk
   AND object_key=object_path AND expired_at IS NULL
   AND archived_at+interval '5 years'<=now() FOR UPDATE;
 IF m.range_end-m.range_start<>interval '24 hours' OR EXISTS(
   SELECT FROM app.measurements WHERE observed_at>=m.range_start AND observed_at<m.range_end
 ) THEN RAISE EXCEPTION 'Expected sealed daily range'; END IF;
 UPDATE app.reading_reports SET co2=NULL,temperature=NULL,humidity=NULL,pm25=NULL
   WHERE observed_at>=m.range_start AND observed_at<m.range_end;
 UPDATE app.submissions SET co2=NULL,temperature=NULL,humidity=NULL,pm25=NULL,
   extra_metrics='{}',metrics_expired_at=clock_timestamp()
   WHERE status='published' AND observed_at>=m.range_start AND observed_at<m.range_end
     AND metrics_expired_at IS NULL;
 -- Preserve access to public history for venues with no newer observation.
 WITH removed AS (
   DELETE FROM app.latest WHERE observed_at>=m.range_start AND observed_at<m.range_end
   RETURNING venue_id
 )
 UPDATE app.venues SET listed_without_readings=true WHERE id IN(SELECT venue_id FROM removed)
   AND status='public';
 IF FOUND THEN
   UPDATE app.revision SET value=value+1 RETURNING value INTO rev;
   INSERT INTO app.outbox(revision,venue_ids,resync) VALUES(rev,'{}',true);
 END IF;
 UPDATE app.archive_manifests SET expired_at=clock_timestamp() WHERE chunk_name=chunk;
END $$;
REVOKE ALL ON FUNCTION app.finish_archive_expiry(text,text) FROM PUBLIC,icaan_api;
