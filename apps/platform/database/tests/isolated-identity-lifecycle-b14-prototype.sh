#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
role="cp_b14_lifecycle_${suffix}"
app_name="cp_b14_lifecycle_probe_${suffix}"
old_password="$(openssl rand -hex 32)"
new_password="$(openssl rand -hex 32)"
output="$(mktemp)"
client_pid=""

cleanup() {
  if [[ -n "$client_pid" ]] && kill -0 "$client_pid" 2>/dev/null; then
    kill "$client_pid" 2>/dev/null || true
    wait "$client_pid" 2>/dev/null || true
  fi
  rm -f "$output"
  "${admin_psql[@]}" >/dev/null 2>&1 <<SQL || true
DROP ROLE IF EXISTS "$role";
SQL
}
trap cleanup EXIT

# This is an administrative bootstrap/rotation simulation in an isolated CI
# database. It is not a production provisioning or recovery authority design.
"${admin_psql[@]}" -v old_password="$old_password" <<SQL
CREATE ROLE "$role" LOGIN PASSWORD :'old_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
DO \$checks\$
DECLARE r record;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,
         rolreplication, rolbypassrls
    INTO STRICT r FROM pg_roles WHERE rolname = '$role';
  IF NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
     OR r.rolinherit OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'B14 failure: newly provisioned role attributes are unsafe';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
             JOIN pg_roles parent ON parent.oid=m.roleid
             JOIN pg_roles child ON child.oid=m.member
             WHERE child.rolname='$role') THEN
    RAISE EXCEPTION 'B14 failure: new identity unexpectedly has role memberships';
  END IF;
END
\$checks\$;
SQL

# Confirm the initial credential is usable before rotation.
PGPASSWORD="$old_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$role" -d "$PGDATABASE" -c "SELECT 1;" >/dev/null

# Hold a real authenticated backend open. Password rotation alone does not
# terminate this session; NOLOGIN only fences subsequent connection attempts.
PGPASSWORD="$old_password" PGAPPNAME="$app_name" \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$role" -d "$PGDATABASE" \
  -c "SELECT pg_sleep(60);" >"$output" 2>&1 &
client_pid=$!

backend_pid=""
for attempt in {1..100}; do
  backend_pid="$("${admin_psql[@]}" -At -c \
    "SELECT pid FROM pg_stat_activity WHERE usename='$role' AND application_name='$app_name' AND state='active' AND query LIKE '%pg_sleep(60)%' LIMIT 1;")"
  if [[ -n "$backend_pid" ]]; then break; fi
  if ! kill -0 "$client_pid" 2>/dev/null; then
    cat "$output"
    echo "B14 session exited before it could be observed." >&2
    exit 1
  fi
  sleep 0.1
done
if [[ -z "$backend_pid" ]]; then
  cat "$output"
  echo "B14 could not observe the authenticated pre-rotation backend." >&2
  exit 1
fi

# Fence first, terminate the already-authenticated backend, rotate the
# credential, then explicitly reactivate. Each operation is separately tested.
"${admin_psql[@]}" <<SQL
ALTER ROLE "$role" NOLOGIN;
SELECT pg_terminate_backend($backend_pid);
SQL
if wait "$client_pid"; then
  client_pid=""
  echo "B14 failure: pre-rotation session survived termination." >&2
  exit 1
else
  client_pid=""
fi

remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='$role';")"
if [[ "$remaining" != "0" ]]; then
  echo "B14 failure: an old authenticated session remains." >&2
  exit 1
fi

"${admin_psql[@]}" -v new_password="$new_password" <<SQL
ALTER ROLE "$role" PASSWORD :'new_password';
SQL

# Rotation while NOLOGIN must not implicitly re-enable the identity.
if PGPASSWORD="$new_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$role" -d "$PGDATABASE" -c "SELECT 1;" >/dev/null 2>&1; then
  echo "B14 failure: password rotation unexpectedly re-enabled LOGIN." >&2
  exit 1
fi

# Explicit administrative reactivation is a distinct operation.
"${admin_psql[@]}" -c "ALTER ROLE \"$role\" LOGIN;" >/dev/null

if PGPASSWORD="$old_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$role" -d "$PGDATABASE" -c "SELECT 1;" >/dev/null 2>&1; then
  echo "B14 failure: old credential remained valid after rotation." >&2
  exit 1
fi
PGPASSWORD="$new_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$role" -d "$PGDATABASE" -c "SELECT 1;" >/dev/null

echo "B14 PASS: least-privilege synthetic identity provisioned; pre-rotation session fenced and terminated; no old backend remained; rotation did not implicitly reactivate LOGIN; old credential rejected; new credential accepted only after explicit reactivation."
echo "LIMITATION: administrative superuser performs provisioning, rotation, termination and reactivation in disposable CI. This does not prove human identity proofing, dual-control provisioning/recovery, MFA, secrets-vault integration, distributed pooler invalidation, multi-database/fleet revocation, or a production revocation SLA."
