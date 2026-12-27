#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
tenant_password="$(openssl rand -hex 32)"
session_output="$(mktemp)"
session_pid=""

cleanup() {
  if [[ -n "${session_pid:-}" ]] && kill -0 "$session_pid" 2>/dev/null; then
    kill "$session_pid" 2>/dev/null || true
    wait "$session_pid" 2>/dev/null || true
  fi
  rm -f "$session_output"
  "${admin_psql[@]}" >/dev/null <<'SQL' || true
DROP SCHEMA IF EXISTS cp_identity_revoke_proto CASCADE;
DROP ROLE IF EXISTS cp_revoke_tenant_a;
SQL
}
trap cleanup EXIT

"${admin_psql[@]}" -v tenant_password="$tenant_password" <<'SQL'
CREATE ROLE cp_revoke_tenant_a LOGIN PASSWORD :'tenant_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA cp_identity_revoke_proto AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA cp_identity_revoke_proto FROM PUBLIC;
GRANT USAGE ON SCHEMA cp_identity_revoke_proto TO cp_revoke_tenant_a;

CREATE TABLE cp_identity_revoke_proto.records (
  id integer PRIMARY KEY,
  tenant_id text NOT NULL,
  value text NOT NULL
);
ALTER TABLE cp_identity_revoke_proto.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp_identity_revoke_proto.records FORCE ROW LEVEL SECURITY;
INSERT INTO cp_identity_revoke_proto.records VALUES (1, 'tenant-a', 'original');
CREATE POLICY tenant_identity_policy ON cp_identity_revoke_proto.records
  USING (session_user = 'cp_revoke_tenant_a' AND tenant_id = 'tenant-a')
  WITH CHECK (session_user = 'cp_revoke_tenant_a' AND tenant_id = 'tenant-a');
GRANT SELECT, UPDATE ON cp_identity_revoke_proto.records TO cp_revoke_tenant_a;
SQL

# Keep a write uncommitted while the authenticated backend is active. A
# termination must abort the backend and roll back that transaction.
PGPASSWORD="$tenant_password" PGAPPNAME=cp_revocation_probe \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U cp_revoke_tenant_a \
  -d "$PGDATABASE" -c "BEGIN; UPDATE cp_identity_revoke_proto.records SET value = 'uncommitted' WHERE id = 1; SELECT pg_sleep(60); COMMIT;" \
  >"$session_output" 2>&1 &
session_pid=$!

backend_pid=""
for attempt in {1..100}; do
  backend_pid="$("${admin_psql[@]}" -At -c "SELECT pid FROM pg_stat_activity WHERE application_name = 'cp_revocation_probe' AND usename = 'cp_revoke_tenant_a' AND state = 'active' AND query LIKE '%pg_sleep(60)%' LIMIT 1;")"
  if [[ -n "$backend_pid" ]]; then
    break
  fi
  if ! kill -0 "$session_pid" 2>/dev/null; then
    cat "$session_output"
    echo "Authenticated revocation probe exited before its backend could be observed." >&2
    exit 1
  fi
  sleep 0.1
done

if [[ -z "$backend_pid" ]]; then
  cat "$session_output"
  echo "Could not identify the authenticated backend for the revocation probe." >&2
  exit 1
fi

# NOLOGIN fences reconnects; pg_terminate_backend is separately required to
# stop this already-authenticated backend. This uses disposable superuser
# authority and is not evidence of a safe production revocation capability.
"${admin_psql[@]}" <<SQL
ALTER ROLE cp_revoke_tenant_a NOLOGIN;
SELECT pg_terminate_backend($backend_pid);
SQL

if wait "$session_pid"; then
  session_pid=""
  echo "The authenticated backend unexpectedly completed after termination." >&2
  exit 1
else
  session_pid=""
fi

remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'cp_revocation_probe' AND usename = 'cp_revoke_tenant_a';")"
if [[ "$remaining" != "0" ]]; then
  echo "A revocation-probe backend remained after termination." >&2
  exit 1
fi

value="$("${admin_psql[@]}" -At -c "SELECT value FROM cp_identity_revoke_proto.records WHERE id = 1;")"
if [[ "$value" != "original" ]]; then
  echo "The interrupted transaction was not rolled back; observed value: $value" >&2
  exit 1
fi

if PGPASSWORD="$tenant_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U cp_revoke_tenant_a -d "$PGDATABASE" -c "SELECT 1;" \
  >/dev/null 2>&1; then
  echo "A new login unexpectedly succeeded after NOLOGIN." >&2
  exit 1
fi

echo "DISPOSABLE REVOCATION PROTOTYPE PASSED: the observed authenticated backend was terminated, its in-flight transaction rolled back, no matching backend remained, and NOLOGIN denied reconnect."
echo "LIMITATION: this proves one observed backend only. It does not prove complete discovery/fencing of all tenant sessions, pool-held or transaction-pooled connections, races with new connection creation, narrow production termination authority, or revocation ordering across an application fleet."
