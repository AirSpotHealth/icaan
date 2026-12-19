-- Operator-reviewed links only; runtime cannot create, enumerate or alter them.
-- Target issuer prevents reusing a link after a provider configuration change.
CREATE TABLE app.identity_links (
 source_issuer text NOT NULL CHECK(length(source_issuer) BETWEEN 1 AND 512),
 source_subject uuid NOT NULL,
 target_issuer text NOT NULL CHECK(length(target_issuer) BETWEEN 1 AND 512),
 target_subject uuid NOT NULL,
 decision_reference text NOT NULL CHECK(length(trim(decision_reference)) BETWEEN 1 AND 1000),
 created_at timestamptz NOT NULL DEFAULT now(),
 revoked_at timestamptz,
 PRIMARY KEY(source_issuer,source_subject,target_issuer),
 CHECK(source_issuer<>target_issuer)
);
ALTER TABLE app.identity_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.identity_links FROM PUBLIC,icaan_api;
CREATE FUNCTION app.resolve_legacy_identity(issuer text,sub uuid,target text)
 RETURNS TABLE(subject uuid) LANGUAGE sql STABLE SECURITY DEFINER
 SET search_path=pg_catalog,app AS $$
 SELECT target_subject FROM app.identity_links
 WHERE source_issuer=issuer AND source_subject=sub AND target_issuer=target AND revoked_at IS NULL
$$;
REVOKE ALL ON FUNCTION app.resolve_legacy_identity(text,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_legacy_identity(text,uuid,text) TO icaan_api;
