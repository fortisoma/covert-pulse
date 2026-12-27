#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
tenant_a_password="$(openssl rand -hex 32)"
tenant_b_password="$(openssl rand -hex 32)"

cleanup() {
  "${admin_psql[@]}" >/dev/null <<'SQL' || true
DROP SCHEMA IF EXISTS cp_identity_login_proto CASCADE;
DROP ROLE IF EXISTS cp_login_tenant_a;
DROP ROLE IF EXISTS cp_login_tenant_b;
SQL
}
trap cleanup EXIT

# Commit disposable test objects so independently authenticated sessions can
# connect. The EXIT trap removes all objects, including after a failed assertion.
"${admin_psql[@]}" \
  -v tenant_a_password="$tenant_a_password" \
  -v tenant_b_password="$tenant_b_password" <<'SQL'
CREATE ROLE cp_login_tenant_a LOGIN PASSWORD :'tenant_a_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE cp_login_tenant_b LOGIN PASSWORD :'tenant_b_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA cp_identity_login_proto AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA cp_identity_login_proto FROM PUBLIC;
GRANT USAGE ON SCHEMA cp_identity_login_proto TO cp_login_tenant_a, cp_login_tenant_b;

CREATE TABLE cp_identity_login_proto.records (
  id integer PRIMARY KEY,
  tenant_id text NOT NULL,
  value text NOT NULL
);
ALTER TABLE cp_identity_login_proto.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp_identity_login_proto.records FORCE ROW LEVEL SECURITY;

INSERT INTO cp_identity_login_proto.records (id, tenant_id, value) VALUES
  (1, 'tenant-a', 'A original'),
  (2, 'tenant-b', 'B original');

CREATE POLICY tenant_identity_policy ON cp_identity_login_proto.records
  USING (
    (session_user = 'cp_login_tenant_a' AND tenant_id = 'tenant-a')
    OR
    (session_user = 'cp_login_tenant_b' AND tenant_id = 'tenant-b')
  )
  WITH CHECK (
    (session_user = 'cp_login_tenant_a' AND tenant_id = 'tenant-a')
    OR
    (session_user = 'cp_login_tenant_b' AND tenant_id = 'tenant-b')
  );

GRANT SELECT, UPDATE ON cp_identity_login_proto.records
  TO cp_login_tenant_a, cp_login_tenant_b;
SQL

# These are separate TCP connections authenticated with independently
# generated credentials, not SET SESSION AUTHORIZATION simulations.
PGPASSWORD="$tenant_a_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U cp_login_tenant_a -d "$PGDATABASE" \
  -v expected_role=cp_login_tenant_a -v other_role=cp_login_tenant_b \
  -v expected_tenant=tenant-a -v other_tenant=tenant-b \
  -v own_record_id=1 -v other_record_id=2 \
  -f apps/platform/database/tests/isolated-identity-login-check.sql

PGPASSWORD="$tenant_b_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U cp_login_tenant_b -d "$PGDATABASE" \
  -v expected_role=cp_login_tenant_b -v other_role=cp_login_tenant_a \
  -v expected_tenant=tenant-b -v other_tenant=tenant-a \
  -v own_record_id=2 -v other_record_id=1 \
  -f apps/platform/database/tests/isolated-identity-login-check.sql

# Verify both own-tenant writes persisted and no cross-tenant update occurred.
"${admin_psql[@]}" <<'SQL'
DO $final_check$
BEGIN
  IF (SELECT value FROM cp_identity_login_proto.records WHERE id = 1)
       <> 'tenant-a authenticated update'
     OR (SELECT value FROM cp_identity_login_proto.records WHERE id = 2)
       <> 'tenant-b authenticated update' THEN
    RAISE EXCEPTION 'login identity positive-control writes did not persist';
  END IF;
END
$final_check$;
SQL

echo "ISOLATED LOGIN PROTOTYPE PASSED: independent TCP logins, GUC substitution resistance, denied role assumption and cross-tenant access."
echo "LIMITATION: this disposable test does not establish production credential lifecycle, tenant-to-connection routing, pool isolation or revocation propagation."
