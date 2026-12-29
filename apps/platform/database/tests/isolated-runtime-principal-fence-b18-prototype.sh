#!/usr/bin/env bash
set -euo pipefail

: "${PGHOST:?PGHOST required}"
: "${PGUSER:?PGUSER required}"
: "${PGDATABASE:?PGDATABASE required}"
: "${PGPASSWORD:?PGPASSWORD required}"

admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
suffix="$(openssl rand -hex 6)"
operator="b18_operator_$suffix"
fence_owner="b18_fence_owner_$suffix"
target="b18_runtime_$suffix"
inflight_target="b18_inflight_$suffix"
operator_pw="$(openssl rand -hex 24)"
target_pw="$(openssl rand -hex 24)"
inflight_pw="$(openssl rand -hex 24)"
target_key="synthetic-runtime-$suffix"
instance_id="synthetic-pg16-instance-$suffix"
tenant_id="b18b0000-0000-4000-8000-000000000001"
operator_id="b18b1000-0000-4000-8000-000000000001"
requester_id="b18b1000-0000-4000-8000-000000000002"
approver_id="b18b1000-0000-4000-8000-000000000003"
client_log="$(mktemp)"
client_pid=""

cleanup(){
 if [[ -n "$client_pid" ]] && kill -0 "$client_pid" 2>/dev/null; then
  kill "$client_pid" 2>/dev/null || true
  wait "$client_pid" 2>/dev/null || true
 fi
 rm -f "$client_log"
 "${admin[@]}" -c "REVOKE \"$target\" FROM \"$fence_owner\"" >/dev/null 2>&1 || true
 "${admin[@]}" -c "REVOKE \"$inflight_target\" FROM \"$fence_owner\"" >/dev/null 2>&1 || true
 "${admin[@]}" >/dev/null 2>&1 <<SQL || true
DROP SCHEMA IF EXISTS b18 CASCADE;
DROP ROLE IF EXISTS "$operator","$fence_owner","$target","$inflight_target";
SQL
}
trap cleanup EXIT

${admin[@]} -v operator_pw="$operator_pw" -v target_pw="$target_pw" -v inflight_pw="$inflight_pw" <<SQL
CREATE ROLE "$fence_owner" NOLOGIN NOINHERIT CREATEROLE NOSUPERUSER NOCREATEDB NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$operator" LOGIN PASSWORD :'operator_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$target" LOGIN PASSWORD :'target_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$inflight_target" LOGIN PASSWORD :'inflight_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
GRANT "$inflight_target" TO "$fence_owner" WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;
GRANT "$target" TO "$fence_owner" WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;

CREATE SCHEMA b18 AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA b18 FROM PUBLIC;
GRANT USAGE ON SCHEMA b18 TO "$operator","$fence_owner";

CREATE TABLE b18.principals(login_role name PRIMARY KEY,principal_id uuid NOT NULL,kind text NOT NULL,tenant_id uuid NOT NULL);
CREATE TABLE b18.targets(target_key text PRIMARY KEY,target_role name UNIQUE NOT NULL,instance_id text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,target_class text NOT NULL CHECK(target_class='database_runtime_principal'));
CREATE TABLE b18.intents(intent_id uuid PRIMARY KEY,target_key text NOT NULL,target_class text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,action text NOT NULL,reason text NOT NULL,action_digest text NOT NULL,approved_digest text NOT NULL,requester uuid NOT NULL,approver uuid NOT NULL,status text NOT NULL,expires_at timestamptz NOT NULL,fenced_at timestamptz);
CREATE TABLE b18.fence_audit(event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,intent_id uuid NOT NULL,target_key text NOT NULL,target_role name NOT NULL,instance_id text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,requester uuid NOT NULL,approver uuid NOT NULL,operator uuid NOT NULL,action_digest text NOT NULL,login_disabled boolean NOT NULL,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp());

INSERT INTO b18.principals VALUES('$operator','$operator_id','fence_operator','$tenant_id');
INSERT INTO b18.targets VALUES('$target_key','$target','$instance_id','test','$tenant_id','database_runtime_principal');
INSERT INTO b18.targets VALUES('synthetic-inflight-$suffix','$inflight_target','$instance_id','test','$tenant_id','database_runtime_principal');
INSERT INTO b18.intents VALUES
 ('b18b2000-0000-4000-8000-000000000001','$target_key','database_runtime_principal','test','$tenant_id','revoke_database_runtime_principal','approved synthetic runtime revocation','$suffix-approved-digest','$suffix-approved-digest','$requester_id','$approver_id','approved',clock_timestamp()+interval '15 minutes',NULL),
 ('b18b2000-0000-4000-8000-000000000002','$target_key','database_runtime_principal','test','$tenant_id','revoke_database_runtime_principal','pending synthetic runtime revocation','$suffix-pending-digest','$suffix-pending-digest','$requester_id','$approver_id','pending',clock_timestamp()+interval '15 minutes',NULL),
 ('b18b2000-0000-4000-8000-000000000003','$target_key','database_runtime_principal','production','$tenant_id','revoke_database_runtime_principal','wrong environment synthetic revocation','$suffix-production-digest','$suffix-production-digest','$requester_id','$approver_id','approved',clock_timestamp()+interval '15 minutes',NULL),
 ('b18b2000-0000-4000-8000-000000000004','$target_key','database_runtime_principal','test','$tenant_id','revoke_database_runtime_principal','expired synthetic runtime revocation','$suffix-expired-digest','$suffix-expired-digest','$requester_id','$approver_id','approved',clock_timestamp()-interval '1 second',NULL),
 ('b18b2000-0000-4000-8000-000000000005','$target_key','database_runtime_principal','test','$tenant_id','revoke_database_runtime_principal','digest mismatch synthetic revocation','$suffix-action-digest','$suffix-other-digest','$requester_id','$approver_id','approved',clock_timestamp()+interval '15 minutes',NULL),
 ('b18b2000-0000-4000-8000-000000000006','synthetic-inflight-$suffix','database_runtime_principal','test','$tenant_id','revoke_database_runtime_principal','paused SCRAM authentication race probe','$suffix-inflight-digest','$suffix-inflight-digest','$requester_id','$approver_id','approved',clock_timestamp()+interval '15 minutes',NULL);

GRANT SELECT ON b18.principals,b18.targets,b18.intents TO "$fence_owner";
GRANT UPDATE(status,fenced_at) ON b18.intents TO "$fence_owner";
GRANT INSERT ON b18.fence_audit TO "$fence_owner";
GRANT USAGE,SELECT ON SEQUENCE b18.fence_audit_event_id_seq TO "$fence_owner";

CREATE FUNCTION b18.fence_runtime_principal(p_intent_id uuid)
RETURNS TABLE(target_role name,login_disabled boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path=pg_catalog,b18 SET row_security=on AS \$f\$
DECLARE p b18.principals%ROWTYPE;i b18.intents%ROWTYPE;t b18.targets%ROWTYPE;can_login boolean;
BEGIN
 SELECT * INTO STRICT p FROM b18.principals WHERE login_role=session_user;
 IF p.kind<>'fence_operator' OR current_user<>pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc WHERE oid='b18.fence_runtime_principal(uuid)'::regprocedure)) THEN
  RAISE EXCEPTION 'B18_OPERATOR_OR_OWNER_CONTEXT_DENIED' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT i FROM b18.intents WHERE intent_id=p_intent_id FOR UPDATE;
 IF i.status<>'approved' OR i.expires_at<=clock_timestamp() OR i.environment<>'test'
    OR i.target_class<>'database_runtime_principal' OR i.action<>'revoke_database_runtime_principal'
    OR i.approved_digest IS DISTINCT FROM i.action_digest OR i.requester=i.approver
    OR i.tenant_id<>p.tenant_id THEN
  RAISE EXCEPTION 'B18_INTENT_NOT_FENCEABLE' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT t FROM b18.targets WHERE target_key=i.target_key;
 IF t.environment<>i.environment OR t.tenant_id<>i.tenant_id OR t.target_class<>i.target_class
    OR t.instance_id<>'$instance_id' THEN
  RAISE EXCEPTION 'B18_PROTECTED_TARGET_MAPPING_MISMATCH' USING ERRCODE='42501';
 END IF;
 EXECUTE format('ALTER ROLE %I NOLOGIN',t.target_role);
 SELECT rolcanlogin INTO STRICT can_login FROM pg_catalog.pg_roles WHERE rolname=t.target_role;
 IF can_login IS DISTINCT FROM false THEN RAISE EXCEPTION 'B18_LOGIN_FENCE_READBACK_FAILED' USING ERRCODE='55000'; END IF;
 UPDATE b18.intents SET status='fenced',fenced_at=clock_timestamp() WHERE intent_id=p_intent_id AND status='approved';
 IF NOT FOUND THEN RAISE EXCEPTION 'B18_FENCE_CLAIM_RACE' USING ERRCODE='40001'; END IF;
 INSERT INTO b18.fence_audit(intent_id,target_key,target_role,instance_id,environment,tenant_id,requester,approver,operator,action_digest,login_disabled)
 VALUES(i.intent_id,t.target_key,t.target_role,t.instance_id,i.environment,i.tenant_id,i.requester,i.approver,p.principal_id,i.action_digest,true);
 target_role:=t.target_role;login_disabled:=true;RETURN NEXT;
END
\$f\$;
ALTER FUNCTION b18.fence_runtime_principal(uuid) OWNER TO "$fence_owner";
REVOKE ALL ON FUNCTION b18.fence_runtime_principal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION b18.fence_runtime_principal(uuid) TO "$operator";

DO \$assert\$
BEGIN
 IF NOT (SELECT rolcreaterole AND NOT rolsuper AND NOT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='$fence_owner') THEN
  RAISE EXCEPTION 'B18 fence owner attributes incorrect';
 END IF;
 IF NOT pg_has_role('$fence_owner','$target','MEMBER') OR pg_has_role('$fence_owner','$target','USAGE') THEN
  RAISE EXCEPTION 'B18 target-role membership must be admin-only, not inheritable';
 END IF;
 IF pg_has_role('$fence_owner','pg_signal_backend','MEMBER') OR pg_has_role('$fence_owner','pg_read_all_stats','MEMBER') THEN
  RAISE EXCEPTION 'B18 fence owner has unrelated signal/statistics capability';
 END IF;
 IF has_table_privilege('$operator','b18.intents','SELECT') OR has_table_privilege('$operator','b18.targets','SELECT')
    OR has_table_privilege('$operator','b18.fence_audit','INSERT')
    OR has_function_privilege('$operator','b18.fence_runtime_principal(uuid)','EXECUTE') IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'B18 operator grants incorrect';
 END IF;
END
\$assert\$;
SQL

# Establish one live target backend before the controlled fence.
PGPASSWORD="$target_pw" PGAPPNAME=b18_target_session psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$target" -d "$PGDATABASE" -c "SELECT pg_sleep(120);" >"$client_log" 2>&1 &
client_pid=$!
count=0
for attempt in {1..100}; do
 count="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='$target' AND application_name='b18_target_session' AND state='active'")"
 [[ "$count" == "1" ]] && break
 sleep 0.1
done
[[ "$count" == "1" ]] || { cat "$client_log"; echo "B18 failure: target backend not established" >&2; exit 1; }

# The application operator cannot alter the role directly or assume the fence owner.
if PGPASSWORD="$operator_pw" psql -X -h "$PGHOST" -U "$operator" -d "$PGDATABASE" -c "ALTER ROLE \"$target\" NOLOGIN" >/dev/null 2>&1; then
 echo "B18 failure: operator directly altered target role" >&2; exit 1
fi
if PGPASSWORD="$operator_pw" psql -X -h "$PGHOST" -U "$operator" -d "$PGDATABASE" -c "SET ROLE \"$fence_owner\"" >/dev/null 2>&1; then
 echo "B18 failure: operator assumed fence owner" >&2; exit 1
if "${admin[@]}" -c "SET ROLE \"$fence_owner\"; SET ROLE \"$target\";" >/dev/null 2>&1; then
 echo "B18 failure: fence owner assumed target role despite SET FALSE" >&2; exit 1
fi
fi

# Invalid intents fail closed without changing LOGIN.
for spec in "b18b2000-0000-4000-8000-000000000002" "b18b2000-0000-4000-8000-000000000003" "b18b2000-0000-4000-8000-000000000004" "b18b2000-0000-4000-8000-000000000005"; do
 if PGPASSWORD="$operator_pw" psql -X -h "$PGHOST" -U "$operator" -d "$PGDATABASE" -c "SELECT * FROM b18.fence_runtime_principal('$spec')" >/dev/null 2>&1; then
  echo "B18 failure: invalid intent was fenced: $spec" >&2; exit 1
 fi
done
[[ "$("${admin[@]}" -At -c "SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='$target'")" == "t" ]] || {
 echo "B18 failure: rejected intent changed target LOGIN state" >&2; exit 1;
}

# Approved intent invokes the narrowly exposed SECURITY DEFINER fence controller.
fence_result="$(PGPASSWORD="$operator_pw" psql -X -At -F '|' -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$operator" -d "$PGDATABASE" -c "SELECT * FROM b18.fence_runtime_principal('b18b2000-0000-4000-8000-000000000001')")"
[[ "$fence_result" == "$target|t" ]] || { echo "B18 failure: unexpected fence receipt: $fence_result" >&2; exit 1; }
[[ "$("${admin[@]}" -At -c "SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='$target'")" == "f" ]] || {
 echo "B18 failure: target LOGIN remains enabled" >&2; exit 1;
}
[[ "$("${admin[@]}" -At -c "SELECT status FROM b18.intents WHERE intent_id='b18b2000-0000-4000-8000-000000000001'")" == "fenced" ]] || {
 echo "B18 failure: intent state not fenced" >&2; exit 1;
}
[[ "$("${admin[@]}" -At -c "SELECT count(*) FROM b18.fence_audit WHERE intent_id='b18b2000-0000-4000-8000-000000000001' AND login_disabled")" == "1" ]] || {
 echo "B18 failure: fence audit receipt missing" >&2; exit 1;
}

# NOLOGIN blocks a fresh login while the already-established backend remains alive.
if PGPASSWORD="$target_pw" psql -X -h "$PGHOST" -U "$target" -d "$PGDATABASE" -c "SELECT 1" >/dev/null 2>&1; then
 echo "B18 failure: new login succeeded after fence" >&2; exit 1
fi
existing="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='$target' AND application_name='b18_target_session' AND state='active'")"
[[ "$existing" == "1" ]] || { echo "B18 failure: fence unexpectedly removed the existing session" >&2; exit 1; }

# Pause a second SCRAM authentication exchange after its server challenge,
# fence that role through the approved API, then resume the password proof.
B18_OPERATOR_USER="$operator" B18_OPERATOR_PASSWORD="$operator_pw" B18_TARGET_ROLE="$inflight_target" B18_TARGET_PASSWORD="$inflight_pw" B18_INTENT_ID="b18b2000-0000-4000-8000-000000000006" node apps/platform/database/tests/postgres-scram-inflight-auth-b18-prototype.mjs
[[ "$("${admin[@]}" -At -c "SELECT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname='$inflight_target'")" == "f" ]] || { echo "B18 failure: in-flight target was not fenced" >&2; exit 1; }
[[ "$("${admin[@]}" -At -c "SELECT status FROM b18.intents WHERE intent_id='b18b2000-0000-4000-8000-000000000006'")" == "fenced" ]] || { echo "B18 failure: in-flight intent did not reach fenced state" >&2; exit 1; }
[[ "$("${admin[@]}" -At -c "SELECT count(*) FROM b18.fence_audit WHERE intent_id='b18b2000-0000-4000-8000-000000000006'")" == "1" ]] || { echo "B18 failure: in-flight fence audit missing" >&2; exit 1; }

echo "B18 FENCE PASS: SECURITY DEFINER CREATEROLE owner applied NOLOGIN only to the approved registry-mapped target; operator could not ALTER ROLE or SET ROLE; invalid intents failed closed; read-back and audit succeeded; new login rejected while existing backend remained."
echo "LIMITATION: disposable PostgreSQL 16 fence-controller and paused-SCRAM experiment only. Fence owner has broad underlying CREATEROLE authority; the function wrapper is a high-trust boundary, not a narrow PostgreSQL grant. The mid-handshake result is an observed single-path experiment, not a universal authentication barrier. No ingress/pooler inventory, repeated stable-drain protocol, multi-instance fleet coverage, credential rotation or production authority is established."
