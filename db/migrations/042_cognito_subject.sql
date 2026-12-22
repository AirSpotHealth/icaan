-- Once Cognito has authenticated a verified user, keep the original local
-- account ID for reviewed migrations. A revoked/ambiguous link fails closed.
-- New users receive a stable, issuer-scoped ID, never a role or membership.
CREATE FUNCTION app.cognito_subject(issuer text, sub uuid) RETURNS uuid
LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,app AS $$
 SELECT CASE
   WHEN count(*)=0 THEN
     left(encode(sha256(convert_to(issuer || ':' || sub::text,'UTF8')),'hex'),32)::uuid
   WHEN count(*)=1 AND count(revoked_at)=0 THEN (array_agg(target_subject))[1]
 END
 FROM app.identity_links
 WHERE source_issuer=issuer AND source_subject=sub
 HAVING issuer ~ '^https://cognito-idp[.]ap-southeast-2[.]amazonaws[.]com/ap-southeast-2_[A-Za-z0-9]+$'
$$;
REVOKE ALL ON FUNCTION app.cognito_subject(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cognito_subject(text,uuid) TO icaan_api;
