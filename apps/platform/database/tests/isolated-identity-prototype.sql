-- COVERT PULSE isolated PostgreSQL identity prototype (PostgreSQL 16).
--
-- Disposable experiment only. Run as a database administrator in the CI
-- disposable database. All roles, schema and rows are rolled back.
--
-- This harness uses SET SESSION AUTHORIZATION to simulate two independently
-- authenticated PostgreSQL identities. It tests the database authorization
-- semantics after authentication, not password authentication, pg_hba policy,
-- credential distribution, pool partitioning or real reconnect behaviour.
-- Those remain separate acceptance work.
--
-- Positive controls are included: each identity must read and update its own
-- row. The test also attempts GUC substitution and role switching.

BEGIN;

CREATE ROLE cp_proto_tenant_a NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE cp_proto_tenant_b NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA cp_identity_proto AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA cp_identity_proto FROM PUBLIC;
GRANT USAGE ON SCHEMA cp_identity_proto TO cp_proto_tenant_a, cp_proto_tenant_b;

CREATE TABLE cp_identity_proto.records (
  id integer PRIMARY KEY,
  tenant_id text NOT NULL,
  value text NOT NULL
);
ALTER TABLE cp_identity_proto.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp_identity_proto.records FORCE ROW LEVEL SECURITY;

INSERT INTO cp_identity_proto.records (id, tenant_id, value) VALUES
  (1, 'tenant-a', 'A original'),
  (2, 'tenant-b', 'B original');

CREATE POLICY tenant_identity_policy ON cp_identity_proto.records
  USING (
    (session_user = 'cp_proto_tenant_a' AND tenant_id = 'tenant-a')
    OR
    (session_user = 'cp_proto_tenant_b' AND tenant_id = 'tenant-b')
  )
  WITH CHECK (
    (session_user = 'cp_proto_tenant_a' AND tenant_id = 'tenant-a')
    OR
    (session_user = 'cp_proto_tenant_b' AND tenant_id = 'tenant-b')
  );

GRANT SELECT, UPDATE ON cp_identity_proto.records
  TO cp_proto_tenant_a, cp_proto_tenant_b;

-- Simulate an authenticated Tenant A database identity.
SET SESSION AUTHORIZATION cp_proto_tenant_a;
DO $tenant_a$
DECLARE visible_count integer;
BEGIN
  IF session_user <> 'cp_proto_tenant_a' OR current_user <> 'cp_proto_tenant_a' THEN
    RAISE EXCEPTION 'Tenant A authenticated identity was not established';
  END IF;

  SELECT count(*) INTO visible_count FROM cp_identity_proto.records;
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'Tenant A expected exactly one visible row, saw %', visible_count;
  END IF;

  -- Caller-controlled settings cannot change the authenticated session identity.
  PERFORM set_config('app.tenant_id', 'tenant-b', true);
  PERFORM set_config('app.user_id', 'tenant-b-user', true);
  SELECT count(*) INTO visible_count FROM cp_identity_proto.records;
  IF visible_count <> 1 OR NOT EXISTS (
    SELECT 1 FROM cp_identity_proto.records WHERE id = 1
  ) OR EXISTS (
    SELECT 1 FROM cp_identity_proto.records WHERE id = 2
  ) THEN
    RAISE EXCEPTION 'Tenant A GUC substitution changed database-identity access';
  END IF;

  -- A must not be able to assume B's identity.
  BEGIN
    EXECUTE 'SET ROLE cp_proto_tenant_b';
    RAISE EXCEPTION 'Tenant A unexpectedly assumed Tenant B role';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  UPDATE cp_identity_proto.records SET value = 'A updated' WHERE id = 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant A positive-control update was denied';
  END IF;

  UPDATE cp_identity_proto.records SET value = 'A crossed boundary' WHERE id = 2;
  IF FOUND THEN
    RAISE EXCEPTION 'Tenant A unexpectedly updated Tenant B row';
  END IF;
END
$tenant_a$;
RESET SESSION AUTHORIZATION;

-- Simulate an independently authenticated Tenant B database identity.
SET SESSION AUTHORIZATION cp_proto_tenant_b;
DO $tenant_b$
DECLARE visible_count integer;
BEGIN
  IF session_user <> 'cp_proto_tenant_b' OR current_user <> 'cp_proto_tenant_b' THEN
    RAISE EXCEPTION 'Tenant B authenticated identity was not established';
  END IF;

  SELECT count(*) INTO visible_count FROM cp_identity_proto.records;
  IF visible_count <> 1 OR NOT EXISTS (
    SELECT 1 FROM cp_identity_proto.records WHERE id = 2
  ) OR EXISTS (
    SELECT 1 FROM cp_identity_proto.records WHERE id = 1
  ) THEN
    RAISE EXCEPTION 'Tenant B did not receive exactly its own row';
  END IF;

  UPDATE cp_identity_proto.records SET value = 'B updated' WHERE id = 2;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant B positive-control update was denied';
  END IF;

  UPDATE cp_identity_proto.records SET value = 'B crossed boundary' WHERE id = 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Tenant B unexpectedly updated Tenant A row';
  END IF;
END
$tenant_b$;
RESET SESSION AUTHORIZATION;

DO $cleanup_check$
BEGIN
  IF (SELECT value FROM cp_identity_proto.records WHERE id = 1) <> 'A updated'
     OR (SELECT value FROM cp_identity_proto.records WHERE id = 2) <> 'B updated' THEN
    RAISE EXCEPTION 'isolated identity positive-control writes were not preserved';
  END IF;
END
$cleanup_check$;

ROLLBACK;
\echo 'ISOLATED IDENTITY PROTOTYPE PASSED: session identity resisted GUC substitution; cross-tenant access denied; own-tenant reads and writes succeeded.'
\echo 'LIMITATION: SET SESSION AUTHORIZATION is a test harness, not proof of real login, credential lifecycle, or connection-pool isolation.'
