#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST must identify the disposable PostgreSQL service}"
: "${PGUSER:?PGUSER must identify the disposable database administrator}"
: "${PGDATABASE:?PGDATABASE must identify the disposable test database}"
: "${PGPASSWORD:?PGPASSWORD must contain the disposable administrator password}"

admin_psql=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
owner="cp_b15_signal_owner_${suffix}"
operator="cp_b15_signal_operator_${suffix}"
target="cp_b15_signal_target_${suffix}"
other="cp_b15_signal_other_${suffix}"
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
DROP SCHEMA IF EXISTS b15 CASCADE;
DROP ROLE IF EXISTS "$operator";
DROP ROLE IF EXISTS "$target";
DROP ROLE IF EXISTS "$other";
DROP ROLE IF EXISTS "$owner";
SQL
}
trap cleanup EXIT

"${admin_psql[@]}" -v target_password="$target_password" -v other_password="$other_password" <<SQL
CREATE ROLE "$owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  INHERIT NOREPLICATION NOBYPASSRLS;
GRANT pg_signal_backend TO "$owner";
CREATE ROLE "$operator" LOGIN PASSWORD 'operator-test-only'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$target" LOGIN PASSWORD :'target_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$other" LOGIN PASSWORD :'other_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA b15 AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA b15 FROM PUBLIC;
CREATE TABLE b15.termination_queue (
  backend_pid integer PRIMARY KEY,
  target_role name NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE b15.termination_queue OWNER TO postgres;
REVOKE ALL ON b15.termination_queue FROM PUBLIC;
GRANT USAGE ON SCHEMA b15 TO "$owner";
GRANT SELECT (backend_pid, target_role), DELETE ON b15.termination_queue TO "$owner";

CREATE FUNCTION b15.terminate_registered_backend(p_backend_pid integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
VOLATILE
SET search_path = pg_catalog, b15
SET row_security = on
AS \$function\$
DECLARE
  registered_role name;
  observed_role name;
  terminated boolean;
BEGIN
  -- Atomically consume the one-shot authorization. DELETE ... RETURNING
  -- needs DELETE plus SELECT on target_role, but no UPDATE privilege.
  -- Any later exception rolls this deletion back with the function statement.
  DELETE FROM b15.termination_queue q
  WHERE q.backend_pid = p_backend_pid
  RETURNING q.target_role INTO registered_role;

  IF registered_role IS NULL THEN
    RAISE EXCEPTION 'B15_UNREGISTERED_BACKEND' USING ERRCODE = '42501';
  END IF;

  SELECT a.usename INTO observed_role
  FROM pg_catalog.pg_stat_activity a
  WHERE a.pid = p_backend_pid;

  IF observed_role IS NULL OR observed_role <> registered_role THEN
    RAISE EXCEPTION 'B15_BACKEND_IDENTITY_MISMATCH' USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.pg_terminate_backend(p_backend_pid, 5000)
    INTO terminated;
  IF NOT COALESCE(terminated, false) THEN
    RAISE EXCEPTION 'B15_BACKEND_TERMINATION_FAILED' USING ERRCODE = '57014';
  END IF;

  RETURN true;
END
\$function\$;

ALTER FUNCTION b15.terminate_registered_backend(integer) OWNER TO "$owner";
REVOKE ALL ON FUNCTION b15.terminate_registered_backend(integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA b15 TO "$operator";
GRANT EXECUTE ON FUNCTION b15.terminate_registered_backend(integer) TO "$operator";
SQL

# The owner is a non-login, non-creator role with only the signal capability
# and the narrow queue-table privileges needed by its SECURITY DEFINER API.
"${admin_psql[@]}" -v owner="$owner" <<SQL
DO \$assert\$
DECLARE r record;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,
         rolreplication, rolbypassrls
    INTO STRICT r FROM pg_roles WHERE rolname = '$owner';
  IF r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
     OR NOT r.rolinherit OR r.rolreplication OR r.rolbypassrls THEN
    RAISE EXCEPTION 'B15 failure: signal owner role attributes are too broad';
  END IF;
  IF NOT pg_has_role('$owner', 'pg_signal_backend', 'MEMBER') THEN
    RAISE EXCEPTION 'B15 failure: signal owner lacks pg_signal_backend membership';
  END IF;
  IF has_table_privilege('$owner', 'b15.termination_queue', 'INSERT')
     OR has_table_privilege('$owner', 'b15.termination_queue', 'UPDATE')
     OR has_table_privilege('$owner', 'b15.termination_queue', 'TRUNCATE') THEN
    RAISE EXCEPTION 'B15 failure: signal owner has unnecessary queue write privileges';
  END IF;
  IF has_table_privilege('$owner', 'b15.termination_queue', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b15.termination_queue', 'backend_pid', 'SELECT')
     OR NOT has_column_privilege('$owner', 'b15.termination_queue', 'target_role', 'SELECT')
     OR has_table_privilege('$owner', 'b15.termination_queue', 'DELETE') IS NOT TRUE THEN
    RAISE EXCEPTION 'B15 failure: signal owner queue privileges are not column-minimal';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
             JOIN pg_roles child ON child.oid=m.member
             WHERE child.rolname='$owner' AND m.roleid <> 'pg_signal_backend'::regrole) THEN
    RAISE EXCEPTION 'B15 failure: signal owner has unexpected role memberships';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_auth_members m
             JOIN pg_roles child ON child.oid=m.member
             WHERE child.rolname='$operator' AND m.roleid <> 0) THEN
    RAISE EXCEPTION 'B15 failure: operator unexpectedly inherits a role';
  END IF;
END
\$assert\$;
SQL

# Start two independently authenticated backends. Only the target PID is
# entered into the trusted termination queue by the disposable administrator.
PGPASSWORD="$target_password" PGAPPNAME=b15_target_probe \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$target" -d "$PGDATABASE" \
  -c "SELECT pg_sleep(60);" >"$target_output" 2>&1 &
target_client=$!
PGPASSWORD="$other_password" PGAPPNAME=b15_other_probe \
  psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$other" -d "$PGDATABASE" \
  -c "SELECT pg_sleep(60);" >"$other_output" 2>&1 &
other_client=$!

target_pid=""
other_pid=""
for attempt in {1..100}; do
  target_pid="$("${admin_psql[@]}" -At -c "SELECT pid FROM pg_stat_activity WHERE usename='$target' AND application_name='b15_target_probe' AND state='active' AND query LIKE '%pg_sleep(60)%' LIMIT 1;")"
  other_pid="$("${admin_psql[@]}" -At -c "SELECT pid FROM pg_stat_activity WHERE usename='$other' AND application_name='b15_other_probe' AND state='active' AND query LIKE '%pg_sleep(60)%' LIMIT 1;")"
  if [[ -n "$target_pid" && -n "$other_pid" ]]; then break; fi
  sleep 0.1
done
if [[ -z "$target_pid" || -z "$other_pid" ]]; then
  cat "$target_output" "$other_output"
  echo "B15 failure: could not observe both independent sessions." >&2
  exit 1
fi

"${admin_psql[@]}" -v target_pid="$target_pid" -v target="$target" <<SQL
INSERT INTO b15.termination_queue(backend_pid, target_role)
VALUES (:'target_pid'::integer, '$target');
SQL

# Direct operator termination is not authorised by pg_signal_backend.
if PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT pg_terminate_backend($other_pid);" >/dev/null 2>&1; then
  echo "B15 failure: operator directly terminated an unregistered backend." >&2
  exit 1
fi

# The SECURITY DEFINER API must reject a PID that is not in its allowlist.
if PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT b15.terminate_registered_backend($other_pid);" >/dev/null 2>&1; then
  echo "B15 failure: API accepted an unregistered backend PID." >&2
  exit 1
fi

# The registered PID is bound to the authenticated role observed in
# pg_stat_activity. Only this session is terminated.
PGPASSWORD=operator-test-only psql -X -v ON_ERROR_STOP=1 \
  -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT b15.terminate_registered_backend($target_pid);" >/dev/null

if wait "$target_client"; then
  target_client=""
  echo "B15 failure: target backend completed normally after termination." >&2
  exit 1
else
  target_client=""
fi
if ! kill -0 "$other_client" 2>/dev/null; then
  cat "$other_output"
  echo "B15 failure: unrelated backend was affected." >&2
  exit 1
fi

# The SECURITY DEFINER owner itself cannot create roles or alter role login
# attributes: CREATEROLE is deliberately absent. Lifecycle fencing remains a
# separate control-plane operation, not silently bundled into this API.
if "${admin_psql[@]}" -c "SET ROLE \"$owner\"; CREATE ROLE b15_should_not_exist;" >/dev/null 2>&1; then
  echo "B15 failure: signal owner unexpectedly created a role." >&2
  exit 1
fi
if "${admin_psql[@]}" -c "SET ROLE \"$owner\"; ALTER ROLE \"$other\" NOLOGIN;" >/dev/null 2>&1; then
  echo "B15 failure: signal owner unexpectedly altered an unrelated role." >&2
  exit 1
fi

# Clean up the unrelated session explicitly as the disposable administrator.
"${admin_psql[@]}" -c "SELECT pg_terminate_backend($other_pid);" >/dev/null
if wait "$other_client"; then
  other_client=""
else
  other_client=""
fi

remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE pid IN ($target_pid, $other_pid);")"
if [[ "$remaining" != "0" ]]; then
  echo "B15 failure: one or more test sessions remain." >&2
  exit 1
fi
queue_remaining="$("${admin_psql[@]}" -At -c "SELECT count(*) FROM b15.termination_queue;")"
if [[ "$queue_remaining" != "0" ]]; then
  echo "B15 failure: consumed termination authorization was not removed." >&2
  exit 1
fi

echo "B15 PASS: isolated NOLOGIN signal owner uses pg_signal_backend without CREATEROLE; operator cannot signal directly; SECURITY DEFINER API rejects unregistered PIDs, verifies registered session identity, terminates only the allowlisted backend, consumes its authorization, and cannot create roles or alter unrelated role attributes."
echo "LIMITATION: a disposable superuser discovers and registers backend PIDs. This does not implement the trusted session-discovery controller, role NOLOGIN fencing, credential rotation, dual-control approval, durable audit, cross-database/fleet coordination, or production revocation SLA. The pg_signal_backend capability is powerful; its NOLOGIN owner and function boundary require independent security review."
