-- Summaries represent whole UTC days/hours. A partial refresh must not replace
-- a complete aggregate with only the readings inside a partial request window.
CREATE OR REPLACE FUNCTION app.refresh_summaries(start_at timestamptz,end_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
BEGIN
 IF end_at<=start_at THEN RAISE EXCEPTION 'Increasing refresh range required'; END IF;
 start_at:=time_bucket(INTERVAL '1 day',start_at);
 end_at:=time_bucket(INTERVAL '1 day',end_at-INTERVAL '1 microsecond')+INTERVAL '1 day';
 INSERT INTO app.hourly
 SELECT venue_id,time_bucket(INTERVAL '1 hour',observed_at),count(*),sum(co2),min(co2),max(co2)
 FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max;
 INSERT INTO app.daily
 SELECT venue_id,time_bucket(INTERVAL '1 day',observed_at),count(*),sum(co2),min(co2),max(co2)
 FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max;
END $$;

-- Charts return complete UTC hourly buckets overlapping [start_at,end_at).
-- Clean summaries serve historical buckets. Dirty/missing summaries fall back
-- to raw data, so hour rollover/backfill/moderation cannot temporarily hide data.
-- Verified archived buckets retain their summaries even if a dirty marker remains.
CREATE OR REPLACE FUNCTION app.public_history(venue uuid,start_at timestamptz,end_at timestamptz)
RETURNS TABLE("time" timestamptz,co2 double precision,count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 WITH bounds AS (
  SELECT time_bucket(INTERVAL '1 hour',start_at) lo,
         time_bucket(INTERVAL '1 hour',end_at-INTERVAL '1 microsecond')+INTERVAL '1 hour' hi
 ), allowed AS (
  SELECT id FROM app.venues WHERE id=venue AND status='public'
 ), ready AS MATERIALIZED (
  SELECT h.time,h.co2_sum,h.samples
  FROM app.hourly h JOIN allowed a ON a.id=h.venue_id CROSS JOIN bounds b
  WHERE h.time>=b.lo AND h.time<b.hi AND h.time<time_bucket(INTERVAL '1 hour',now())
   AND (NOT EXISTS(SELECT 1 FROM app.summary_dirty d WHERE d.day=time_bucket(INTERVAL '1 day',h.time))
        OR EXISTS(SELECT 1 FROM app.archive_manifests m WHERE h.time>=m.range_start AND h.time<m.range_end))
 ), gaps AS (
  SELECT hour FROM bounds b CROSS JOIN LATERAL generate_series(b.lo,b.hi-INTERVAL '1 hour',INTERVAL '1 hour') hour
  WHERE EXISTS(SELECT 1 FROM allowed) AND NOT EXISTS(SELECT 1 FROM ready r WHERE r.time=hour)
 ), raw AS (
  SELECT g.hour AS time,sum(m.co2) AS co2_sum,count(*) AS samples
  FROM gaps g JOIN app.measurements m
   ON m.venue_id=venue AND m.observed_at>=g.hour AND m.observed_at<g.hour+INTERVAL '1 hour'
  WHERE m.published GROUP BY g.hour
 )
 SELECT time,co2_sum/nullif(samples,0),samples FROM ready
 UNION ALL
 SELECT time,co2_sum/nullif(samples,0),samples FROM raw
 ORDER BY time
$$;
