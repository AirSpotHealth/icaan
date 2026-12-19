-- Migration 021 permits independent observations. A missing concentration
-- has no extrema and contributes no weight to the CO2 mean.
ALTER TABLE app.hourly ALTER COLUMN co2_min DROP NOT NULL, ALTER COLUMN co2_max DROP NOT NULL;
ALTER TABLE app.daily ALTER COLUMN co2_min DROP NOT NULL, ALTER COLUMN co2_max DROP NOT NULL;
-- Only flag affected online days. Keep sealed summaries intact.
INSERT INTO app.summary_dirty(day)
 SELECT DISTINCT time_bucket(INTERVAL '1 day', m.observed_at)
 FROM app.measurements m WHERE m.published AND m.co2 IS NULL
 AND NOT EXISTS (SELECT 1 FROM app.archive_manifests a WHERE m.observed_at >= a.range_start AND m.observed_at < a.range_end)
 ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION app.refresh_summaries(start_at timestamptz,end_at timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
BEGIN
 IF end_at<=start_at THEN RAISE EXCEPTION 'Increasing refresh range required'; END IF;
 start_at:=time_bucket(INTERVAL '1 day',start_at);
 end_at:=time_bucket(INTERVAL '1 day',end_at-INTERVAL '1 microsecond')+INTERVAL '1 day';
 INSERT INTO app.hourly(venue_id,time,samples,co2_sum,co2_min,co2_max,temperature_sum,temperature_samples,humidity_sum,humidity_samples,pm25_sum,pm25_samples)
 SELECT venue_id,time_bucket(INTERVAL '1 hour',observed_at),count(co2),coalesce(sum(co2),0),min(co2),max(co2),coalesce(sum(temperature),0),count(temperature),coalesce(sum(humidity),0),count(humidity),coalesce(sum(pm25),0),count(pm25)
 FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max,temperature_sum=excluded.temperature_sum,temperature_samples=excluded.temperature_samples,humidity_sum=excluded.humidity_sum,humidity_samples=excluded.humidity_samples,pm25_sum=excluded.pm25_sum,pm25_samples=excluded.pm25_samples;
 INSERT INTO app.daily(venue_id,time,samples,co2_sum,co2_min,co2_max,temperature_sum,temperature_samples,humidity_sum,humidity_samples,pm25_sum,pm25_samples)
 SELECT venue_id,time_bucket(INTERVAL '1 day',observed_at),count(co2),coalesce(sum(co2),0),min(co2),max(co2),coalesce(sum(temperature),0),count(temperature),coalesce(sum(humidity),0),count(humidity),coalesce(sum(pm25),0),count(pm25)
 FROM app.measurements WHERE published AND observed_at>=start_at AND observed_at<end_at GROUP BY 1,2
 ON CONFLICT(venue_id,time) DO UPDATE SET samples=excluded.samples,co2_sum=excluded.co2_sum,co2_min=excluded.co2_min,co2_max=excluded.co2_max,temperature_sum=excluded.temperature_sum,temperature_samples=excluded.temperature_samples,humidity_sum=excluded.humidity_sum,humidity_samples=excluded.humidity_samples,pm25_sum=excluded.pm25_sum,pm25_samples=excluded.pm25_samples;
END $$;

CREATE OR REPLACE FUNCTION app.public_history_metrics(venue uuid,start_at timestamptz,end_at timestamptz)
RETURNS TABLE("time" timestamptz,co2 double precision,count bigint,temperature double precision,temperature_count bigint,humidity double precision,humidity_count bigint,pm25 double precision,pm25_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,app AS $$
 WITH bounds AS (
  SELECT time_bucket(INTERVAL '1 hour',start_at) lo,
         time_bucket(INTERVAL '1 hour',end_at-INTERVAL '1 microsecond')+INTERVAL '1 hour' hi
 ), allowed AS (
  SELECT id FROM app.venues WHERE id=venue AND status='public'
 ), ready AS MATERIALIZED (
  SELECT h.time,h.co2_sum,h.samples,h.temperature_sum,h.temperature_samples,h.humidity_sum,h.humidity_samples,h.pm25_sum,h.pm25_samples
  FROM app.hourly h JOIN allowed a ON a.id=h.venue_id CROSS JOIN bounds b
  WHERE h.time>=b.lo AND h.time<b.hi AND h.time<time_bucket(INTERVAL '1 hour',now())
   AND (NOT EXISTS(SELECT 1 FROM app.summary_dirty d WHERE d.day=time_bucket(INTERVAL '1 day',h.time))
        OR EXISTS(SELECT 1 FROM app.archive_manifests m WHERE h.time>=m.range_start AND h.time<m.range_end))
 ), gaps AS (
  SELECT hour FROM bounds b CROSS JOIN LATERAL generate_series(b.lo,b.hi-INTERVAL '1 hour',INTERVAL '1 hour') hour
  WHERE EXISTS(SELECT 1 FROM allowed) AND NOT EXISTS(SELECT 1 FROM ready r WHERE r.time=hour)
 ), raw AS (
  SELECT g.hour AS time,sum(m.co2) AS co2_sum,count(m.co2) AS samples,coalesce(sum(m.temperature),0) AS temperature_sum,count(m.temperature) AS temperature_samples,coalesce(sum(m.humidity),0) AS humidity_sum,count(m.humidity) AS humidity_samples,coalesce(sum(m.pm25),0) AS pm25_sum,count(m.pm25) AS pm25_samples
  FROM gaps g JOIN app.measurements m
   ON m.venue_id=venue AND m.observed_at>=g.hour AND m.observed_at<g.hour+INTERVAL '1 hour'
  WHERE m.published GROUP BY g.hour
 )
 SELECT time,co2_sum/nullif(samples,0),samples,temperature_sum/nullif(temperature_samples,0),temperature_samples,humidity_sum/nullif(humidity_samples,0),humidity_samples,pm25_sum/nullif(pm25_samples,0),pm25_samples FROM ready
 UNION ALL
 SELECT time,co2_sum/nullif(samples,0),samples,temperature_sum/nullif(temperature_samples,0),temperature_samples,humidity_sum/nullif(humidity_samples,0),humidity_samples,pm25_sum/nullif(pm25_samples,0),pm25_samples FROM raw
 ORDER BY time
$$;
