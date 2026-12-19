-- Fix ambiguous column reference "subject" in app.upsert_my_profile caused by
-- RETURNS TABLE(subject uuid, ...) OUT parameter colliding with ON CONFLICT(subject).

CREATE OR REPLACE FUNCTION app.upsert_my_profile(p_username text, p_display_name text)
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
  ON CONFLICT ON CONSTRAINT profiles_pkey DO UPDATE
    SET username = EXCLUDED.username,
        display_name = EXCLUDED.display_name,
        updated_at = now();
  RETURN QUERY SELECT p.subject, p.username, p.display_name FROM app.profiles p WHERE p.subject = sub;
END $$;

REVOKE ALL ON FUNCTION app.upsert_my_profile(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.upsert_my_profile(text, text) TO icaan_api;
