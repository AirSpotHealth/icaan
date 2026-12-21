-- Anchor the history picker to an aggregate bucket, never a fake observation.
CREATE FUNCTION app.public_summary_hour(target uuid) RETURNS timestamptz
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
 SELECT max(h.time) FROM app.hourly h JOIN app.venues v ON v.id=h.venue_id
 WHERE v.id=target AND v.status='public' AND v.listed_without_readings
 AND NOT EXISTS(SELECT FROM app.latest WHERE venue_id=target)
$$;
REVOKE ALL ON FUNCTION app.public_summary_hour(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_summary_hour(uuid) TO icaan_api;
