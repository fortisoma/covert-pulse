#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST required}"
: "${PGUSER:?PGUSER required}"
: "${PGDATABASE:?PGDATABASE required}"
: "${PGPASSWORD:?PGPASSWORD required}"

admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
schema="b18e_$suffix"
instance="instance-$suffix"
generation="$("${admin[@]}" -At -c "SELECT gen_random_uuid()")"
late_generation="$("${admin[@]}" -At -c "SELECT gen_random_uuid()")"
barrier="$("${admin[@]}" -At -c "SELECT 1")"

cleanup() {
  rm -f "${tmpdir:-}/register.out" "${tmpdir:-}/finalize.out"
  [[ -z "${tmpdir:-}" ]] || rm -rf "$tmpdir"
  "${admin[@]}" -c "DROP SCHEMA IF EXISTS $schema CASCADE" >/dev/null 2>&1 || true
}
tmpdir="$(mktemp -d)"
register_pid=""
finalize_pid=""
trap '[[ -z "$register_pid" ]] || kill "$register_pid" 2>/dev/null || true; [[ -z "$finalize_pid" ]] || kill "$finalize_pid" 2>/dev/null || true; cleanup' EXIT

"${admin[@]}" <<SQL
CREATE SCHEMA $schema;
CREATE TABLE $schema.instance_drain (
  instance_id text PRIMARY KEY,
  generation uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('draining','stable_drained')),
  stable_receipt uuid,
  CHECK ((state='stable_drained') = (stable_receipt IS NOT NULL))
);
CREATE TABLE $schema.connector_registry (
  connector_id text PRIMARY KEY,
  instance_id text NOT NULL REFERENCES $schema.instance_drain(instance_id),
  generation uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE $schema.connector_ack (
  connector_id text NOT NULL REFERENCES $schema.connector_registry(connector_id),
  instance_id text NOT NULL,
  generation uuid NOT NULL,
  PRIMARY KEY (connector_id, instance_id, generation)
);
INSERT INTO $schema.instance_drain VALUES ('$instance','$generation','draining',NULL);
INSERT INTO $schema.connector_registry VALUES
  ('pool-a','$instance','$generation',true),
  ('pool-b','$instance','$generation',true);
INSERT INTO $schema.connector_ack VALUES
  ('pool-a','$instance','$generation'),
  ('pool-b','$instance','$generation');

CREATE FUNCTION $schema.guard_connector_inventory()
RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema
AS \$f\$
DECLARE v_instance text; v_generation uuid; v_state text; v_current_generation uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'B18E_INVENTORY_IS_APPEND_ONLY_DURING_DRAIN'
      USING ERRCODE='55000';
  END IF;
  v_instance := NEW.instance_id;
  v_generation := NEW.generation;
  PERFORM pg_advisory_xact_lock(918274, hashtext(v_instance));
  SELECT d.state,d.generation INTO STRICT v_state,v_current_generation
    FROM $schema.instance_drain d WHERE d.instance_id=v_instance FOR UPDATE;
  IF v_state <> 'draining' OR v_current_generation IS DISTINCT FROM v_generation THEN
    RAISE EXCEPTION 'B18E_INVENTORY_GENERATION_OR_STATE_CLOSED'
      USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END
\$f\$;
CREATE TRIGGER connector_inventory_guard
BEFORE INSERT OR UPDATE OR DELETE ON $schema.connector_registry
FOR EACH ROW EXECUTE FUNCTION $schema.guard_connector_inventory();

CREATE FUNCTION $schema.finalize_instance(p_instance text,p_generation uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE
SET search_path=pg_catalog,$schema
AS \$f\$
DECLARE v_state text; v_generation uuid; v_expected bigint; v_acked bigint; v_receipt uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(918274, hashtext(p_instance));
  SELECT d.state,d.generation INTO STRICT v_state,v_generation
    FROM $schema.instance_drain d WHERE d.instance_id=p_instance FOR UPDATE;
  IF v_generation IS DISTINCT FROM p_generation THEN
    RAISE EXCEPTION 'B18E_FINALIZER_GENERATION_MISMATCH' USING ERRCODE='55000';
  END IF;
  IF v_state='stable_drained' THEN
    SELECT d.stable_receipt INTO v_receipt FROM $schema.instance_drain d
      WHERE d.instance_id=p_instance;
    RETURN v_receipt;
  END IF;
  SELECT count(*) INTO v_expected FROM $schema.connector_registry r
    WHERE r.instance_id=p_instance AND r.generation=p_generation AND r.enabled;
  SELECT count(*) INTO v_acked FROM $schema.connector_registry r
    JOIN $schema.connector_ack a ON a.connector_id=r.connector_id
      AND a.instance_id=r.instance_id AND a.generation=r.generation
    WHERE r.instance_id=p_instance AND r.generation=p_generation AND r.enabled;
  IF v_expected=0 OR v_acked<>v_expected THEN
    RAISE EXCEPTION 'B18E_CONNECTOR_COVERAGE_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  v_receipt:=gen_random_uuid();
  UPDATE $schema.instance_drain d SET state='stable_drained',stable_receipt=v_receipt
    WHERE d.instance_id=p_instance AND d.state='draining' AND d.generation=p_generation;
  IF NOT FOUND THEN RAISE EXCEPTION 'B18E_STATE_TRANSITION_RACE' USING ERRCODE='40001'; END IF;
  RETURN v_receipt;
END
\$f\$;
SQL

# Hold a connector registration transaction open after the trigger has acquired
# the same transaction-scoped advisory lock used by finalisation.
(
  "${admin[@]}" <<SQL
BEGIN;
INSERT INTO $schema.connector_registry VALUES ('pool-c','$instance','$generation',true);
SELECT pg_sleep(1.5);
COMMIT;
SQL
) >"$tmpdir/register.out" 2>&1 &
register_pid=$!

# Wait until the registration transaction is visibly holding an advisory lock.
locked=0
for _ in {1..100}; do
  locked="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND pid <> pg_backend_pid()")"
  [[ "$locked" -gt 0 ]] && break
  sleep 0.03
done
[[ "$locked" -gt 0 ]] || { echo "B18e failure: registration did not acquire inventory lock" >&2; exit 1; }

# Finalisation must wait for the registration transaction, then see pool-c and
# refuse completion because its generation-bound acknowledgement is absent.
(
  "${admin[@]}" -c "SELECT $schema.finalize_instance('$instance','$generation')" >"$tmpdir/finalize.out" 2>&1
) &
finalize_pid=$!

waiting=0
for _ in {1..100}; do
  waiting="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE wait_event='advisory' AND query LIKE '%finalize_instance%'")"
  [[ "$waiting" -gt 0 ]] && break
  sleep 0.03
done
[[ "$waiting" -gt 0 ]] || { echo "B18e failure: finaliser did not wait on inventory registration lock" >&2; exit 1; }

wait "$register_pid"
register_pid=""
wait "$finalize_pid" && {
  echo "B18e failure: finaliser ignored newly registered connector" >&2
  exit 1
}
finalize_pid=""
grep -q 'B18E_CONNECTOR_COVERAGE_INCOMPLETE' "$tmpdir/finalize.out" || {
  echo "B18e failure: finaliser failed for an unexpected reason" >&2
  cat "$tmpdir/finalize.out" >&2
  exit 1
}

[[ "$("${admin[@]}" -At -c "SELECT state FROM $schema.instance_drain WHERE instance_id='$instance'")" == "draining" ]] || {
  echo "B18e failure: incomplete inventory changed terminal state" >&2
  exit 1
}

# Once the newly registered connector acknowledges, finalisation can complete.
"${admin[@]}" -c "INSERT INTO $schema.connector_ack VALUES ('pool-c','$instance','$generation')"
receipt_one="$("${admin[@]}" -At -c "SELECT $schema.finalize_instance('$instance','$generation')")"
receipt_retry="$("${admin[@]}" -At -c "SELECT $schema.finalize_instance('$instance','$generation')")"
[[ "$receipt_one" == "$receipt_retry" ]] || {
  echo "B18e failure: terminal retry changed stable receipt" >&2
  exit 1
}
[[ "$("${admin[@]}" -At -c "SELECT state FROM $schema.instance_drain WHERE instance_id='$instance'")" == "stable_drained" ]] || {
  echo "B18e failure: complete inventory did not transition to stable_drained" >&2
  exit 1
}

# The inventory is closed after terminal state; late registration, updates and
# deletion cannot silently change the set used for the stable receipt.
if "${admin[@]}" -c "INSERT INTO $schema.connector_registry VALUES ('pool-late','$instance','$generation',true)" >/dev/null 2>&1; then
  echo "B18e failure: late connector registration accepted after stable drain" >&2
  exit 1
fi
if "${admin[@]}" -c "UPDATE $schema.connector_registry SET enabled=false WHERE connector_id='pool-a'" >/dev/null 2>&1; then
  echo "B18e failure: inventory mutation accepted" >&2
  exit 1
fi
if "${admin[@]}" -c "DELETE FROM $schema.connector_registry WHERE connector_id='pool-a'" >/dev/null 2>&1; then
  echo "B18e failure: inventory deletion accepted" >&2
  exit 1
fi
if "${admin[@]}" -c "INSERT INTO $schema.connector_registry VALUES ('pool-stale','$instance','$late_generation',true)" >/dev/null 2>&1; then
  echo "B18e failure: stale-generation registration accepted" >&2
  exit 1
fi

echo "B18e PASS: connector registration and finalisation serialize on one instance/generation lock; finalisation observes a concurrent registration and refuses incomplete coverage; after acknowledgement, terminal receipt is stable; late, stale-generation, update and delete mutations are rejected."
echo "LIMITATION: disposable PostgreSQL 16 fixture only. The advisory-lock protocol is effective only when all registry writers and finalisers use the protected database boundary. This proof uses a test-admin-created schema, synthetic connector IDs, and a simplified append-only inventory. It does not establish production registry authority, authenticated connector identity, distributed/fleet coordination, real quiescence, pooler/proxy coverage, or protection from superusers/table owners disabling triggers. No production changes are authorised."
