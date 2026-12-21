-- Load in an operator session, then call inside a transaction for a reviewed
-- punctuation-only legacy split. No public API or automated fuzzy merge.
CREATE OR REPLACE FUNCTION pg_temp.join_legacy_venue(
  previous uuid, destination uuid, previous_rows int, destination_rows int
) RETURNS int LANGUAGE plpgsql SET search_path=pg_catalog,public,app AS $$
DECLARE moved int; rev bigint; owner_id uuid; first_day timestamptz; last_day timestamptz;
BEGIN
 IF previous IS NULL OR destination IS NULL OR previous=destination OR
    coalesce(previous_rows,0)<1 OR coalesce(destination_rows,0)<1 THEN
   RAISE EXCEPTION 'Invalid reviewed pair';
 END IF;
 PERFORM pg_advisory_xact_lock(47130032);
 IF EXISTS(SELECT FROM app.venue_aliases WHERE previous_id=previous AND canonical_id=destination) THEN RETURN 0; END IF;
 IF NOT pg_try_advisory_xact_lock(52811492) THEN RAISE EXCEPTION 'Archive running'; END IF;
 PERFORM id FROM app.venues WHERE id IN (previous,destination) ORDER BY id FOR UPDATE;
 SELECT a.org_id INTO owner_id FROM app.venues a JOIN app.venues b ON b.id=destination
 JOIN app.latest x ON x.venue_id=a.id JOIN app.latest y ON y.venue_id=b.id
 WHERE a.id=previous AND a.org_id=b.org_id AND a.status='public' AND b.status='public'
   AND x.observed_at<y.observed_at AND a.address=b.address AND a.place_type=b.place_type
   AND ST_Equals(a.location,b.location) AND app.place_text(a.name)=app.place_text(b.name)
   AND length(app.place_text(a.name))>=3 AND (
     (a.provider_id IS NULL AND b.provider_id IS NULL)
     -- AirSpot's legacy label embeds the display name and rounded point.
     -- Accept only exact reconstructions, never arbitrary provider IDs.
     OR (a.provider='airspot' AND b.provider='airspot'
       AND a.provider_id=concat_ws('|',lower(a.name),round(ST_Y(a.location)::numeric,4),round(ST_X(a.location)::numeric,4))
       AND b.provider_id=concat_ws('|',lower(b.name),round(ST_Y(b.location)::numeric,4),round(ST_X(b.location)::numeric,4)))
   );
 IF owner_id IS NULL OR EXISTS(SELECT FROM app.venue_aliases WHERE previous_id IN(previous,destination) OR canonical_id=previous)
    OR EXISTS(SELECT FROM app.assignments WHERE venue_id=previous)
    OR EXISTS(SELECT FROM app.submissions WHERE existing_venue=previous OR published_venue=previous)
    OR EXISTS(SELECT FROM app.contribution_receipts WHERE reviewed_venue=previous)
    OR EXISTS(SELECT FROM app.reading_reports WHERE venue_id=previous)
    OR EXISTS(SELECT FROM app.place_links WHERE venue_id=previous)
 THEN RAISE EXCEPTION 'Identity or dependencies require review'; END IF;
 -- Limit to completely online, non-overlapping published legacy series.
 SELECT min(observed_at),max(observed_at) INTO first_day,last_day
 FROM app.measurements m LEFT JOIN app.reading_origins r USING(event_id,device_id,venue_id)
 WHERE m.venue_id IN(previous,destination)
 HAVING count(*) FILTER(WHERE m.venue_id=previous)=previous_rows
    AND count(*) FILTER(WHERE m.venue_id=destination)=destination_rows
    AND max(observed_at) FILTER(WHERE m.venue_id=previous)<min(observed_at) FILTER(WHERE m.venue_id=destination)
    AND count(r.source_record)=count(*) AND bool_and(m.published AND m.org_id=owner_id AND r.org_id=owner_id AND r.code='indoor-json');
 IF first_day IS NULL OR (SELECT count(*) FROM app.reading_origins WHERE venue_id IN(previous,destination))<>previous_rows+destination_rows
    OR EXISTS(SELECT FROM app.archive_manifests WHERE range_start<=last_day AND range_end>first_day)
 THEN RAISE EXCEPTION 'Changed, overlapping or archived readings'; END IF;
 UPDATE app.measurements SET venue_id=destination WHERE venue_id=previous;
 GET DIAGNOSTICS moved=ROW_COUNT;
 IF moved<>previous_rows THEN RAISE EXCEPTION 'Concurrent update'; END IF;
 UPDATE app.reading_origins SET venue_id=destination WHERE venue_id=previous;
 DELETE FROM app.hourly WHERE venue_id=previous;
 DELETE FROM app.daily WHERE venue_id=previous;
 PERFORM app.refresh_summaries(first_day,last_day+interval '1 microsecond');
 DELETE FROM app.latest WHERE venue_id=previous;
 UPDATE app.venues SET status='private' WHERE id=previous;
 INSERT INTO app.venue_aliases(previous_id,canonical_id) VALUES(previous,destination);
 UPDATE app.revision SET value=value+1 RETURNING value INTO rev;
 UPDATE app.latest SET revision=rev WHERE venue_id=destination;
 INSERT INTO app.outbox(revision,venue_ids,resync) VALUES(rev,ARRAY[previous,destination],true);
 RETURN moved;
END $$;
