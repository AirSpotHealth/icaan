-- Only operators can authorize publisher credentials and public credit labels.
CREATE TABLE app.contribution_keys (
 key_hash text PRIMARY KEY CHECK(length(key_hash)=64),
 org_id uuid NOT NULL REFERENCES app.organizations,
 allow_new_venues boolean NOT NULL DEFAULT false,
 revoked boolean NOT NULL DEFAULT false
);
CREATE TABLE app.contribution_sources (
 org_id uuid NOT NULL REFERENCES app.organizations,
 code text NOT NULL,
 original_source text NOT NULL CHECK(length(original_source) BETWEEN 1 AND 120),
 contributor text NOT NULL CHECK(length(contributor) BETWEEN 1 AND 120),
 method text NOT NULL CHECK(length(method) BETWEEN 1 AND 64),
 license text, permission_reference text NOT NULL CHECK(length(trim(permission_reference))>0),
 PRIMARY KEY(org_id,code)
);
-- Store credit independently of online raw retention. Preview events point to
-- the original AirSpot UUID even when their own venue and event IDs differ.
CREATE TABLE app.reading_origins (
 event_id uuid NOT NULL, device_id uuid NOT NULL, venue_id uuid NOT NULL REFERENCES app.venues,
 org_id uuid NOT NULL, code text NOT NULL, source_record uuid NOT NULL,
 PRIMARY KEY(event_id,device_id,venue_id),
 FOREIGN KEY(org_id,code) REFERENCES app.contribution_sources
);
CREATE INDEX origin_by_venue ON app.reading_origins(venue_id,org_id,code);
CREATE TABLE app.contribution_receipts (
 event_id uuid PRIMARY KEY, org_id uuid NOT NULL, code text NOT NULL,
 fingerprint text NOT NULL, outcome text NOT NULL CHECK(outcome IN ('published','review','skipped')),
 reason text NOT NULL, reviewed_venue uuid REFERENCES app.venues,
 FOREIGN KEY(org_id,code) REFERENCES app.contribution_sources
);
ALTER TABLE app.contribution_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.contribution_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.reading_origins ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.contribution_receipts ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION app.public_credit(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
 SELECT jsonb_strip_nulls(jsonb_build_object('originalSource',s.original_source,'contributor',s.contributor,
    'method',s.method,'license',s.license,
    'venueSources',(SELECT jsonb_agg(DISTINCT c.original_source ORDER BY c.original_source)
      FROM app.reading_origins h JOIN app.contribution_sources c USING(org_id,code)
      WHERE h.venue_id=v.id)))
 FROM app.venues v JOIN app.latest l ON l.venue_id=v.id
 LEFT JOIN app.reading_origins r ON (r.event_id,r.device_id,r.venue_id)=(l.event_id,l.device_id,l.venue_id)
 LEFT JOIN app.contribution_sources s ON (s.org_id,s.code)=(r.org_id,r.code)
 WHERE v.id=target AND v.status='public' AND EXISTS(SELECT FROM app.reading_origins a WHERE a.venue_id=target)
$$;

CREATE FUNCTION app.contribute(secret_hash text, item jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
 owner_id uuid; allow_new boolean; destination uuid; existing app.contribution_receipts%ROWTYPE;
 event uuid := (item->>'id')::uuid; code_id text := item->>'sourceCode';
 stamp timestamptz := (item->>'observedAt')::timestamptz;
 received timestamptz := (item->>'receivedAt')::timestamptz;
 lat float8 := (item->>'latitude')::float8; lng float8 := (item->>'longitude')::float8;
 label text := trim(item->>'name'); category text := item->>'placeType';
 sensor uuid; options uuid[]; strong boolean; rev bigint; created boolean:=false;
 fingerprint_ text := encode(public.digest(item::text,'sha256'),'hex');
 status_ text:='published'; why text:='matched';
BEGIN
 SELECT k.org_id,k.allow_new_venues INTO owner_id,allow_new FROM app.contribution_keys k
 JOIN app.organizations o ON o.id=k.org_id
 JOIN app.contribution_sources s ON s.org_id=k.org_id AND s.code=code_id
 WHERE k.key_hash=secret_hash AND NOT k.revoked AND o.status='approved' FOR SHARE OF k,o,s;
 IF NOT FOUND THEN RETURN 'forbidden'; END IF;
 PERFORM pg_advisory_xact_lock(47130032);
 SELECT * INTO existing FROM app.contribution_receipts WHERE event_id=event FOR UPDATE;
 IF FOUND THEN
   IF existing.org_id<>owner_id OR existing.fingerprint<>fingerprint_ THEN RETURN 'conflict'; END IF;
   IF existing.outcome='published' THEN RETURN 'duplicate'; END IF;
   IF existing.outcome='skipped' OR existing.reviewed_venue IS NULL THEN RETURN existing.outcome; END IF;
   destination:=existing.reviewed_venue;
 ELSIF EXISTS(SELECT FROM app.reading_origins WHERE event_id=event) THEN RETURN 'conflict';
 END IF;
 sensor:=substr(encode(public.digest(owner_id::text||':'||coalesce(item->>'deviceRef',event::text),'sha256'),'hex'),1,32)::uuid;
 IF stamp<now()-app.upload_window() OR stamp>now()+interval '5 minutes' OR received>now()+interval '5 minutes'
    OR EXISTS(SELECT FROM app.archive_manifests WHERE stamp>=range_start AND stamp<range_end) THEN
    status_:='review'; why:='time_window';
 ELSIF EXISTS(SELECT FROM app.event_keys WHERE device_id=sensor AND observed_at>stamp-interval '60 seconds' AND observed_at<stamp+interval '60 seconds') THEN
    status_:='skipped'; why:='frequency';
 ELSIF destination IS NULL THEN
   SELECT array_agg(c.id),bool_and(c.confident) INTO options,strong FROM app.place_candidates(label,'',lat,lng,category) c;
   IF coalesce((item->>'needsReview')::boolean,false) OR length(app.place_text(label))<3 OR
      app.place_text(label) IN ('unknown','location','pinned location','airspot venue','airspot location') THEN
     status_:='review'; why:='check_identity';
   ELSIF cardinality(options)=1 AND strong THEN destination:=options[1];
   ELSIF options IS NOT NULL OR NOT allow_new OR EXISTS(SELECT FROM app.venues v WHERE v.status='public'
       AND public.ST_DWithin(v.location::public.geography,public.ST_SetSRID(public.ST_MakePoint(lng,lat),4326)::public.geography,25)) THEN
     status_:='review'; why:='check_venue';
   ELSE
     INSERT INTO app.venues(org_id,name,location,status,place_type) VALUES(owner_id,label,
       public.ST_SetSRID(public.ST_MakePoint(lng,lat),4326),'public',category) RETURNING id INTO destination;
     created:=true; why:='created';
   END IF;
 END IF;
 IF status_='published' THEN
   PERFORM 1 FROM app.venues v WHERE v.id=destination AND v.status='public' AND v.org_id=owner_id
     AND public.ST_DWithin(v.location::public.geography,public.ST_SetSRID(public.ST_MakePoint(lng,lat),4326)::public.geography,25) FOR SHARE;
   IF NOT FOUND THEN status_:='review'; why:='venue_scope'; END IF;
 END IF;
 INSERT INTO app.contribution_receipts(event_id,org_id,code,fingerprint,outcome,reason)
 VALUES(event,owner_id,code_id,fingerprint_,status_,why) ON CONFLICT(event_id) DO UPDATE SET outcome=excluded.outcome,reason=excluded.reason;
 IF status_<>'published' THEN RETURN status_; END IF;
 INSERT INTO app.event_keys(device_id,event_id,org_id,payload_hash,observed_at) VALUES(sensor,event,owner_id,fingerprint_,stamp);
 INSERT INTO app.reading_origins VALUES(event,sensor,destination,owner_id,code_id,event);
 INSERT INTO app.measurements(org_id,venue_id,device_id,event_id,observed_at,received_at,source,co2,temperature,humidity,pm25,published)
 VALUES(owner_id,destination,sensor,event,stamp,received,code_id,(item->>'co2')::float8,(item->>'temperature')::float8,(item->>'humidity')::float8,(item->>'pm25')::float8,true);
 UPDATE app.revision SET value=value+1 RETURNING value INTO rev;
 INSERT INTO app.latest(venue_id,org_id,device_id,event_id,observed_at,co2,temperature,humidity,pm25,revision)
 VALUES(destination,owner_id,sensor,event,stamp,(item->>'co2')::float8,(item->>'temperature')::float8,(item->>'humidity')::float8,(item->>'pm25')::float8,rev)
 ON CONFLICT(venue_id) DO UPDATE SET device_id=excluded.device_id,event_id=excluded.event_id,observed_at=excluded.observed_at,
 co2=excluded.co2,temperature=excluded.temperature,humidity=excluded.humidity,pm25=excluded.pm25,extra_metrics=excluded.extra_metrics,revision=excluded.revision
 WHERE (excluded.observed_at,excluded.event_id)>(app.latest.observed_at,app.latest.event_id);
 INSERT INTO app.outbox(revision,venue_ids,resync) VALUES(rev,ARRAY[destination],created);
 RETURN status_;
END $$;
REVOKE ALL ON FUNCTION app.public_credit(uuid),app.contribute(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.public_credit(uuid),app.contribute(text,jsonb) TO icaan_api;
