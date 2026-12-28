#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
owner="cp_b16_signal_owner_${suffix}"
verifier="cp_b16_identity_verifier_${suffix}"
operator="cp_b16_signal_operator_${suffix}"
target="cp_b16_signal_target_${suffix}"
other="cp_b16_signal_other_${suffix}"
target_password="$(openssl rand -hex 32)"
other_password="$(openssl rand -hex 32)"
target_output="$(mktemp)"
other_output="$(mktemp)"
target_client=""
other_client=""

cleanup() {
  for pid in "$target_client" "$other_client"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  rm -f "$target_output" "$other_output"
  "${admin_psql[@]}" >/dev/null 2>&1 <<SQL || true
DROP SCHEMA IF EXISTS b16 CASCADE;
DROP ROLE IF EXISTS "$operator";
DROP ROLE IF EXISTS "$target";
DROP ROLE IF EXISTS "$other";
DROP ROLE IF EXISTS "$owner";
DROP ROLE IF EXISTS "$verifier";
SQL
}
trap cleanup EXIT

"${admin_psql[@]}" -v target_password="$target_password" -v other_password="$other_password" <<SQL
CREATE ROLE "$owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  INHERIT NOREPLICATION NOBYPASSRLS;
GRANT pg_signal_backend TO "$owner";
CREATE ROLE "$verifier" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  INHERIT NOREPLICATION NOBYPASSRLS;
GRANT pg_read_all_stats TO "$verifier";
CREATE ROLE "$operator" LOGIN PASSWORD 'operator-test-only'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$target" LOGIN PASSWORD :'target_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$other" LOGIN PASSWORD :'other_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA b16 AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA b16 FROM PUBLIC;
CREATE TABLE b16.termination_queue (
  backend_pid integer PRIMARY KEY,
  backend_start timestamptz NOT NULL,
  target_role name NOT NULL,
  target_datid oid NOT NULL,
  target_database name NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE b16.termination_queue OWNER TO postgres;
REVOKE ALL ON b16.termination_queue FROM PUBLIC;
GRANT USAGE ON SCHEMA b16 TO "$owner";
GRANT SELECT (backend_pid, backend_start, target_role, target_datid, target_database),
      DELETE ON b16.termination_queue TO "$owner";
GRANT USAGE, CREATE ON SCHEMA b16 TO "$verifier";

-- Isolate broad statistics visibility in a NOLOGIN role that has no signal
-- capability. Only the signal-function owner can call this boolean verifier.
CREATE FUNCTION b16.backend_identity_matches(
  p_backend_pid integer, p_backend_start timestamptz, p_target_role name,
  p_target_datid oid, p_target_database name
) RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = pg_catalog
AS \$function\$
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_stat_activity a
    WHERE a.pid = p_backend_pid
      AND a.backend_start IS NOT DISTINCT FROM p_backend_start
      AND a.usename IS NOT DISTINCT FROM p_target_role
      AND a.datid IS NOT DISTINCT FROM p_target_datid
      AND a.datname IS NOT DISTINCT FROM p_target_database
  );
\\$function\\$;
ALTER FUNCTION b16.backend_identity_matches(integer,timestamptz,name,oid,name)
  OWNER TO "$verifier";
REVOKE CREATE ON SCHEMA b16 FROM "$verifier";
REVOKE ALL ON FUNCTION b16.backend_identity_matches(integer,timestamptz,name,oid,name) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b16.backend_identity_matches(integer,timestamptz,name,oid,name) TO "$owner";

CREATE FUNCTION b16.terminate_registered_backend(p_backend_pid integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = pg_catalog, b16
SET row_security = on
AS \$function\$
DECLARE
  registered_start timestamptz;
  registered_role name;
  registered_datid oid;
  registered_database name;
  identity_matches boolean;
  terminated boolean;
BEGIN
  -- Consume atomically. Any identity mismatch raises inside this statement,
  -- rolling the DELETE back so a valid authorization is not lost.
  DELETE FROM b16.termination_queue q
  WHERE q.backend_pid = p_backend_pid
  RETURNING q.backend_start, q.target_role, q.target_datid, q.target_database
    INTO registered_start, registered_role, registered_datid, registered_database;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'B16_UNREGISTERED_BACKEND' USING ERRCODE = '42501';
  END IF;

  -- The verifier owns pg_read_all_stats, but has no signalling privilege.
  -- It returns only a tuple-match boolean and is executable only by this
  -- NOLOGIN signal owner, not by the application operator.
  SELECT b16.backend_identity_matches(
    p_backend_pid, registered_start, registered_role,
    registered_datid, registered_database
  ) INTO identity_matches;

  IF NOT COALESCE(identity_matches, false) THEN
    RAISE EXCEPTION 'B16_BACKEND_INCARNATION_OR_IDENTITY_MISMATCH'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.pg_terminate_backend(p_backend_pid, 5000)
    INTO terminated;
  IF NOT COALESCE(terminated, false) THEN
    RAISE EXCEPTION 'B16_BACKEND_TERMINATION_FAILED' USING ERRCODE = '57014';
  END IF;

  RETURN true;
END
\$function\$;

ALTER FUNCTION b16.terminate_registered_backend(integer) OWNER TO "$owner";
REVOKE ALL ON FUNCTION b16.terminate_registered_backend(integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA b16 TO "$operator";
GRANT EXECUTE ON FUNCTION b16.terminate_registered_backend(integer) TO "$operator";
SQL

# Verify the signal owner has no broad statistics-reading role and only the
# exact queue columns needed for matching and atomic claim.
"${admin_psql[@]}" <<SQL
DO \$assert\$
DECLARE r record;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,
         rolreplication, rolbypassrls
    INTO STRICT r FROM pg_roles WHERE rolname = '$owner';
  IF r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
     OR NOT r.rolinherit OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'B16 failure: signal owner role attributes are too broad';
  END IF;
  IF NOT pg_has_role('$owner', 'pg_signal_backend', 'MEMBER') THEN
    RAISE EXCEPTION 'B16 failure: signal owner lacks pg_signal_backend membership';
  END IF;
  IF pg_has_role('$owner', 'pg_read_all_stats', 'MEMBER')
     OR pg_has_role('$owner', 'pg_monitor', 'MEMBER') THEN
    RAISE EXCEPTION 'B16 failure: signal owner has broad statistics privileges';
  END IF;
  IF has_table_privilege('$owner', 'b16.termination_queue', 'SELECT')
     OR has_table_privilege('$owner', 'b16.termination_queue', 'INSERT')
     OR has_table_privilege('$owner', 'b16.termination_queue', 'UPDATE')
     OR has_table_privilege('$owner', 'b16.termination_queue', 'TRUNCATE')
     OR NOT has_table_privilege('$owner', 'b16.termination_queue', 'DELETE') THEN
    RAISE EXCEPTION 'B16 failure: signal owner queue privileges are too broad or incomplete';
  END IF;
  IF NOT has_column_privilege('$owner', 'b16.termination_queue', 'backend_pid', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b16.termination_queue', 'backend_start', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b16.termination_queue', 'target_role', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b16.termination_queue', 'target_datid', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b16.termination_queue', 'target_database', 'SELECT') THEN
    RAISE EXCEPTION 'B16 failure: exact queue-column SELECT grants are incomplete';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
             JOIN pg_roles child ON child.oid=m.member
             WHERE child.rolname='$owner' AND m.roleid <> 'pg_signal_backend'::regrole) THEN
    RAISE EXCEPTION 'B16 failure: signal owner has unexpected role memberships';
  END IF;
  IF NOT pg_has_role('$verifier', 'pg_read_all_stats', 'MEMBER')
     OR pg_has_role('$verifier', 'pg_signal_backend', 'MEMBER')
     OR pg_has_role('$verifier', 'pg_monitor', 'MEMBER') THEN
    RAISE EXCEPTION 'B16 failure: verifier role capabilities are incorrect';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
             JOIN pg_roles child ON child.oid=m.member
             WHERE child.rolname='$verifier' AND m.roleid <> 'pg_read_all_stats'::regrole) THEN
    RAISE EXCEPTION 'B16 failure: verifier has unexpected role memberships';
  END IF;
  IF has_function_privilege('$operator',
       'b16.backend_identity_matches(integer,timestamp with time zone,name,oid,name)', 'EXECUTE') THEN
    RAISE EXCEPTION 'B16 failure: operator can call identity verifier directly';
  END IF;
END
\$assert\$;
SQL

PGPASSWORD="$target_password" PGAPPNAME=b16_target_probe \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$target" -d "$PGDATABASE" \
  -c "SELECT pg_sleep(90);" >"$target_output" 2>&1 &
target_client=$!
PGPASSWORD="$other_password" PGAPPNAME=b16_other_probe \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$other" -d "$PGDATABASE" \
  -c "SELECT pg_sleep(90);" >"$other_output" 2>&1 &
other_client=$!

target_pid=""
other_pid=""
target_backend_start=""
target_datid=""
target_database=""
for attempt in {1..100}; do
  target_identity="$("${admin_psql[@]}" -At -F '|' -c "SELECT pid, backend_start, datid, datname FROM pg_stat_activity WHERE usename='$target' AND application_name='b16_target_probe' AND state='active' AND query LIKE '%pg_sleep(90)%' LIMIT 1;")"
  other_pid="$("${admin_psql[@]}" -At -c "SELECT pid FROM pg_stat_activity WHERE usename='$other' AND application_name='b16_other_probe' AND state='active' AND query LIKE '%pg_sleep(90)%' LIMIT 1;")"
  if [[ -n "$target_identity" && -n "$other_pid" ]]; then
    IFS='|' read -r target_pid target_backend_start target_datid target_database <<< "$target_identity"
    break
  fi
  sleep 0.1
done
if [[ -z "$target_pid" || -z "$other_pid" || -z "$target_backend_start" || -z "$target_datid" || -z "$target_database" ]]; then
  cat "$target_output" "$other_output"
  echo "B16 failure: could not observe complete identities for both sessions." >&2
  exit 1
fi

# The statistics verifier must not inherit the separate signalling capability.
if "${admin_psql[@]}" -c "SET ROLE \"$verifier\"; SELECT pg_terminate_backend($other_pid);" >/dev/null 2>&1; then
  echo "B16 failure: identity verifier unexpectedly terminated a backend." >&2
  exit 1
fi

"${admin_psql[@]}" -v target_pid="$target_pid" -v target_backend_start="$target_backend_start" \
  -v target_datid="$target_datid" -v target_database="$target_database" <<SQL
INSERT INTO b16.termination_queue(backend_pid, backend_start, target_role, target_datid, target_database)
VALUES (:'target_pid'::integer, :'target_backend_start'::timestamptz, '$target',
        :'target_datid'::oid, :'target_database');
SQL

# A stale backend_start must fail closed, leave the live session untouched,
# and preserve the queue row because the function statement rolls back.
"${admin_psql[@]}" -v target_pid="$target_pid" <<SQL
UPDATE b16.termination_queue
SET backend_start = backend_start + interval '1 second'
WHERE backend_pid = :'target_pid'::integer;
SQL
if PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT b16.terminate_registered_backend($target_pid);" >/dev/null 2>&1; then
  echo "B16 failure: stale backend incarnation was accepted." >&2
  exit 1
fi
queue_after_stale="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM b16.termination_queue WHERE backend_pid=$target_pid;")"
target_alive="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE pid=$target_pid AND usename='$target';")"
if [[ "$queue_after_stale" != "1" || "$target_alive" != "1" ]]; then
  echo "B16 failure: stale identity rejection consumed authorization or affected target." >&2
  exit 1
fi

# Restore the exact observed backend incarnation, then prove the authorised
# tuple terminates only that backend.
"${admin_psql[@]}" -v target_pid="$target_pid" -v target_backend_start="$target_backend_start" <<SQL
UPDATE b16.termination_queue
SET backend_start = :'target_backend_start'::timestamptz
WHERE backend_pid = :'target_pid'::integer;
SQL

if PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT b16.terminate_registered_backend($target_pid);" >/dev/null; then
  :
else
  echo "B16 failure: matching registered backend was not terminated." >&2
  exit 1
fi

if wait "$target_client"; then
  target_client=""
  echo "B16 failure: target backend completed normally after termination." >&2
  exit 1
else
  target_client=""
fi
if ! kill -0 "$other_client" 2>/dev/null; then
  cat "$other_output"
  echo "B16 failure: unrelated backend was affected." >&2
  exit 1
fi

if PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT b16.terminate_registered_backend($target_pid);" >/dev/null 2>&1; then
  echo "B16 failure: consumed authorization was replayed." >&2
  exit 1
fi

"${admin_psql[@]}" -c "SELECT pg_terminate_backend($other_pid);" >/dev/null
wait "$other_client" || true
other_client=""

remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE pid IN ($target_pid, $other_pid);")"
queue_remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM b16.termination_queue;")"
if [[ "$remaining" != "0" || "$queue_remaining" != "0" ]]; then
  echo "B16 failure: test sessions or termination authorisations remain." >&2
  exit 1
fi

echo "B16 PASS: termination authorisation is bound to PID, backend_start, authenticated role, database OID and database name; stale incarnation is rejected without consuming the queue entry; exact match terminates only its target; replay is rejected; signal owner has no broad statistics-reading role and retains column-minimal queue access."
echo "LIMITATION: a disposable superuser discovers and registers the tuple. This does not implement a trusted production discovery/registration controller, role NOLOGIN fencing, credential rotation, dual-control approval, durable audit, cross-database/fleet coordination, pooler invalidation, or a production revocation SLA. The pg_signal_backend capability remains powerful and requires independent review."
