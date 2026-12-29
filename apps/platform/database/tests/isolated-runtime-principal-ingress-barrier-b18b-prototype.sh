#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST required}"
: "${PGUSER:?PGUSER required}"
: "${PGDATABASE:?PGDATABASE required}"
: "${PGPASSWORD:?PGPASSWORD required}"

admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
target="b18b_runtime_$suffix"
proof_schema="b18b_proof_$suffix"
target_pw="$(openssl rand -hex 24)"
app_name="b18b_connector_$suffix"
barrier_dir="$(mktemp -d)"
closed="$barrier_dir/ingress.closed"
ack="$barrier_dir/connector.ack"
attempts="$barrier_dir/rejected-ingress-requests"
connector_pid=""

cleanup() {
  if [[ -n "$connector_pid" ]] && kill -0 "$connector_pid" 2>/dev/null; then
    kill "$connector_pid" 2>/dev/null || true
    wait "$connector_pid" 2>/dev/null || true
  fi
  rm -rf "$barrier_dir"
  "${admin[@]}" -c "DROP SCHEMA IF EXISTS $proof_schema CASCADE" >/dev/null 2>&1 || true
  "${admin[@]}" -c "DROP ROLE IF EXISTS \"$target\"" >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${admin[@]}" -v target_pw="$target_pw" <<SQL
CREATE ROLE "$target" LOGIN PASSWORD :'target_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
SQL

# One synthetic connector repeatedly requests short-lived sessions.
# Its local ingress controller rejects connection-creation requests independently
# of the PostgreSQL NOLOGIN fence; this is not an external TCP reconnect test.
cat >"$barrier_dir/connector.sh" <<'CONNECTOR'
#!/usr/bin/env bash
set -euo pipefail
while true; do
  if [[ -e "$B18B_BARRIER_CLOSED" ]]; then
    if [[ -n "${child:-}" ]] && kill -0 "$child" 2>/dev/null; then
      wait "$child" 2>/dev/null || true
    fi
    child=""
    n=0
    [[ -f "$B18B_ATTEMPTS" ]] && n="$(cat "$B18B_ATTEMPTS")"
    printf '%s\n' "$((n + 1))" >"$B18B_ATTEMPTS"
    printf '%s\n' "quiesced" >"$B18B_ACK"
    sleep 0.05
    continue
  fi
  PGPASSWORD="$PGPASSWORD" PGAPPNAME="$B18B_APP" psql -X -h "$PGHOST" -U "$PGUSER_TARGET" -d "$PGDATABASE" -c "SELECT pg_sleep(0.15)" >/dev/null 2>&1 &
  child=$!
  wait "$child" 2>/dev/null || true
  child=""
done
CONNECTOR
chmod +x "$barrier_dir/connector.sh"

B18B_BARRIER_CLOSED="$closed" B18B_ACK="$ack" B18B_ATTEMPTS="$attempts" \
B18B_APP="$app_name" PGPASSWORD="$target_pw" PGHOST="$PGHOST" \
PGUSER_TARGET="$target" PGDATABASE="$PGDATABASE" \
"$barrier_dir/connector.sh" &
connector_pid=$!

# Confirm the connector has established at least one backend before closing ingress.
connected=0
for _ in {1..100}; do
  connected="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='$target' AND application_name='$app_name'")"
  [[ "$connected" -gt 0 ]] && break
  sleep 0.05
done
[[ "$connected" -gt 0 ]] || { echo "B18b failure: connector never established a backend" >&2; exit 1; }

# Close ingress first. The connector acknowledges only after its current session exits;
# subsequent connection-creation requests are rejected locally by the closed barrier.
: >"$closed"
for _ in {1..100}; do
  [[ -f "$ack" ]] && break
  sleep 0.05
done
[[ -f "$ack" ]] || { echo "B18b failure: registered connector did not acknowledge quiescence" >&2; exit 1; }

# Persist connector inventory and acknowledgements in PostgreSQL fixture tables.
# A drain generation prevents acknowledgements from an earlier drain being reused.
drain_generation="$("${admin[@]}" -At -c "SELECT gen_random_uuid()")"
"${admin[@]}" <<SQL
CREATE SCHEMA $proof_schema;
CREATE TABLE $proof_schema.connector_registry (
  connector_id text NOT NULL,
  drain_generation uuid NOT NULL,
  expected boolean NOT NULL,
  PRIMARY KEY (connector_id, drain_generation)
);
CREATE TABLE $proof_schema.connector_ack (
  connector_id text NOT NULL,
  drain_generation uuid NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (connector_id, drain_generation),
  FOREIGN KEY (connector_id, drain_generation)
    REFERENCES $proof_schema.connector_registry(connector_id, drain_generation)
);
CREATE TABLE $proof_schema.instance_drain (
  instance_id text PRIMARY KEY,
  state text NOT NULL CHECK (state IN ('stable_drained','unreachable','draining'))
);
INSERT INTO $proof_schema.connector_registry VALUES ('$app_name', '$drain_generation', true);
INSERT INTO $proof_schema.connector_ack (connector_id, drain_generation)
VALUES ('$app_name', '$drain_generation');
SQL
connector_coverage="$("${admin[@]}" -At -c "SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM $proof_schema.connector_registry r LEFT JOIN $proof_schema.connector_ack a USING (connector_id, drain_generation) WHERE r.expected AND a.connector_id IS NULL) THEN 'complete' ELSE 'incomplete' END")"
[[ "$connector_coverage" == "complete" ]] || { echo "B18b failure: acknowledged connector inventory was not complete" >&2; exit 1; }
# A stale-generation acknowledgement must fail its composite foreign key.
if "${admin[@]}" -c "INSERT INTO $proof_schema.connector_ack (connector_id, drain_generation) VALUES ('$app_name', '00000000-0000-0000-0000-000000000001')" >/dev/null 2>&1; then
  echo "B18b failure: stale-generation acknowledgement was accepted" >&2; exit 1;
fi
# An unregistered connector cannot submit an acknowledgement.
if "${admin[@]}" -c "INSERT INTO $proof_schema.connector_ack (connector_id, drain_generation) VALUES ('unregistered-fixture', '$drain_generation')" >/dev/null 2>&1; then
  echo "B18b failure: unregistered connector acknowledgement was accepted" >&2; exit 1;
fi
# A second expected connector without an acknowledgement blocks coverage.
"${admin[@]}" -c "INSERT INTO $proof_schema.connector_registry VALUES ('unresponsive-fixture', '$drain_generation', true)"
negative_coverage="$("${admin[@]}" -At -c "SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM $proof_schema.connector_registry r LEFT JOIN $proof_schema.connector_ack a USING (connector_id, drain_generation) WHERE r.expected AND a.connector_id IS NULL) THEN 'complete' ELSE 'incomplete' END")"
[[ "$negative_coverage" == "incomplete" ]] || { echo "B18b failure: missing connector acknowledgement was treated as complete" >&2; exit 1; }

before="$(cat "$attempts")"
sleep 0.25
after="$(cat "$attempts")"
[[ "$after" -gt "$before" ]] || { echo "B18b failure: closed-barrier ingress rejections were not observed" >&2; exit 1; }

# Only after ingress is independently quiesced do we apply the database login fence.
"${admin[@]}" -c "ALTER ROLE \"$target\" NOLOGIN"
[[ "$("${admin[@]}" -At -c "SELECT NOT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='$target'")" == "t" ]] || {
  echo "B18b failure: NOLOGIN read-back failed" >&2; exit 1;
}

# pg_stat_activity is instance-wide: these snapshots cover every database on this instance.
snapshot() {
  "${admin[@]}" -At -F '|' -c "SELECT pid,backend_start,datid,datname FROM pg_stat_activity WHERE usename='$target' ORDER BY pid,backend_start,datid"
}
first="$(snapshot)"
[[ -z "$first" ]] || { echo "B18b failure: target backends remain after connector acknowledgement and fence" >&2; exit 1; }
sleep 0.25
second="$(snapshot)"
[[ -z "$second" ]] || { echo "B18b failure: target backend reappeared during closed-barrier observation" >&2; exit 1; }

# Instance drain is not fleet completion: a second expected instance deliberately remains unreachable.
"${admin[@]}" <<SQL
INSERT INTO $proof_schema.instance_drain VALUES ('instance-a','stable_drained'), ('instance-b','unreachable');
SQL
fleet_state="$("${admin[@]}" -At -c "SELECT CASE WHEN count(*) > 0 AND bool_and(state='stable_drained') THEN 'fleet_complete' ELSE 'partial' END FROM $proof_schema.instance_drain")"
[[ "$fleet_state" == "partial" ]] || { echo "B18b failure: one drained instance was incorrectly promoted to fleet completion" >&2; exit 1; }

echo "B18b PASS: ingress barrier closed before NOLOGIN; registered connector acknowledged quiescence; generation-bound PostgreSQL fixture rejected stale and unregistered acknowledgements and missing connector coverage; subsequent connection-creation requests were rejected by the local barrier; two full-instance pg_stat_activity snapshots were empty; one-instance drain remained PARTIAL at fleet scope."
echo "LIMITATION: one disposable PostgreSQL 16 instance, one cooperative synthetic connector and a local file-backed ingress controller. The local barrier rejects simulated connection-creation requests before any external TCP attempt; the generation-bound PostgreSQL connector inventory and second-instance aggregation are fixture tables, not a protected live registry or distributed coordinator. This does not prove coverage of real application pools, external poolers/proxies, unregistered clients, auth methods other than the existing SCRAM subproof, failover/replicas, multi-instance discovery or production stable drain."
