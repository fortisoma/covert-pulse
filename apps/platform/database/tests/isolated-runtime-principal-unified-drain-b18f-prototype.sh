#!/usr/bin/env bash
set -euo pipefail
: "${PGHOST:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${PGPASSWORD:?}"
admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
schema="b18f_$suffix"
owner="b18f_owner_$suffix"
registrar="b18f_reg_$suffix"
operator="b18f_op_$suffix"
a="b18f_a_$suffix"; b="b18f_b_$suffix"; c="b18f_c_$suffix"; unreg="b18f_unreg_$suffix"
rp="$(openssl rand -hex 24)"; op="$(openssl rand -hex 24)"
ap="$(openssl rand -hex 24)"; bp="$(openssl rand -hex 24)"; cp="$(openssl rand -hex 24)"; up="$(openssl rand -hex 24)"
instance="pg16-$suffix"
generation="$("${admin[@]}" -At -c "SELECT gen_random_uuid()")"
generation2="$("${admin[@]}" -At -c "SELECT gen_random_uuid()")"
tmp="$(mktemp -d)"
cleanup() {
  rm -rf "$tmp"
  "${admin[@]}" >/dev/null 2>&1 <<SQL || true
DROP SCHEMA IF EXISTS $schema CASCADE;
DROP ROLE IF EXISTS "$owner","$registrar","$operator","$a","$b","$c","$unreg";
SQL
}
trap cleanup EXIT

"${admin[@]}" -v rp="$rp" -v op="$op" -v ap="$ap" -v bp="$bp" -v cp="$cp" -v up="$up" <<SQL
CREATE ROLE "$owner" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$registrar" LOGIN PASSWORD :'rp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$operator" LOGIN PASSWORD :'op' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$a" LOGIN PASSWORD :'ap' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$b" LOGIN PASSWORD :'bp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$c" LOGIN PASSWORD :'cp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$unreg" LOGIN PASSWORD :'up' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA $schema AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA $schema FROM PUBLIC;
GRANT USAGE ON SCHEMA $schema TO "$owner","$registrar","$operator","$a","$b","$c","$unreg";
CREATE TABLE $schema.instance_drain(
 instance_id text NOT NULL, generation uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('draining','stable_drained')),
 stable_receipt uuid,
 PRIMARY KEY(instance_id,generation),
 CHECK((state='stable_drained')=(stable_receipt IS NOT NULL))
);
CREATE TABLE $schema.connector_catalog(
 connector_id text PRIMARY KEY, login_role name UNIQUE NOT NULL,
 instance_id text NOT NULL, enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE $schema.connector_inventory(
 connector_id text NOT NULL REFERENCES $schema.connector_catalog(connector_id),
 instance_id text NOT NULL, generation uuid NOT NULL,
 PRIMARY KEY(connector_id,instance_id,generation),
 FOREIGN KEY(instance_id,generation) REFERENCES $schema.instance_drain(instance_id,generation)
);
CREATE TABLE $schema.connector_ack(
 connector_id text NOT NULL, instance_id text NOT NULL, generation uuid NOT NULL,
 receipt uuid NOT NULL DEFAULT gen_random_uuid(), acknowledged_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(connector_id,instance_id,generation),
 FOREIGN KEY(connector_id,instance_id,generation)
 REFERENCES $schema.connector_inventory(connector_id,instance_id,generation)
);
INSERT INTO $schema.instance_drain VALUES
 ('$instance','$generation','draining',NULL),
 ('$instance','$generation2','draining',NULL);
INSERT INTO $schema.connector_catalog VALUES
 ('pool-a','$a','$instance',true),('pool-b','$b','$instance',true),
 ('pool-c','$c','$instance',true);
INSERT INTO $schema.connector_inventory VALUES
 ('pool-a','$instance','$generation'),('pool-b','$instance','$generation'),
 ('pool-a','$instance','$generation2'),('pool-b','$instance','$generation2');
GRANT SELECT,INSERT ON $schema.connector_inventory TO "$owner";
GRANT SELECT,INSERT ON $schema.connector_ack TO "$owner";
GRANT SELECT ON $schema.connector_catalog TO "$owner";
GRANT SELECT,UPDATE ON $schema.instance_drain TO "$owner";
CREATE FUNCTION $schema.register_connector(p_connector text,p_instance text,p_generation uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema SET row_security=on AS \$f\$
DECLARE v_role name; v_enabled boolean; v_state text; v_receipt text;
BEGIN
 IF session_user<>'$registrar' THEN RAISE EXCEPTION 'B18F_REGISTRAR_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext(p_instance),hashtext(p_generation::text));
 SELECT c.login_role,c.enabled INTO STRICT v_role,v_enabled FROM $schema.connector_catalog c
  WHERE c.connector_id=p_connector AND c.instance_id=p_instance;
 IF NOT v_enabled THEN RAISE EXCEPTION 'B18F_CONNECTOR_DISABLED' USING ERRCODE='55000'; END IF;
 SELECT d.state INTO STRICT v_state FROM $schema.instance_drain d
  WHERE d.instance_id=p_instance AND d.generation=p_generation FOR UPDATE;
 IF v_state<>'draining' THEN RAISE EXCEPTION 'B18F_REGISTRATION_CLOSED' USING ERRCODE='55000'; END IF;
 INSERT INTO $schema.connector_inventory VALUES(p_connector,p_instance,p_generation)
 ON CONFLICT DO NOTHING;
 SELECT p_connector||':'||p_generation::text INTO v_receipt;
 RETURN v_receipt;
END \$f\$;
CREATE FUNCTION $schema.acknowledge_drain(p_instance text,p_generation uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema SET row_security=on AS \$f\$
DECLARE v_connector text; v_enabled boolean; v_state text; v_receipt uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext(p_instance),hashtext(p_generation::text));
 SELECT c.connector_id,c.enabled INTO STRICT v_connector,v_enabled FROM $schema.connector_catalog c
  WHERE c.login_role=session_user AND c.instance_id=p_instance;
 IF NOT v_enabled THEN RAISE EXCEPTION 'B18F_CONNECTOR_DISABLED' USING ERRCODE='42501'; END IF;
 SELECT d.state INTO STRICT v_state FROM $schema.instance_drain d
  WHERE d.instance_id=p_instance AND d.generation=p_generation FOR UPDATE;
 IF v_state<>'draining' THEN RAISE EXCEPTION 'B18F_ACK_CLOSED' USING ERRCODE='55000'; END IF;
 IF NOT EXISTS(SELECT 1 FROM $schema.connector_inventory i
  WHERE i.connector_id=v_connector AND i.instance_id=p_instance AND i.generation=p_generation)
 THEN RAISE EXCEPTION 'B18F_CONNECTOR_NOT_REGISTERED' USING ERRCODE='42501'; END IF;
 INSERT INTO $schema.connector_ack(connector_id,instance_id,generation)
 VALUES(v_connector,p_instance,p_generation) ON CONFLICT DO NOTHING;
 SELECT a.receipt INTO STRICT v_receipt FROM $schema.connector_ack a
  WHERE a.connector_id=v_connector AND a.instance_id=p_instance AND a.generation=p_generation;
 RETURN v_receipt;
END \$f\$;
CREATE FUNCTION $schema.finalize_drain(p_instance text,p_generation uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,$schema SET row_security=on AS \$f\$
DECLARE v_state text; v_expected bigint; v_acked bigint; v_receipt uuid;
BEGIN
 IF session_user<>'$operator' THEN RAISE EXCEPTION 'B18F_OPERATOR_DENIED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext(p_instance),hashtext(p_generation::text));
 SELECT d.state,d.stable_receipt INTO STRICT v_state,v_receipt FROM $schema.instance_drain d
  WHERE d.instance_id=p_instance AND d.generation=p_generation FOR UPDATE;
 IF v_state='stable_drained' THEN RETURN v_receipt; END IF;
 SELECT count(*) INTO v_expected FROM $schema.connector_inventory i
  JOIN $schema.connector_catalog c ON c.connector_id=i.connector_id AND c.enabled
  WHERE i.instance_id=p_instance AND i.generation=p_generation;
 SELECT count(*) INTO v_acked FROM $schema.connector_inventory i
  JOIN $schema.connector_catalog c ON c.connector_id=i.connector_id AND c.enabled
  JOIN $schema.connector_ack a ON a.connector_id=i.connector_id
   AND a.instance_id=i.instance_id AND a.generation=i.generation
  WHERE i.instance_id=p_instance AND i.generation=p_generation;
 IF v_expected=0 OR v_acked<>v_expected THEN
  RAISE EXCEPTION 'B18F_COVERAGE_INCOMPLETE' USING ERRCODE='55000';
 END IF;
 v_receipt:=gen_random_uuid();
 UPDATE $schema.instance_drain SET state='stable_drained',stable_receipt=v_receipt
  WHERE instance_id=p_instance AND generation=p_generation AND state='draining';
 IF NOT FOUND THEN RAISE EXCEPTION 'B18F_TRANSITION_RACE' USING ERRCODE='40001'; END IF;
 RETURN v_receipt;
END \$f\$;
ALTER FUNCTION $schema.register_connector(text,text,uuid) OWNER TO "$owner";
ALTER FUNCTION $schema.acknowledge_drain(text,uuid) OWNER TO "$owner";
ALTER FUNCTION $schema.finalize_drain(text,uuid) OWNER TO "$owner";
REVOKE ALL ON FUNCTION $schema.register_connector(text,text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION $schema.acknowledge_drain(text,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION $schema.finalize_drain(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION $schema.register_connector(text,text,uuid) TO "$registrar";
GRANT EXECUTE ON FUNCTION $schema.acknowledge_drain(text,uuid) TO "$a","$b","$c","$unreg";
GRANT EXECUTE ON FUNCTION $schema.finalize_drain(text,uuid) TO "$operator";
REVOKE CREATE ON SCHEMA $schema FROM "$owner";
SQL

reg() { PGPASSWORD="$rp" psql -X -At -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$registrar" -d "$PGDATABASE" -c "SELECT $schema.register_connector('$1','$instance','$2')"; }
ack() { PGPASSWORD="$2" psql -X -At -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$1" -d "$PGDATABASE" -c "SELECT $schema.acknowledge_drain('$instance','$3')"; }
finalize() { PGPASSWORD="$op" psql -X -At -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" -c "SELECT $schema.finalize_drain('$instance','$generation')"; }

# Make the race discriminating: original inventory is already fully acknowledged.
# If finalisation wins, it will succeed; if registration wins, it must wait and
# then observe pool-c without its acknowledgement and refuse completion.
ack "$a" "$ap" "$generation" >/dev/null
ack "$b" "$bp" "$generation" >/dev/null

# A concurrent authorised registration takes the shared lock first. Finalisation
# waits, observes the new inventory member, and refuses until its own identity acknowledges.
(
 PGPASSWORD="$rp" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$registrar" -d "$PGDATABASE" <<SQL
BEGIN;
SELECT $schema.register_connector('pool-c','$instance','$generation');
SELECT pg_sleep(1.2);
COMMIT;
SQL
) >"$tmp/register.out" 2>&1 &
reg_pid=$!
sleep 0.15
(
 PGPASSWORD="$op" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" \
  -c "SELECT $schema.finalize_drain('$instance','$generation')" >"$tmp/finalize.out" 2>&1
) &
fin_pid=$!
wait "$reg_pid"
if wait "$fin_pid"; then echo "B18f failure: finaliser ignored concurrent connector registration" >&2; exit 1; fi
grep -q B18F_COVERAGE_INCOMPLETE "$tmp/finalize.out" || { cat "$tmp/finalize.out" >&2; exit 1; }
# pool-c can now acknowledge only as its own authenticated login.
ack "$c" "$cp" "$generation" >/dev/null
ack "$a" "$ap" "$generation" >/dev/null
ack "$b" "$bp" "$generation" >/dev/null
receipt="$(finalize)"
retry="$(finalize)"
[[ "$receipt" == "$retry" ]] || { echo "B18f failure: final receipt retry changed" >&2; exit 1; }

# Prepare complete coverage on a second generation before reversing lock order.
ack "$a" "$ap" "$generation2" >/dev/null
ack "$b" "$bp" "$generation2" >/dev/null

# Reverse ordering: finaliser holds the same transaction lock through commit;
# registration and acknowledgement begun concurrently must wait, then reject.
(
 PGPASSWORD="$op" psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" <<SQL
BEGIN;
SELECT $schema.finalize_drain('$instance','$generation2');
SELECT pg_sleep(1.2);
COMMIT;
SQL
) >"$tmp/final2.out" 2>&1 &
fin2_pid=$!
sleep 0.15
if reg pool-c "$generation2" >"$tmp/late-reg.out" 2>&1; then
 echo "B18f failure: late registration succeeded after finalisation" >&2; exit 1
fi
wait "$fin2_pid"
if ack "$a" "$ap" "$generation2" >"$tmp/late-ack.out" 2>&1; then
 echo "B18f failure: late acknowledgement succeeded after finalisation" >&2; exit 1
fi
if PGPASSWORD="$up" psql -X -h "$PGHOST" -U "$unreg" -d "$PGDATABASE" \
 -c "SELECT $schema.acknowledge_drain('$instance','$generation2')" >/dev/null 2>&1; then
 echo "B18f failure: unregistered identity acknowledged" >&2; exit 1
fi
# Runtime identities cannot directly mutate the authority tables.
for role_pw in "$rp:$registrar" "$op:$operator" "$ap:$a" "$bp:$b" "$cp:$c"; do
 pw="${role_pw%%:*}"; role="${role_pw#*:}"
 if PGPASSWORD="$pw" psql -X -h "$PGHOST" -U "$role" -d "$PGDATABASE" \
  -c "DELETE FROM $schema.connector_inventory" >/dev/null 2>&1; then
  echo "B18f failure: $role directly mutated inventory" >&2; exit 1
 fi
done
echo "B18f PASS: registration, authenticated acknowledgement and finalisation share one instance/generation transaction lock; both lock acquisition orders are exercised; incomplete coverage blocks completion; late registration/acknowledgement and unregistered identity are rejected; exact final receipt is stable."
echo "LIMITATION: disposable PostgreSQL 16 direct-login fixture only. Catalog provisioning is test-admin controlled; this does not prove catalog completeness, real connector quiescence, external ingress, pooler identity, fleet coordination, failover, credential rotation, or protection from superusers/table owners. No production changes authorised."
