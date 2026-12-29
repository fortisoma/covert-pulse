#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
tenant_password="$(openssl rand -hex 32)"
output_a="$(mktemp)"
output_b="$(mktemp)"
pid_a=""
pid_b=""

cleanup() {
  for pid in "$pid_a" "$pid_b"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -f "$output_a" "$output_b"
  "${admin_psql[@]}" >/dev/null <<'SQL' || true
DROP SCHEMA IF EXISTS cp_identity_fleet_proto CASCADE;
DROP ROLE IF EXISTS cp_fleet_tenant_a;
SQL
}
trap cleanup EXIT

"${admin_psql[@]}" -v tenant_password="$tenant_password" <<'SQL'
CREATE ROLE cp_fleet_tenant_a LOGIN PASSWORD :'tenant_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA cp_identity_fleet_proto AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA cp_identity_fleet_proto FROM PUBLIC;
GRANT USAGE ON SCHEMA cp_identity_fleet_proto TO cp_fleet_tenant_a;

CREATE TABLE cp_identity_fleet_proto.records (
  id integer PRIMARY KEY,
  tenant_id text NOT NULL,
  value text NOT NULL
);
ALTER TABLE cp_identity_fleet_proto.records ENABLE ROW LEVEL SECURITY;
ALTER TABLE cp_identity_fleet_proto.records FORCE ROW LEVEL SECURITY;
INSERT INTO cp_identity_fleet_proto.records VALUES
  (1, 'tenant-a', 'original-a'),
  (2, 'tenant-a', 'original-b');
CREATE POLICY tenant_identity_policy ON cp_identity_fleet_proto.records
  USING (session_user = 'cp_fleet_tenant_a' AND tenant_id = 'tenant-a')
  WITH CHECK (session_user = 'cp_fleet_tenant_a' AND tenant_id = 'tenant-a');
GRANT SELECT, UPDATE ON cp_identity_fleet_proto.records TO cp_fleet_tenant_a;
SQL

# Two independently authenticated TCP sessions represent two application
# instances/pool connections. Each holds a distinct uncommitted write.
PGPASSWORD="$tenant_password" PGAPPNAME=cp_fleet_probe_a \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U cp_fleet_tenant_a \
  -d "$PGDATABASE" -c "BEGIN; UPDATE cp_identity_fleet_proto.records SET value = 'pending-a' WHERE id = 1; SELECT pg_sleep(60); COMMIT;" \
  >"$output_a" 2>&1 &
pid_a=$!

PGPASSWORD="$tenant_password" PGAPPNAME=cp_fleet_probe_b \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U cp_fleet_tenant_a \
  -d "$PGDATABASE" -c "BEGIN; UPDATE cp_identity_fleet_proto.records SET value = 'pending-b' WHERE id = 2; SELECT pg_sleep(60); COMMIT;" \
  >"$output_b" 2>&1 &
pid_b=$!

observed=""
for attempt in {1..100}; do
  observed="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename = 'cp_fleet_tenant_a' AND application_name IN ('cp_fleet_probe_a', 'cp_fleet_probe_b') AND state = 'active' AND query LIKE '%pg_sleep(60)%';")"
  if [[ "$observed" == "2" ]]; then
    break
  fi
  for pid in "$pid_a" "$pid_b"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      cat "$output_a" "$output_b"
      echo "A fleet revocation probe exited before both backends were observed." >&2
      exit 1
    fi
  done
  sleep 0.1
done

if [[ "$observed" != "2" ]]; then
  cat "$output_a" "$output_b"
  echo "Expected two independently authenticated backends; observed $observed." >&2
  exit 1
fi

# First fence new sessions, then enumerate and terminate every matching
# backend visible in this disposable database. This is a test of PostgreSQL
# mechanics under superuser authority, not a proposed production mechanism.
"${admin_psql[@]}" <<'SQL'
ALTER ROLE cp_fleet_tenant_a NOLOGIN;
SELECT pid, pg_terminate_backend(pid)
FROM pg_stat_activity
WHERE usename = 'cp_fleet_tenant_a'
  AND application_name IN ('cp_fleet_probe_a', 'cp_fleet_probe_b')
  AND pid <> pg_backend_pid();
SQL

for pid in "$pid_a" "$pid_b"; do
  if wait "$pid"; then
    echo "A backend client unexpectedly completed normally after termination." >&2
    exit 1
  fi
done
pid_a=""
pid_b=""

remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename = 'cp_fleet_tenant_a' AND application_name IN ('cp_fleet_probe_a', 'cp_fleet_probe_b');")"
if [[ "$remaining" != "0" ]]; then
  echo "Expected all matching backends to be gone; observed $remaining." >&2
  exit 1
fi

values="$("${admin_psql[@]}" -At -F '|' -c "SELECT id, value FROM cp_identity_fleet_proto.records ORDER BY id;")"
if [[ "$values" != $'1|original-a\n2|original-b' ]]; then
  echo "One or more interrupted transactions were not rolled back: $values" >&2
  exit 1
fi

if PGPASSWORD="$tenant_password" psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U cp_fleet_tenant_a -d "$PGDATABASE" -c "SELECT 1;" \
  >/dev/null 2>&1; then
  echo "A new login unexpectedly succeeded after NOLOGIN." >&2
  exit 1
fi

echo "DISPOSABLE MULTI-BACKEND REVOCATION PROTOTYPE PASSED: two independently authenticated backends were observed, both were terminated, both in-flight transactions rolled back, no matching backend remained, and NOLOGIN denied reconnect."
echo "LIMITATION: this tests a bounded set of directly connected PostgreSQL sessions visible in one database snapshot. It does not prove fleet-wide completeness, races with new sessions, pooler or transaction-pooling invalidation, least-privilege termination, authority-change ordering, or production suitability."
