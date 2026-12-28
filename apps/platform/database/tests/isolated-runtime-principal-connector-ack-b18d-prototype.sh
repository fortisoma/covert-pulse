#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST required}"
: "${PGUSER:?PGUSER required}"
: "${PGDATABASE:?PGDATABASE required}"
: "${PGPASSWORD:?PGPASSWORD required}"

admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
schema="b18d_$suffix"
owner="b18d_owner_$suffix"
connector_a="b18d_conn_a_$suffix"
connector_b="b18d_conn_b_$suffix"
unregistered="b18d_unreg_$suffix"
operator="b18d_operator_$suffix"
connector_a_pw="$(openssl rand -hex 24)"
connector_b_pw="$(openssl rand -hex 24)"
unregistered_pw="$(openssl rand -hex 24)"
operator_pw="$(openssl rand -hex 24)"
instance="pg16-instance-$suffix"
generation="$(${admin[@]} -At -c "SELECT gen_random_uuid()")"
stale_generation="$(${admin[@]} -At -c "SELECT gen_random_uuid()")"

cleanup() {
  ${admin[@]} >/dev/null 2>&1 <<SQL || true
DROP SCHEMA IF EXISTS $schema CASCADE;
DROP ROLE IF EXISTS "$owner","$connector_a","$connector_b","$unregistered","$operator";
SQL
}
trap cleanup EXIT

${admin[@]} -v ca_pw="$connector_a_pw" -v cb_pw="$connector_b_pw" -v ur_pw="$unregistered_pw" -v op_pw="$operator_pw" <<SQL
CREATE ROLE "$owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$connector_a" LOGIN PASSWORD :'ca_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$connector_b" LOGIN PASSWORD :'cb_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$unregistered" LOGIN PASSWORD :'ur_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$operator" LOGIN PASSWORD :'op_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

CREATE SCHEMA $schema AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA $schema FROM PUBLIC;
GRANT USAGE ON SCHEMA $schema TO "$owner","$connector_a","$connector_b","$unregistered","$operator";
GRANT CREATE ON SCHEMA $schema TO "$owner";

CREATE TABLE $schema.connector_registry (
  connector_id text PRIMARY KEY,
  login_role name UNIQUE NOT NULL,
  instance_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE $schema.instance_drain (
  instance_id text PRIMARY KEY,
  generation uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('draining','stable_drained','unreachable')),
  stable_receipt uuid,
  CHECK ((state='stable_drained') = (stable_receipt IS NOT NULL))
);
CREATE TABLE $schema.connector_ack (
  connector_id text NOT NULL,
  instance_id text NOT NULL,
  generation uuid NOT NULL,
  acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  receipt_id uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (connector_id, instance_id, generation),
  FOREIGN KEY (connector_id) REFERENCES $schema.connector_registry(connector_id),
  FOREIGN KEY (instance_id) REFERENCES $schema.instance_drain(instance_id)
);

INSERT INTO $schema.connector_registry VALUES
 ('pool-a','$connector_a','$instance',true),
 ('pool-b','$connector_b','$instance',true);
INSERT INTO $schema.instance_drain(instance_id,generation,state)
VALUES ('$instance','$generation','draining');

GRANT SELECT ON $schema.connector_registry,$schema.instance_drain TO "$owner";
GRANT SELECT,INSERT ON $schema.connector_ack TO "$owner";
GRANT UPDATE(state,stable_receipt) ON $schema.instance_drain TO "$owner";

CREATE FUNCTION $schema.acknowledge_drain(p_instance_id text,p_generation uuid)
RETURNS TABLE(connector_id text,acknowledged_at timestamptz,receipt_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema SET row_security=on AS \$f\$
DECLARE v_connector text; v_instance text; v_enabled boolean; v_state text; v_generation uuid;
BEGIN
  SELECT r.connector_id,r.instance_id,r.enabled
    INTO STRICT v_connector,v_instance,v_enabled
    FROM $schema.connector_registry r WHERE r.login_role=session_user;
  IF NOT v_enabled OR v_instance IS DISTINCT FROM p_instance_id THEN
    RAISE EXCEPTION 'B18D_CONNECTOR_SCOPE_DENIED' USING ERRCODE='42501';
  END IF;
  SELECT d.state,d.generation INTO STRICT v_state,v_generation
    FROM $schema.instance_drain d WHERE d.instance_id=p_instance_id;
  IF v_state<>'draining' OR v_generation IS DISTINCT FROM p_generation THEN
    RAISE EXCEPTION 'B18D_DRAIN_GENERATION_OR_STATE_MISMATCH' USING ERRCODE='55000';
  END IF;
  INSERT INTO $schema.connector_ack(connector_id,instance_id,generation)
    VALUES(v_connector,p_instance_id,p_generation)
    ON CONFLICT ON CONSTRAINT connector_ack_pkey DO NOTHING;
  RETURN QUERY SELECT a.connector_id,a.acknowledged_at,a.receipt_id
    FROM $schema.connector_ack a
    WHERE a.connector_id=v_connector AND a.instance_id=p_instance_id AND a.generation=p_generation;
END
\$f\$;
ALTER FUNCTION $schema.acknowledge_drain(text,uuid) OWNER TO "$owner";
REVOKE ALL ON FUNCTION $schema.acknowledge_drain(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION $schema.acknowledge_drain(text,uuid) TO "$connector_a","$connector_b","$unregistered";

CREATE FUNCTION $schema.finalize_instance_drain(p_instance_id text,p_generation uuid)
RETURNS TABLE(state text,stable_receipt uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema SET row_security=on AS \$f\$
DECLARE v_state text; v_generation uuid; v_receipt uuid; v_expected bigint; v_acked bigint;
BEGIN
  IF session_user<>'$operator' THEN
    RAISE EXCEPTION 'B18D_FINALIZER_NOT_AUTHORISED' USING ERRCODE='42501';
  END IF;
  SELECT d.state,d.generation,d.stable_receipt
    INTO STRICT v_state,v_generation,v_receipt
    FROM $schema.instance_drain d WHERE d.instance_id=p_instance_id FOR UPDATE;
  IF v_generation IS DISTINCT FROM p_generation THEN
    RAISE EXCEPTION 'B18D_FINALIZER_GENERATION_MISMATCH' USING ERRCODE='55000';
  END IF;
  IF v_state='stable_drained' THEN
    state:=v_state; stable_receipt:=v_receipt; RETURN NEXT; RETURN;
  END IF;
  IF v_state<>'draining' THEN
    RAISE EXCEPTION 'B18D_INSTANCE_NOT_DRAINING' USING ERRCODE='55000';
  END IF;
  SELECT count(*) INTO v_expected FROM $schema.connector_registry r
    WHERE r.instance_id=p_instance_id AND r.enabled;
  SELECT count(*) INTO v_acked FROM $schema.connector_registry r
    JOIN $schema.connector_ack a ON a.connector_id=r.connector_id
      AND a.instance_id=r.instance_id AND a.generation=p_generation
    WHERE r.instance_id=p_instance_id AND r.enabled;
  IF v_expected=0 OR v_acked<>v_expected THEN
    RAISE EXCEPTION 'B18D_CONNECTOR_COVERAGE_INCOMPLETE' USING ERRCODE='55000';
  END IF;
  v_receipt:=gen_random_uuid();
  UPDATE $schema.instance_drain AS d SET state='stable_drained',stable_receipt=v_receipt
    WHERE d.instance_id=p_instance_id AND d.state='draining' AND d.generation=p_generation;
  IF NOT FOUND THEN RAISE EXCEPTION 'B18D_STATE_TRANSITION_RACE' USING ERRCODE='40001'; END IF;
  state:='stable_drained'; stable_receipt:=v_receipt; RETURN NEXT;
END
\$f\$;
ALTER FUNCTION $schema.finalize_instance_drain(text,uuid) OWNER TO "$owner";
REVOKE CREATE ON SCHEMA $schema FROM "$owner";
REVOKE ALL ON FUNCTION $schema.finalize_instance_drain(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION $schema.finalize_instance_drain(text,uuid) TO "$operator";
SQL

ack_as() {
  local role="$1" password="$2" instance_id="$3" gen="$4"
  PGPASSWORD="$password" psql -X -At -F '|' -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$role" -d "$PGDATABASE" \
    -c "SELECT * FROM $schema.acknowledge_drain('$instance_id','$gen')"
}

# A connector's identity comes from session_user, never from a caller-supplied connector ID.
ack_a="$(ack_as "$connector_a" "$connector_a_pw" "$instance" "$generation")"
ack_a_retry="$(ack_as "$connector_a" "$connector_a_pw" "$instance" "$generation")"
[[ "$ack_a" == "$ack_a_retry" ]] || { echo "B18d failure: exact retry did not return the same durable receipt" >&2; exit 1; }

# Connector A cannot acknowledge connector B by naming it; no connector ID parameter exists.
# The unregistered login has EXECUTE but fails the protected session_user registry lookup.
if PGPASSWORD="$unregistered_pw" psql -X -h "$PGHOST" -U "$unregistered" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.acknowledge_drain('$instance','$generation')" >/dev/null 2>&1; then
  echo "B18d failure: unregistered connector acknowledged" >&2; exit 1
fi
if PGPASSWORD="$connector_a_pw" psql -X -h "$PGHOST" -U "$connector_a" -d "$PGDATABASE" \
  -c "INSERT INTO $schema.connector_ack(connector_id,instance_id,generation) VALUES('pool-b','$instance','$generation')" >/dev/null 2>&1; then
  echo "B18d failure: connector directly wrote acknowledgement table" >&2; exit 1
fi
if PGPASSWORD="$connector_a_pw" psql -X -h "$PGHOST" -U "$connector_a" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.acknowledge_drain('$instance','$stale_generation')" >/dev/null 2>&1; then
  echo "B18d failure: stale generation accepted" >&2; exit 1
fi

# Missing connector B blocks finalisation; after its authenticated acknowledgement, finalisation succeeds.
if PGPASSWORD="$operator_pw" psql -X -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.finalize_instance_drain('$instance','$generation')" >/dev/null 2>&1; then
  echo "B18d failure: incomplete connector inventory was finalised" >&2; exit 1
fi
ack_b="$(ack_as "$connector_b" "$connector_b_pw" "$instance" "$generation")"
final_one="$(PGPASSWORD="$operator_pw" psql -X -At -F '|' -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.finalize_instance_drain('$instance','$generation')")"
final_retry="$(PGPASSWORD="$operator_pw" psql -X -At -F '|' -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.finalize_instance_drain('$instance','$generation')")"
[[ "$final_one" == "$final_retry" ]] || { echo "B18d failure: finalisation retry changed stable receipt" >&2; exit 1; }
[[ "$final_one" == stable_drained\|* ]] || { echo "B18d failure: expected stable_drained receipt, got $final_one" >&2; exit 1; }

# Monotonic terminal state: acknowledgements after stable drain are rejected.
if PGPASSWORD="$connector_a_pw" psql -X -h "$PGHOST" -U "$connector_a" -d "$PGDATABASE" \
  -c "SELECT * FROM $schema.acknowledge_drain('$instance','$generation')" >/dev/null 2>&1; then
  echo "B18d failure: acknowledgement accepted after terminal drain" >&2; exit 1
fi

echo "B18d PASS: connector identity derived from authenticated session_user; unregistered and stale-generation acknowledgements rejected; direct table writes denied; exact acknowledgement and finalisation retries returned stable receipts; incomplete inventory blocked completion; all registered connectors acknowledged before monotonic instance completion."
echo "LIMITATION: disposable PostgreSQL 16 proof with synthetic LOGIN roles and a fixture registry. The registry is created by the test administrator, connector credentials are synthetic, and no real pool/proxy/worker authenticates through this API. The function owner is a high-trust SECURITY DEFINER component. This is not a production registry, credential lifecycle, fleet coordinator, failover inventory, or proof of actual connector quiescence."
