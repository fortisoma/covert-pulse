#!/usr/bin/env bash
set -euo pipefail
: "\${PGHOST:?}" "\${PGUSER:?}" "\${PGDATABASE:?}" "\${PGPASSWORD:?}"
admin=(psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$PGUSER" -d "$PGDATABASE")
public_stats_select="$("${admin[@]}" -At -c "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE n.nspname='pg_catalog' AND c.relname='pg_stat_activity' AND a.grantee=0 AND a.privilege_type='SELECT')")"
s="$(openssl rand -hex 6)"
req="b17_req_$s"; app="b17_app_$s"; selfapp="b17_selfapp_$s"; cross="b17_cross_$s"; reg="b17_reg_$s"; target="b17_runtime_$s"
po="b17_principal_owner_$s"; ao="b17_authority_owner_$s"; do="b17_discovery_owner_$s"; ro="b17_registration_owner_$s"; so="b17_signal_owner_$s"
rp="$(openssl rand -hex 24)"; sp="$(openssl rand -hex 24)"; ap="$(openssl rand -hex 24)"; cp="$(openssl rand -hex 24)"; gp="$(openssl rand -hex 24)"; tp="$(openssl rand -hex 24)"
o1="$(mktemp)"; o2="$(mktemp)"; c1=""; c2=""
ta="b17b0000-0000-4000-8000-000000000001"; tb="b17b0000-0000-4000-8000-000000000002"
key="synthetic-runtime"; instance="synthetic-pg16-instance"
cleanup(){
 for p in "$c1" "$c2"; do if [[ -n "$p" ]] && kill -0 "$p" 2>/dev/null; then kill "$p" 2>/dev/null || true; wait "$p" 2>/dev/null || true; fi; done
 rm -f "$o1" "$o2"
 "${admin[@]}" >/dev/null 2>&1 <<SQL || true
DROP SCHEMA IF EXISTS b17 CASCADE;
REVOKE pg_read_all_stats FROM "$do";
REVOKE pg_signal_backend FROM "$so";
REVOKE SELECT ON pg_catalog.pg_stat_activity FROM "$do";
DROP ROLE IF EXISTS "$req","$app","$selfapp","$cross","$reg","$target","$po","$ao","$do","$ro","$so";
SQL
  if [[ "$public_stats_select" == "t" ]]; then "${admin[@]}" -c "GRANT SELECT ON pg_catalog.pg_stat_activity TO PUBLIC" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

"${admin[@]}" -v rp="$rp" -v sp="$sp" -v ap="$ap" -v cp="$cp" -v gp="$gp" -v tp="$tp" <<SQL
CREATE ROLE "$po" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$ao" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$do" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$ro" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$so" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT pg_read_all_stats TO "$do"; GRANT pg_signal_backend TO "$so";
GRANT SELECT ON pg_catalog.pg_stat_activity TO "$do";
CREATE ROLE "$req" LOGIN PASSWORD :'rp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$selfapp" LOGIN PASSWORD :'sp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$app" LOGIN PASSWORD :'ap' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$cross" LOGIN PASSWORD :'cp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$reg" LOGIN PASSWORD :'gp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE ROLE "$target" LOGIN PASSWORD :'tp' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
CREATE SCHEMA b17 AUTHORIZATION postgres; REVOKE ALL ON SCHEMA b17 FROM PUBLIC;
REVOKE SELECT ON pg_catalog.pg_stat_activity FROM PUBLIC;
GRANT CREATE ON SCHEMA b17 TO "$po","$ao","$do","$ro";
GRANT USAGE ON SCHEMA b17 TO "$req","$app","$selfapp","$cross","$reg","$ao","$ro","$do","$so";
CREATE TABLE b17.principals(login_role name PRIMARY KEY,principal_id uuid NOT NULL,kind text NOT NULL,tenant_id uuid NOT NULL);
ALTER TABLE b17.principals OWNER TO "$po";
INSERT INTO b17.principals VALUES
 ('$req','b17b1000-0000-4000-8000-000000000001','requester','$ta'),
 ('$app','b17b1000-0000-4000-8000-000000000002','approver','$ta'),
 ('$selfapp','b17b1000-0000-4000-8000-000000000001','approver','$ta'),
 ('$cross','b17b1000-0000-4000-8000-000000000003','approver','$tb'),
 ('$reg','b17b1000-0000-4000-8000-000000000004','registrar','$ta');
CREATE TABLE b17.targets(target_key text PRIMARY KEY,target_role name UNIQUE NOT NULL,instance_id text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,target_class text NOT NULL CHECK(target_class='database_runtime_principal'));
ALTER TABLE b17.targets OWNER TO "$po";
INSERT INTO b17.targets VALUES ('$key','$target','$instance','test','$ta','database_runtime_principal');
CREATE TABLE b17.intents(intent_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),target_key text NOT NULL,
 target_class text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,reason text NOT NULL,
 action_digest text NOT NULL,approved_digest text,idempotency_key text NOT NULL,requester uuid NOT NULL,approver uuid,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','registered')),
 expires_at timestamptz NOT NULL DEFAULT(clock_timestamp()+interval '15 minutes'),
 registered_at timestamptz,registration_key text,backend_count integer NOT NULL DEFAULT 0,UNIQUE(tenant_id,requester,idempotency_key));
ALTER TABLE b17.intents OWNER TO "$ao";
CREATE TABLE b17.queue(backend_pid integer PRIMARY KEY,backend_start timestamptz NOT NULL,target_role name NOT NULL,
 target_datid oid NOT NULL,target_database name NOT NULL,instance_id text NOT NULL,target_key text NOT NULL,intent_id uuid NOT NULL);
ALTER TABLE b17.queue OWNER TO postgres;
CREATE TABLE b17.audit(event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,intent_id uuid NOT NULL,target_key text NOT NULL,
 target_role name NOT NULL,instance_id text NOT NULL,environment text NOT NULL,tenant_id uuid NOT NULL,
 requester uuid NOT NULL,approver uuid NOT NULL,registrar uuid NOT NULL,action_digest text NOT NULL,
 backend_count integer NOT NULL,registration_key text NOT NULL,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp());
ALTER TABLE b17.audit OWNER TO postgres;
CREATE FUNCTION b17.force_audit_failure() RETURNS trigger LANGUAGE plpgsql AS \$f\$ BEGIN RAISE EXCEPTION 'B17_FORCED_AUDIT_FAILURE'; END \$f\$;
GRANT SELECT ON b17.principals,b17.targets TO "$ao","$ro","$do";
GRANT SELECT,INSERT,UPDATE ON b17.intents TO "$ao";
GRANT SELECT ON b17.intents TO "$ro";
GRANT UPDATE(status,registered_at,registration_key,backend_count) ON b17.intents TO "$ro";
GRANT INSERT ON b17.queue,b17.audit TO "$ro";
GRANT USAGE,SELECT ON SEQUENCE b17.audit_event_id_seq TO "$ro";
GRANT SELECT(backend_pid,backend_start,target_role,target_datid,target_database,instance_id,target_key,intent_id),DELETE ON b17.queue TO "$so";

CREATE FUNCTION b17.request(p_key text,p_reason text,p_idem text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b17 SET row_security=on AS \$f\$
DECLARE p b17.principals%ROWTYPE;t b17.targets%ROWTYPE;z uuid;d text;
BEGIN
 SELECT * INTO STRICT p FROM b17.principals WHERE login_role=session_user;
 IF p.kind<>'requester' THEN RAISE EXCEPTION 'B17_REQUESTER_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT t FROM b17.targets WHERE target_key=p_key;
 IF t.tenant_id<>p.tenant_id OR length(btrim(p_reason))<10 OR length(p_idem)<8 THEN RAISE EXCEPTION 'B17_INVALID_SCOPE_OR_INTENT' USING ERRCODE='42501'; END IF;
 d:=md5(concat_ws('|',t.target_key,t.target_role,t.instance_id,t.environment,t.tenant_id,p_reason,'database_runtime_principal'));
 INSERT INTO b17.intents(target_key,target_class,environment,tenant_id,reason,action_digest,idempotency_key,requester)
 VALUES(t.target_key,t.target_class,t.environment,t.tenant_id,p_reason,d,p_idem,p.principal_id)
 ON CONFLICT(tenant_id,requester,idempotency_key) DO NOTHING RETURNING intent_id INTO z;
 IF z IS NULL THEN SELECT intent_id INTO STRICT z FROM b17.intents WHERE tenant_id=t.tenant_id AND requester=p.principal_id AND idempotency_key=p_idem AND target_key=p_key AND reason=p_reason AND action_digest=d; END IF;
 RETURN z;
END \$f\$;
ALTER FUNCTION b17.request(text,text,text) OWNER TO "$ao";
REVOKE ALL ON FUNCTION b17.request(text,text,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION b17.request(text,text,text) TO "$req";

CREATE FUNCTION b17.approve(p_id uuid,p_expected_digest text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b17 SET row_security=on AS \$f\$
DECLARE p b17.principals%ROWTYPE;i b17.intents%ROWTYPE;
BEGIN
 SELECT * INTO STRICT p FROM b17.principals WHERE login_role=session_user;
 IF p.kind<>'approver' THEN RAISE EXCEPTION 'B17_APPROVER_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT i FROM b17.intents WHERE intent_id=p_id FOR UPDATE;
 IF p.tenant_id<>i.tenant_id OR p.principal_id=i.requester THEN RAISE EXCEPTION 'B17_APPROVAL_SCOPE_OR_SEPARATION_DENIED' USING ERRCODE='42501'; END IF;
 IF p_expected_digest IS NULL OR p_expected_digest<>i.action_digest THEN RAISE EXCEPTION 'B17_APPROVAL_DIGEST_MISMATCH' USING ERRCODE='42501'; END IF;
 IF i.status<>'pending' OR i.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'B17_NOT_APPROVABLE' USING ERRCODE='55000'; END IF;
 UPDATE b17.intents SET status='approved',approver=p.principal_id,approved_digest=p_expected_digest WHERE intent_id=p_id; RETURN p_id;
END \$f\$;
ALTER FUNCTION b17.approve(uuid,text) OWNER TO "$ao";
REVOKE ALL ON FUNCTION b17.approve(uuid,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION b17.approve(uuid,text) TO "$app","$cross","$selfapp";

-- pg_read_all_stats is isolated in a NOLOGIN verifier. It returns only the
-- live backend tuple and is callable by the registration function owner only.
CREATE FUNCTION b17.discover(p_role name,p_instance text)
RETURNS TABLE(pid integer,started timestamptz,role_name name,dbid oid,dbname name)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path=pg_catalog,b17 AS \$f\$
BEGIN
 IF current_user<>pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc WHERE oid='b17.discover(name,text)'::regprocedure)) THEN RAISE EXCEPTION 'B17_DISCOVERY_CALLER_DENIED' USING ERRCODE='42501'; END IF;
 IF NOT EXISTS(SELECT 1 FROM b17.targets WHERE target_role=p_role AND instance_id=p_instance) THEN RAISE EXCEPTION 'B17_INSTANCE_SCOPE_MISMATCH' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT a.pid,a.backend_start,a.usename,a.datid,a.datname
 FROM pg_catalog.pg_stat_activity a WHERE a.usename=p_role ORDER BY a.pid;
END \$f\$;
ALTER FUNCTION b17.discover(name,text) OWNER TO "$do";
REVOKE ALL ON FUNCTION b17.discover(name,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION b17.discover(name,text) TO "$ro";

CREATE FUNCTION b17.register(p_id uuid,p_key text) RETURNS TABLE(receipt text,backends integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b17 SET row_security=on AS \$f\$
DECLARE p b17.principals%ROWTYPE;i b17.intents%ROWTYPE;t b17.targets%ROWTYPE;n integer;
BEGIN
 SELECT * INTO STRICT p FROM b17.principals WHERE login_role=session_user;
 IF p.kind<>'registrar' OR current_user<>pg_get_userbyid((SELECT proowner FROM pg_catalog.pg_proc WHERE oid='b17.register(uuid,text)'::regprocedure)) THEN RAISE EXCEPTION 'B17_REGISTRAR_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT i FROM b17.intents WHERE intent_id=p_id FOR UPDATE;
 IF i.status='registered' THEN
  IF i.registration_key<>p_key THEN RAISE EXCEPTION 'B17_IDEMPOTENCY_CONFLICT' USING ERRCODE='22023'; END IF;
  n:=i.backend_count; receipt:=p_key;backends:=n;RETURN NEXT;RETURN;
 END IF;
 IF i.status<>'approved' OR i.expires_at<=clock_timestamp() OR i.environment<>'test' OR i.approved_digest IS DISTINCT FROM i.action_digest
 OR i.target_class<>'database_runtime_principal' OR i.tenant_id<>p.tenant_id THEN
  RAISE EXCEPTION 'B17_INTENT_NOT_REGISTERABLE' USING ERRCODE='42501';
 END IF;
 SELECT * INTO STRICT t FROM b17.targets WHERE target_key=i.target_key;
 IF t.environment<>i.environment OR t.tenant_id<>i.tenant_id OR t.instance_id<>'$instance'
 OR t.target_class<>i.target_class OR (SELECT rolcanlogin FROM pg_roles WHERE rolname=t.target_role) IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'B17_TARGET_MAPPING_OR_FENCE_INVALID' USING ERRCODE='42501';
 END IF;
 INSERT INTO b17.queue(backend_pid,backend_start,target_role,target_datid,target_database,instance_id,target_key,intent_id)
 SELECT d.pid,d.started,d.role_name,d.dbid,d.dbname,t.instance_id,t.target_key,i.intent_id
 FROM b17.discover(t.target_role,t.instance_id) d;
 GET DIAGNOSTICS n=ROW_COUNT;
 IF n=0 THEN RAISE EXCEPTION 'B17_NO_BACKENDS' USING ERRCODE='55000'; END IF;
 UPDATE b17.intents SET status='registered',registered_at=clock_timestamp(),registration_key=p_key,backend_count=n WHERE intent_id=p_id AND status='approved';
 IF NOT FOUND THEN RAISE EXCEPTION 'B17_CLAIM_RACE' USING ERRCODE='40001'; END IF;
 INSERT INTO b17.audit(intent_id,target_key,target_role,instance_id,environment,tenant_id,requester,approver,registrar,action_digest,backend_count,registration_key)
 VALUES(i.intent_id,t.target_key,t.target_role,t.instance_id,i.environment,i.tenant_id,i.requester,i.approver,p.principal_id,i.action_digest,n,p_key);
 receipt:=p_key;backends:=n;RETURN NEXT;
END \$f\$;
ALTER FUNCTION b17.register(uuid,text) OWNER TO "$ro";
REVOKE ALL ON FUNCTION b17.register(uuid,text) FROM PUBLIC; GRANT EXECUTE ON FUNCTION b17.register(uuid,text) TO "$reg";
REVOKE CREATE ON SCHEMA b17 FROM "$po","$ao","$do","$ro";

DO \$assert\$
BEGIN
 IF pg_has_role('$ro','pg_read_all_stats','MEMBER') OR pg_has_role('$ro','pg_signal_backend','MEMBER')
 OR pg_has_role('$do','pg_signal_backend','MEMBER') OR pg_has_role('$do','pg_monitor','MEMBER')
 OR pg_has_role('$so','pg_read_all_stats','MEMBER') THEN RAISE EXCEPTION 'B17 role separation failure'; END IF;
 IF has_table_privilege('$ro','b17.queue','SELECT') OR has_table_privilege('$ro','b17.queue','UPDATE')
 OR has_table_privilege('$ro','b17.queue','DELETE') OR NOT has_table_privilege('$ro','b17.queue','INSERT')
 OR has_table_privilege('$do','b17.queue','INSERT') OR has_table_privilege('$so','b17.queue','INSERT') THEN
 RAISE EXCEPTION 'B17 queue grants incorrect'; END IF;
 IF has_function_privilege('$reg','b17.discover(name,text)','EXECUTE')
 OR has_table_privilege('$reg','b17.intents','SELECT') OR has_table_privilege('$reg','b17.queue','SELECT') THEN
 RAISE EXCEPTION 'B17 registrar direct access unexpectedly granted'; END IF;
 IF has_table_privilege('$ro','b17.intents','UPDATE') THEN RAISE EXCEPTION 'B17 registration owner has broad intent update'; END IF;
END \$assert\$;
SQL

# Create two sessions first; only the disposable administrator can fence LOGIN.
PGPASSWORD="$tp" PGAPPNAME=b17_target_one psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$target" -d "$PGDATABASE" -c "SELECT pg_sleep(120);" >"$o1" 2>&1 & c1=$!
PGPASSWORD="$tp" PGAPPNAME=b17_target_two psql -X -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$target" -d "$PGDATABASE" -c "SELECT pg_sleep(120);" >"$o2" 2>&1 & c2=$!
count=0
for i in {1..100}; do count="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_stat_activity WHERE usename='$target' AND application_name IN ('b17_target_one','b17_target_two') AND state='active';")"; [[ "$count" == "2" ]] && break; sleep .1; done
[[ "$count" == "2" ]] || { cat "$o1" "$o2"; echo "B17 failure: target sessions not established" >&2; exit 1; }
"${admin[@]}" -c "ALTER ROLE \"$target\" NOLOGIN" >/dev/null
if PGPASSWORD="$tp" psql -X -h "$PGHOST" -U "$target" -d "$PGDATABASE" -c "SELECT 1" >/dev/null 2>&1; then echo "B17 failure: NOLOGIN fence failed" >&2; exit 1; fi

request(){ PGPASSWORD="$rp" psql -X -At -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$req" -d "$PGDATABASE" -c "SELECT b17.request('$key','Approved synthetic runtime-principal revocation','$1')"; }
approve(){ PGPASSWORD="$ap" psql -X -At -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$app" -d "$PGDATABASE" -c "SELECT b17.approve('$1','$2')"; }
register(){ PGPASSWORD="$gp" psql -X -At -F '|' -v ON_ERROR_STOP=1 -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$1','$2')"; }

id="$(request self-key-0001)"
if PGPASSWORD="$sp" psql -X -h "$PGHOST" -U "$selfapp" -d "$PGDATABASE" -c "SELECT b17.approve('$id','invalid-digest')" >/dev/null 2>&1; then echo "B17 failure: same-principal self-approval" >&2; exit 1; fi
if PGPASSWORD="$cp" psql -X -h "$PGHOST" -U "$cross" -d "$PGDATABASE" -c "SELECT b17.approve('$id','invalid-digest')" >/dev/null 2>&1; then echo "B17 failure: cross-tenant approval" >&2; exit 1; fi
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$id','unapproved-key')" >/dev/null 2>&1; then echo "B17 failure: unapproved registration" >&2; exit 1; fi
digest="$("${admin[@]}" -At -c "SELECT action_digest FROM b17.intents WHERE intent_id='$id'")"
if PGPASSWORD="$ap" psql -X -h "$PGHOST" -U "$app" -d "$PGDATABASE" -c "SELECT b17.approve('$id','wrong-digest')" >/dev/null 2>&1; then echo "B17 failure: altered approval digest accepted" >&2; exit 1; fi
approve "$id" "$digest" >/dev/null
"${admin[@]}" -c "UPDATE b17.intents SET environment='production' WHERE intent_id='$id'" >/dev/null
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$id','wrong-env-key')" >/dev/null 2>&1; then echo "B17 failure: wrong environment accepted" >&2; exit 1; fi
"${admin[@]}" -c "UPDATE b17.intents SET environment='test',expires_at=clock_timestamp()-interval '1 second' WHERE intent_id='$id'" >/dev/null
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$id','expired-key')" >/dev/null 2>&1; then echo "B17 failure: expired intent accepted" >&2; exit 1; fi

tamper_id="$(request digest-tamper-key-0004)"
tamper_digest="$("${admin[@]}" -At -c "SELECT action_digest FROM b17.intents WHERE intent_id='$tamper_id'")"
approve "$tamper_id" "$tamper_digest" >/dev/null
"${admin[@]}" -c "UPDATE b17.intents SET action_digest='post-approval-tampering' WHERE intent_id='$tamper_id'" >/dev/null
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$tamper_id','tampered-approval-key')" >/dev/null 2>&1; then
 echo "B17 failure: post-approval digest mutation accepted" >&2; exit 1
fi
[[ "$("${admin[@]}" -At -c "SELECT count(*) FROM b17.queue WHERE intent_id='$tamper_id'")" == "0" ]] || { echo "B17 failure: tampered approval created queue rows" >&2; exit 1; }

id="$(request runtime-key-0002)"; digest="$("${admin[@]}" -At -c "SELECT action_digest FROM b17.intents WHERE intent_id='$id'")"; approve "$id" "$digest" >/dev/null
result="$(register "$id" registration-key-0002)"
IFS='|' read -r receipt n <<< "$result"
[[ "$n" == "2" ]] || { echo "B17 failure: expected two discovered sessions, result=$result" >&2; exit 1; }
[[ "$("${admin[@]}" -At -c "SELECT count(*) FROM b17.queue WHERE intent_id='$id'")" == "2" ]] || { echo "B17 failure: queue count mismatch" >&2; exit 1; }
[[ "$("${admin[@]}" -At -c "SELECT count(*) FROM b17.audit WHERE intent_id='$id'")" == "1" ]] || { echo "B17 failure: audit count mismatch" >&2; exit 1; }
[[ "$(register "$id" registration-key-0002)" == "$result" ]] || { echo "B17 failure: exact retry mismatch" >&2; exit 1; }
"${admin[@]}" -c "DELETE FROM b17.queue WHERE intent_id='$id'" >/dev/null
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$id','altered-key')" >/dev/null 2>&1; then echo "B17 failure: changed idempotency key accepted" >&2; exit 1; fi
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.discover('$target','$instance')" >/dev/null 2>&1; then echo "B17 failure: registrar called discovery directly" >&2; exit 1; fi
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SET ROLE \"$ro\"" >/dev/null 2>&1; then echo "B17 failure: registrar assumed NOLOGIN owner" >&2; exit 1; fi
activity_privileges="$("${admin[@]}" -At -F '|' -c "SELECT has_table_privilege('$ro','pg_catalog.pg_stat_activity','SELECT'),has_table_privilege('$do','pg_catalog.pg_stat_activity','SELECT')")"
[[ "$activity_privileges" == "f|t" ]] || { echo "B17 failure: pg_stat_activity is not restricted to the discovery authority: $activity_privileges" >&2; exit 1; }
signal_memberships="$("${admin[@]}" -At -c "SELECT pg_has_role('$ro','pg_signal_backend','MEMBER') OR pg_has_role('$do','pg_signal_backend','MEMBER')")"
[[ "$signal_memberships" == "f" ]] || { echo "B17 failure: discovery or registration owner has signal authority" >&2; exit 1; }
if "${admin[@]}" -c "SET ROLE \"$so\"; INSERT INTO b17.queue VALUES(1,clock_timestamp(),'x',0,'x','x','x',gen_random_uuid())" >/dev/null 2>&1; then echo "B17 failure: signal owner inserted queue row" >&2; exit 1; fi

# Force an error after queue insertion and intent claim, at the audit append.
# The failed SECURITY DEFINER statement must roll back queue, intent claim and audit.
rollback_id="$(request rollback-key-0003)"; rollback_digest="$("${admin[@]}" -At -c "SELECT action_digest FROM b17.intents WHERE intent_id='$rollback_id'")"; approve "$rollback_id" "$rollback_digest" >/dev/null
"${admin[@]}" -c "CREATE TRIGGER b17_force_audit_failure BEFORE INSERT ON b17.audit FOR EACH ROW EXECUTE FUNCTION b17.force_audit_failure()" >/dev/null
rollback_output="$(mktemp)"
if PGPASSWORD="$gp" psql -X -h "$PGHOST" -U "$reg" -d "$PGDATABASE" -c "SELECT * FROM b17.register('$rollback_id','rollback-registration-0003')" >"$rollback_output" 2>&1; then
 echo "B17 failure: forced audit error did not abort registration" >&2; rm -f "$rollback_output"; exit 1
fi
if ! grep -q 'B17_FORCED_AUDIT_FAILURE' "$rollback_output"; then
 cat "$rollback_output" >&2; echo "B17 failure: registration failed before the forced audit trigger" >&2; rm -f "$rollback_output"; exit 1
fi
rm -f "$rollback_output"
"${admin[@]}" -c "DROP TRIGGER b17_force_audit_failure ON b17.audit" >/dev/null
rollback_state="$("${admin[@]}" -At -F '|' -c "SELECT status,backend_count,(SELECT count(*) FROM b17.queue WHERE intent_id='$rollback_id'),(SELECT count(*) FROM b17.audit WHERE intent_id='$rollback_id') FROM b17.intents WHERE intent_id='$rollback_id'")"
[[ "$rollback_state" == "approved|0|0|0" ]] || { echo "B17 failure: registration rollback left partial state: $rollback_state" >&2; exit 1; }

# Explicitly clean the disposable roles/schema and prove that the temporary
# pg_stat_activity ACL change has been restored to its original PUBLIC state.
cleanup
trap - EXIT
remaining_roles="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_catalog.pg_roles WHERE rolname IN ('$req','$app','$selfapp','$cross','$reg','$target','$po','$ao','$do','$ro','$so')")"
remaining_schema="$("${admin[@]}" -At -c "SELECT count(*) FROM pg_catalog.pg_namespace WHERE nspname='b17'")"
public_stats_after="$("${admin[@]}" -At -c "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL pg_catalog.aclexplode(COALESCE(c.relacl,pg_catalog.acldefault('r',c.relowner))) a WHERE n.nspname='pg_catalog' AND c.relname='pg_stat_activity' AND a.grantee=0 AND a.privilege_type='SELECT')")"
[[ "$remaining_roles" == "0" && "$remaining_schema" == "0" && "$public_stats_after" == "$public_stats_select" ]] || {
 echo "B17 failure: disposable cleanup incomplete (roles=$remaining_roles schema=$remaining_schema public_stats=$public_stats_after original=$public_stats_select)" >&2
 exit 1
}
echo "B17 CLEANUP PASS: synthetic roles/schema removed and original pg_stat_activity PUBLIC ACL restored."

echo "B17 PASS: dual-control runtime-principal intent; same-principal self/cross-tenant/unapproved/altered/post-approval-tampered/expired/wrong-environment rejection; disposable-admin NOLOGIN fence; constrained all-session discovery (2 sessions); caller supplies no PID or role; discovery/registration/signal privilege separation; idempotent registration, atomic queue/claim/audit rollback."
echo "LIMITATION: disposable PostgreSQL 16 prototype only. NOLOGIN fencing is performed by the disposable administrator; instance identity is synthetic; no in-flight authentication drain, repeated stable-drain loop, multi-instance fleet enumeration, pooler invalidation, credential rotation, atomic compare-and-signal or production authority is established. B16's separate identity-check/signal operations retain the documented PID-reuse race."
