-- Usernames/profiles, verified organization registration with reviewer approval,
-- and private EXIF-stripped photo attachments on reading submissions.

CREATE TABLE app.profiles (
  subject uuid PRIMARY KEY,
  username text UNIQUE NOT NULL CHECK(length(username) BETWEEN 2 AND 40 AND username ~ '^[a-zA-Z0-9._-]+$'),
  display_name text NOT NULL DEFAULT '' CHECK(length(display_name) <= 80),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profile_owner ON app.profiles TO icaan_api
  USING(subject = nullif(current_setting('app.subject', true), '')::uuid)
  WITH CHECK(subject = nullif(current_setting('app.subject', true), '')::uuid);
REVOKE ALL ON TABLE app.profiles FROM PUBLIC, icaan_api;

CREATE FUNCTION app.upsert_my_profile(p_username text, p_display_name text)
RETURNS TABLE(subject uuid, username text, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  clean_user text := btrim(coalesce(p_username, ''));
  clean_name text := btrim(coalesce(p_display_name, ''));
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF length(clean_user) < 2 OR length(clean_user) > 40 OR clean_user !~ '^[a-zA-Z0-9._-]+$' THEN
    RAISE EXCEPTION 'Username must be 2-40 characters (letters, numbers, ., _, -)' USING ERRCODE='22023';
  END IF;
  IF length(clean_name) > 80 THEN
    RAISE EXCEPTION 'Display name too long' USING ERRCODE='22023';
  END IF;
  INSERT INTO app.profiles(subject, username, display_name, updated_at)
  VALUES(sub, clean_user, clean_name, now())
  ON CONFLICT(subject) DO UPDATE
    SET username = EXCLUDED.username,
        display_name = EXCLUDED.display_name,
        updated_at = now();
  RETURN QUERY SELECT p.subject, p.username, p.display_name FROM app.profiles p WHERE p.subject = sub;
END $$;

CREATE FUNCTION app.get_my_profile()
RETURNS TABLE(subject uuid, username text, display_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT p.subject, p.username, p.display_name FROM app.profiles p WHERE p.subject = sub;
END $$;

-- Verified organization registration & reviewer approval workflow.
ALTER TABLE app.organizations
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'community'
    CHECK(category IN ('university','school','library','government','manufacturer','venue','community','other')),
  ADD COLUMN IF NOT EXISTS website text NOT NULL DEFAULT '' CHECK(length(website) <= 240),
  ADD COLUMN IF NOT EXISTS region text NOT NULL DEFAULT '' CHECK(length(region) <= 120),
  ADD COLUMN IF NOT EXISTS contact_email text NOT NULL DEFAULT '' CHECK(length(contact_email) <= 160),
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '' CHECK(length(description) <= 1000),
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved'
    CHECK(status IN ('pending','approved','rejected')),
  ADD COLUMN IF NOT EXISTS review_note text NOT NULL DEFAULT '' CHECK(length(review_note) <= 500),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION app.register_organization(
  org_name text,
  org_category text,
  org_website text,
  org_region text,
  org_contact_email text,
  org_description text
) RETURNS TABLE(id uuid, name text, role text, status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(org_name, ''));
  cat text := coalesce(nullif(btrim(org_category), ''), 'community');
  new_id uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF length(trimmed) < 2 OR length(trimmed) > 120 THEN
    RAISE EXCEPTION 'Organization name must be 2-120 characters' USING ERRCODE='22023';
  END IF;
  INSERT INTO app.organizations(name, category, website, region, contact_email, description, status)
  VALUES(
    trimmed,
    cat,
    btrim(coalesce(org_website, '')),
    btrim(coalesce(org_region, '')),
    btrim(coalesce(org_contact_email, '')),
    btrim(coalesce(org_description, '')),
    'pending'
  ) RETURNING app.organizations.id INTO new_id;
  INSERT INTO app.identities(subject, org_id, role) VALUES(sub, new_id, 'owner');
  RETURN QUERY SELECT new_id, trimmed, 'owner'::text, 'pending'::text;
END $$;

CREATE OR REPLACE FUNCTION app.list_my_organizations()
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
    'id', o.id,
    'name', o.name,
    'role', i.role,
    'category', o.category,
    'website', o.website,
    'region', o.region,
    'contactEmail', o.contact_email,
    'description', o.description,
    'status', o.status,
    'reviewNote', o.review_note,
    'devices', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', d.id,
        'label', d.label,
        'revoked', d.revoked,
        'autoPublish', d.auto_publish,
        'createdAt', d.created_at
      ) ORDER BY d.created_at DESC, d.id)
      FROM app.devices d WHERE d.org_id = o.id
    ), '[]'::jsonb),
    'handoffKeys', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'kid', k.kid,
        'label', k.label,
        'algorithm', k.algorithm,
        'revoked', k.revoked,
        'autoPublish', k.auto_publish,
        'createdAt', k.created_at
      ) ORDER BY k.created_at DESC, k.kid)
      FROM app.handoff_keys k WHERE k.org_id = o.id
    ), '[]'::jsonb)
  )
  FROM app.identities i
  JOIN app.organizations o ON o.id = i.org_id
  WHERE i.subject = sub
  ORDER BY o.created_at DESC, o.name;
END $$;

CREATE OR REPLACE FUNCTION app.create_org_device(target_org uuid, device_label text, new_key_hash text)
RETURNS TABLE(id uuid, org_id uuid, label text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(device_label, ''));
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    JOIN app.organizations o ON o.id = i.org_id
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor') AND o.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'Approved organization owner or editor required' USING ERRCODE='42501';
  END IF;
  IF length(trimmed) > 120 THEN
    RAISE EXCEPTION 'Device label too long' USING ERRCODE='22023';
  END IF;
  RETURN QUERY
  INSERT INTO app.devices(org_id, label, key_hash, revoked, auto_publish)
  VALUES(target_org, trimmed, new_key_hash, false, false)
  RETURNING app.devices.id, app.devices.org_id, app.devices.label, app.devices.created_at;
END $$;

CREATE OR REPLACE FUNCTION app.create_org_handoff_key(target_org uuid, key_kid text, key_label text, new_secret_b64 text)
RETURNS TABLE(kid text, org_id uuid, label text, algorithm text, created_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
  trimmed text := btrim(coalesce(key_label, ''));
BEGIN
  IF sub IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.identities i
    JOIN app.organizations o ON o.id = i.org_id
    WHERE i.subject = sub AND i.org_id = target_org AND i.role IN ('owner', 'editor') AND o.status = 'approved'
  ) THEN
    RAISE EXCEPTION 'Approved organization owner or editor required' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  INSERT INTO app.handoff_keys(kid, org_id, label, secret_b64, algorithm, revoked)
  VALUES(key_kid, target_org, trimmed, new_secret_b64, 'aes-256-gcm', false)
  RETURNING app.handoff_keys.kid, app.handoff_keys.org_id, app.handoff_keys.label, app.handoff_keys.algorithm, app.handoff_keys.created_at;
END $$;

CREATE FUNCTION app.pending_organizations()
RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
  IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT jsonb_build_object(
    'id', o.id,
    'name', o.name,
    'category', o.category,
    'website', o.website,
    'region', o.region,
    'contactEmail', o.contact_email,
    'description', o.description,
    'status', o.status,
    'createdAt', o.created_at,
    'ownerUsername', (
      SELECT p.username FROM app.identities i
      JOIN app.profiles p ON p.subject = i.subject
      WHERE i.org_id = o.id AND i.role = 'owner'
      LIMIT 1
    )
  )
  FROM app.organizations o
  WHERE o.status = 'pending'
  ORDER BY o.created_at, o.id
  LIMIT 100;
END $$;

CREATE FUNCTION app.review_organization(target_org uuid, decision text, note text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  changed integer;
BEGIN
  IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
  IF decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decision must be approved or rejected' USING ERRCODE='22023';
  END IF;
  UPDATE app.organizations
  SET status = decision,
      review_note = btrim(coalesce(note, '')),
      reviewed_at = now()
  WHERE id = target_org AND status = 'pending';
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed > 0;
END $$;

-- Private EXIF-stripped photo attachments on reading submissions (<= 512 KB).
CREATE TABLE app.submission_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL,
  subject uuid NOT NULL,
  content_type text NOT NULL CHECK(content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  data bytea NOT NULL CHECK(octet_length(data) BETWEEN 1 AND 524288),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(subject, submission_id) REFERENCES app.submissions(subject, id) ON DELETE CASCADE
);
CREATE INDEX submission_photos_submission_idx ON app.submission_photos(subject, submission_id);
ALTER TABLE app.submission_photos ENABLE ROW LEVEL SECURITY;
CREATE POLICY photo_owner ON app.submission_photos TO icaan_api
  USING(subject = nullif(current_setting('app.subject', true), '')::uuid);
REVOKE ALL ON TABLE app.submission_photos FROM PUBLIC, icaan_api;

CREATE FUNCTION app.attach_submission_photo(
  p_submission_id uuid,
  p_subject uuid,
  p_content_type text,
  p_data bytea
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  new_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.submissions s WHERE s.subject = p_subject AND s.id = p_submission_id) THEN
    RAISE EXCEPTION 'Submission not found' USING ERRCODE='22023';
  END IF;
  INSERT INTO app.submission_photos(submission_id, subject, content_type, data)
  VALUES(p_submission_id, p_subject, p_content_type, p_data)
  RETURNING id INTO new_id;
  RETURN new_id;
END $$;

CREATE FUNCTION app.get_submission_photo(p_photo_id uuid)
RETURNS TABLE(content_type text, data bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
DECLARE
  sub uuid := nullif(current_setting('app.subject', true), '')::uuid;
BEGIN
  IF sub IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  SELECT sp.content_type, sp.data
  FROM app.submission_photos sp
  WHERE sp.id = p_photo_id
    AND (sp.subject = sub OR app.is_reviewer());
END $$;

-- Surface username + photoId in reviewer inbox.
CREATE OR REPLACE FUNCTION app.review_queue_page(after_at timestamptz,after_subject uuid,after_id uuid,page_size integer)
RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 IF page_size IS NULL OR page_size<1 OR page_size>101 OR
    (num_nonnulls(after_at,after_subject,after_id) NOT IN (0,3)) THEN
  RAISE EXCEPTION 'Invalid review page' USING ERRCODE='22023';
 END IF;
 RETURN QUERY SELECT jsonb_build_object(
   'revisesId',s.revises_id,
   'priorReviewNote',prior.review_note,
   'venueId',s.existing_venue,
   'id',s.id,
   'subject',s.subject,
   'name',s.name,
   'address',s.address,
   'latitude',s.latitude,
   'longitude',s.longitude,
   'co2',s.co2,
   'temperature',s.temperature,
   'humidity',s.humidity,
   'pm25',s.pm25,
   'observedAt',s.observed_at,
   'instrument',s.instrument,
   'notes',s.notes,
   'status',s.status,
   'createdAt',s.created_at,
   'isAnonymous',s.is_anonymous,
   'deviceVerified',s.device_verified,
   'handoffOrgName',ho.name,
   'handoffDeviceId',nullif(s.handoff_device_id,''),
   'submitterUsername',pr.username,
   'photoId',(SELECT sp.id FROM app.submission_photos sp WHERE sp.subject=s.subject AND sp.submission_id=s.id ORDER BY sp.created_at DESC LIMIT 1)
 )
 FROM app.submissions s
 LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id
 LEFT JOIN app.organizations ho ON ho.id=s.handoff_org_id
 LEFT JOIN app.profiles pr ON pr.subject=s.subject
 WHERE s.status='pending'
 AND (after_at IS NULL OR (s.created_at,s.subject,s.id)>(after_at,after_subject,after_id))
 ORDER BY s.created_at,s.subject,s.id LIMIT page_size;
END $$;

CREATE OR REPLACE FUNCTION app.review_queue() RETURNS SETOF jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,app AS $$
BEGIN
 IF NOT app.is_reviewer() THEN RAISE EXCEPTION 'Reviewer required' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT jsonb_build_object(
   'revisesId',s.revises_id,
   'priorReviewNote',prior.review_note,
   'venueId',s.existing_venue,
   'id',s.id,
   'subject',s.subject,
   'name',s.name,
   'address',s.address,
   'latitude',s.latitude,
   'longitude',s.longitude,
   'co2',s.co2,
   'temperature',s.temperature,
   'humidity',s.humidity,
   'pm25',s.pm25,
   'observedAt',s.observed_at,
   'instrument',s.instrument,
   'notes',s.notes,
   'status',s.status,
   'createdAt',s.created_at,
   'isAnonymous',s.is_anonymous,
   'deviceVerified',s.device_verified,
   'handoffOrgName',ho.name,
   'handoffDeviceId',nullif(s.handoff_device_id,''),
   'submitterUsername',pr.username,
   'photoId',(SELECT sp.id FROM app.submission_photos sp WHERE sp.subject=s.subject AND sp.submission_id=s.id ORDER BY sp.created_at DESC LIMIT 1)
 )
 FROM app.submissions s
 LEFT JOIN app.submissions prior ON prior.subject=s.subject AND prior.id=s.revises_id
 LEFT JOIN app.organizations ho ON ho.id=s.handoff_org_id
 LEFT JOIN app.profiles pr ON pr.subject=s.subject
 WHERE s.status='pending' ORDER BY s.created_at,s.id LIMIT 100;
END $$;

REVOKE ALL ON FUNCTION
  app.upsert_my_profile(text, text),
  app.get_my_profile(),
  app.register_organization(text, text, text, text, text, text),
  app.pending_organizations(),
  app.review_organization(uuid, text, text),
  app.attach_submission_photo(uuid, uuid, text, bytea),
  app.get_submission_photo(uuid)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.upsert_my_profile(text, text),
  app.get_my_profile(),
  app.register_organization(text, text, text, text, text, text),
  app.pending_organizations(),
  app.review_organization(uuid, text, text),
  app.attach_submission_photo(uuid, uuid, text, bytea),
  app.get_submission_photo(uuid)
TO icaan_api;
