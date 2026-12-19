-- Timescale continuous aggregates cannot use an RLS-enabled source. Keep RLS
-- and refresh allowlisted summaries explicitly instead of weakening isolation.
CREATE TABLE app.hourly(venue_id uuid NOT NULL,time timestamptz NOT NULL,samples bigint NOT NULL,co2_sum double precision NOT NULL,co2_min double precision NOT NULL,co2_max double precision NOT NULL,PRIMARY KEY(venue_id,time));
CREATE TABLE app.daily(LIKE app.hourly INCLUDING ALL);
CREATE FUNCTION app.refresh_summaries(start_at timestamptz,end_at timestamptz) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
BEGIN
 INSERT INTO app.hourly SELECT venue_id,time_bucket(INTERVAL '1 hour',observed_at),count(*),sum(co2),min(co2),max(co2) FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max;
 INSERT INTO app.daily SELECT venue_id,time_bucket(INTERVAL '1 day',observed_at),count(*),sum(co2),min(co2),max(co2) FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max;
END $$;
CREATE TABLE app.summary_dirty(day timestamptz PRIMARY KEY);
CREATE FUNCTION app.mark_summary_dirty() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$ BEGIN INSERT INTO app.summary_dirty VALUES(time_bucket(INTERVAL '1 day',NEW.observed_at)) ON CONFLICT DO NOTHING;RETURN NEW;END $$;
CREATE TRIGGER measurement_dirty AFTER INSERT ON app.measurements FOR EACH ROW EXECUTE FUNCTION app.mark_summary_dirty();
CREATE PROCEDURE app.refresh_dirty(job_id int,config jsonb) LANGUAGE plpgsql SET search_path=pg_catalog,public,app AS $$ DECLARE d timestamptz;BEGIN
 FOR d IN SELECT day FROM app.summary_dirty ORDER BY day LIMIT 10 FOR UPDATE SKIP LOCKED LOOP
 PERFORM app.refresh_summaries(d,d+INTERVAL '1 day');DELETE FROM app.summary_dirty WHERE day=d;
 END LOOP;END $$;
SELECT add_job('app.refresh_dirty',INTERVAL '1 minute');
-- Compression is configured separately after compatibility verification.
-- No automatic deletion policy: only verified archive worker may drop chunks.
CREATE OR REPLACE FUNCTION app.public_history(venue uuid,start_at timestamptz,end_at timestamptz) RETURNS TABLE("time" timestamptz,co2 double precision,count bigint) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 WITH buckets AS (
 SELECT h.time,h.co2_sum,h.samples FROM app.hourly h JOIN app.venues v ON v.id=h.venue_id WHERE h.venue_id=venue AND v.status='public' AND h.time>=start_at AND h.time<least(end_at,time_bucket(INTERVAL '1 hour',now()))
 UNION ALL
 SELECT time_bucket(INTERVAL '1 hour',m.observed_at),sum(m.co2),count(*) FROM app.measurements m JOIN app.venues v ON v.id=m.venue_id WHERE m.venue_id=venue AND v.status='public' AND m.published AND m.observed_at>=greatest(start_at,time_bucket(INTERVAL '1 hour',now())) AND m.observed_at<end_at GROUP BY 1)
 SELECT "time",co2_sum/nullif(samples,0),samples FROM buckets ORDER BY "time"
$$;
REVOKE ALL ON FUNCTION app.refresh_summaries(timestamptz,timestamptz),app.mark_summary_dirty() FROM PUBLIC;
REVOKE ALL ON PROCEDURE app.refresh_dirty(int,jsonb) FROM PUBLIC;
