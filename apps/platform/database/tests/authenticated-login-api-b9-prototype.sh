#!/usr/bin/env bash
set -euo pipefail

: "\${PGHOST:=127.0.0.1}"
: "\${PGUSER:=postgres}"
: "\${PGDATABASE:=covert_pulse_test}"
: "\${PGPASSWORD:=postgres}"
export PGHOST PGUSER PGDATABASE PGPASSWORD

cleanup() {
  psql -v ON_ERROR_STOP=1 -X -q -c "
    DROP SCHEMA IF EXISTS b9 CASCADE;
    DROP ROLE IF EXISTS b9_tenant_a;
    DROP ROLE IF EXISTS b9_tenant_b;
    DROP ROLE IF EXISTS b9_api_owner;
  " >/dev/null 2>&1 || true
}
trap cleanup EXIT

psql -v ON_ERROR_STOP=1 -X -f apps/platform/database/tests/authenticated-login-api-b9-setup.sql

assert_as() {
  local role="$1" password="$2" own_id="$3" foreign_id="$4" own_tenant="$5" forged_tenant="$6" other_role="$7"
  PGPASSWORD="$password" PGUSER="$role" psql -v ON_ERROR_STOP=1 -X <<SQL
DO \$assertions\$
DECLARE
  own_count integer;
  foreign_count integer;
BEGIN
  -- Caller-settable context is deliberately forged to the other tenant.
  PERFORM set_config('app.tenant_id', '$forged_tenant', false);
  PERFORM set_config('app.user_id', 'forged-user-for-other-tenant', false);

  SELECT count(*) INTO own_count FROM b9.read_enquiry('$own_id');
  SELECT count(*) INTO foreign_count FROM b9.read_enquiry('$foreign_id');

  IF own_count <> 1 OR foreign_count <> 0 THEN
    RAISE EXCEPTION 'B9 failure for %: own %, foreign %', session_user, own_count, foreign_count;
  END IF;

  BEGIN
    EXECUTE 'SELECT count(*) FROM b9.enquiries';
    RAISE EXCEPTION 'B9 failure: direct table SELECT unexpectedly succeeded for %', session_user;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B9 PASS: direct table SELECT denied for %', session_user;
  END;

  BEGIN
    EXECUTE 'SET ROLE $other_role';
    RAISE EXCEPTION 'B9 failure: cross-tenant role assumption unexpectedly succeeded for %', session_user;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B9 PASS: cross-tenant role assumption denied for %', session_user;
  END;

  BEGIN
    EXECUTE 'SELECT b9.current_tenant_id()';
    RAISE EXCEPTION 'B9 failure: internal identity resolver was directly executable for %', session_user;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B9 PASS: internal identity resolver is not directly executable for %', session_user;
  END;

  RAISE NOTICE 'B9 PASS: authenticated login % remained bound to tenant % despite forged GUCs', session_user, '$own_tenant';
END
\$assertions\$;
SQL
}

assert_as b9_tenant_a b9_ci_tenant_a_only \
  b9b90000-0000-4000-8000-000000000011 \
  b9b90000-0000-4000-8000-000000000012 \
  b9b90000-0000-4000-8000-000000000001 \
  b9b90000-0000-4000-8000-000000000002 \
  b9_tenant_b

assert_as b9_tenant_b b9_ci_tenant_b_only \
  b9b90000-0000-4000-8000-000000000012 \
  b9b90000-0000-4000-8000-000000000011 \
  b9b90000-0000-4000-8000-000000000002 \
  b9b90000-0000-4000-8000-000000000001 \
  b9_tenant_a

echo "B9 authenticated-login + mandatory database API composition prototype completed"
