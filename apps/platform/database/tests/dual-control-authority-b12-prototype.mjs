import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const env = process.env;
for (const key of ["PGHOST","PGUSER","PGPASSWORD","PGDATABASE"]) if (!env[key]) throw new Error("Missing disposable PostgreSQL setting: "+key);
const config={host:env.PGHOST,database:env.PGDATABASE,statement_timeout:10000,connectionTimeoutMillis:5000};
const admin=new Pool({...config,user:env.PGUSER,password:env.PGPASSWORD});
const tenantA=new Pool({...config,user:"b9_tenant_a",password:"b9_ci_tenant_a_only"});
const requester=new Pool({...config,user:"b12_requester",password:"b12_ci_requester_only"});
const approver=new Pool({...config,user:"b12_approver",password:"b12_ci_approver_only"});
const approver2=new Pool({...config,user:"b12_approver_two",password:"b12_ci_approver_two_only"});
const approverB=new Pool({...config,user:"b12_approver_b",password:"b12_ci_approver_b_only"});
const selfApprover=new Pool({...config,user:"b12_self_approver",password:"b12_ci_self_approver_only"});
const tenantAId="b9b90000-0000-4000-8000-000000000001";
const tenantBId="b9b90000-0000-4000-8000-000000000002";
const rowA="b9b90000-0000-4000-8000-000000000011";
const clients=[];
async function client(pool){const c=await pool.connect();clients.push(c);return c;}
async function pid(c){return (await c.query("SELECT pg_backend_pid() pid")).rows[0].pid;}
async function waitForLock(p){
  for(let i=0;i<200;i++){const r=await admin.query("SELECT wait_event_type,wait_event FROM pg_stat_activity WHERE pid=$1",[p]);if(r.rows[0]?.wait_event_type==="Lock"&&r.rows[0]?.wait_event==="advisory")return;await delay(25);}
  throw new Error("Expected advisory lock wait for backend "+p);
}
async function makeRequest(key,tenant=tenantAId,revoke=true,suspend=false,reason="Verified synthetic authority request"){
 return (await requester.query("SELECT b9.request_authority_change($1,$2,$3,$4,$5) id",[tenant,revoke,suspend,reason,key])).rows[0].id;
}
async function approve(pool,id){return pool.query("SELECT b9.approve_authority_change($1) id",[id]);}
async function payload(){return (await admin.query("SELECT payload FROM b9.enquiries WHERE id=$1",[rowA])).rows[0].payload;}
try{
 execFileSync("psql",["-v","ON_ERROR_STOP=1","-X","-f","apps/platform/database/tests/authenticated-login-api-b9-setup.sql"],{stdio:"inherit"});
 await admin.query("ALTER TABLE b9.tenant_identity ADD COLUMN membership_active boolean NOT NULL DEFAULT true, ADD COLUMN tenant_active boolean NOT NULL DEFAULT true");
 await admin.query("GRANT UPDATE(payload) ON b9.enquiries TO b9_api_owner");
 await admin.query("GRANT CREATE ON SCHEMA b9 TO b9_api_owner");
 await admin.query(String.raw`CREATE FUNCTION b9.mutate(p_id uuid,p_value text) RETURNS boolean
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b9 SET row_security=on AS $fn$
 DECLARE t uuid; allowed boolean; n integer;
 BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'B10_UNSUPPORTED_ISOLATION' USING ERRCODE='25001'; END IF;
  SELECT tenant_id INTO STRICT t FROM b9.tenant_identity WHERE login_role=session_user;
  PERFORM pg_advisory_xact_lock_shared(918273,1);
  SELECT membership_active AND tenant_active INTO STRICT allowed FROM b9.tenant_identity WHERE login_role=session_user;
  IF NOT allowed THEN RAISE EXCEPTION 'B10_AUTHORITY_DENIED' USING ERRCODE='42501'; END IF;
  UPDATE b9.enquiries SET payload=p_value WHERE id=p_id AND tenant_id=t;
  GET DIAGNOSTICS n=ROW_COUNT; RETURN n=1;
 END $fn$;
 ALTER FUNCTION b9.mutate(uuid,text) OWNER TO b9_api_owner;
 REVOKE ALL ON FUNCTION b9.mutate(uuid,text) FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION b9.mutate(uuid,text) TO b9_tenant_a,b9_tenant_b;
 REVOKE CREATE ON SCHEMA b9 FROM b9_api_owner;

 CREATE ROLE b12_authority_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_principal_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_request_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_audit_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_requester LOGIN PASSWORD 'b12_ci_requester_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_approver LOGIN PASSWORD 'b12_ci_approver_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_approver_two LOGIN PASSWORD 'b12_ci_approver_two_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_approver_b LOGIN PASSWORD 'b12_ci_approver_b_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 CREATE ROLE b12_self_approver LOGIN PASSWORD 'b12_ci_self_approver_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
 GRANT USAGE ON SCHEMA b9 TO b12_authority_owner,b12_requester,b12_approver,b12_approver_two,b12_approver_b,b12_self_approver;
 GRANT CREATE ON SCHEMA b9 TO b12_authority_owner,b12_principal_owner,b12_request_owner,b12_audit_owner;

 CREATE TABLE b9.authority_principal(login_role name PRIMARY KEY,principal_id uuid NOT NULL,principal_kind text NOT NULL CHECK(principal_kind IN ('requester','approver')),tenant_id uuid NOT NULL);
 ALTER TABLE b9.authority_principal OWNER TO b12_principal_owner;
 INSERT INTO b9.authority_principal VALUES
 ('b12_requester','b12b0000-0000-4000-8000-000000000001','requester','b9b90000-0000-4000-8000-000000000001'),
 ('b12_approver','b12b0000-0000-4000-8000-000000000002','approver','b9b90000-0000-4000-8000-000000000001'),
 ('b12_approver_two','b12b0000-0000-4000-8000-000000000003','approver','b9b90000-0000-4000-8000-000000000001'),
 ('b12_approver_b','b12b0000-0000-4000-8000-000000000004','approver','b9b90000-0000-4000-8000-000000000002'),
 ('b12_self_approver','b12b0000-0000-4000-8000-000000000001','approver','b9b90000-0000-4000-8000-000000000001');

 CREATE TABLE b9.authority_requests(
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL,requester_principal_id uuid NOT NULL,
  revoke_membership boolean NOT NULL,suspend_tenant boolean NOT NULL,reason text NOT NULL,idempotency_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),expires_at timestamptz NOT NULL DEFAULT(clock_timestamp()+interval '15 minutes'),
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved')),approver_principal_id uuid,decided_at timestamptz,
  UNIQUE(tenant_id,requester_principal_id,idempotency_key),CHECK(revoke_membership OR suspend_tenant),
  CHECK((status='pending' AND approver_principal_id IS NULL AND decided_at IS NULL) OR (status='approved' AND approver_principal_id IS NOT NULL AND decided_at IS NOT NULL))
 );
 ALTER TABLE b9.authority_requests OWNER TO b12_request_owner;
 CREATE TABLE b9.authority_audit_events(
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,request_id uuid NOT NULL,tenant_id uuid NOT NULL,action text NOT NULL,
  requester_principal_id uuid NOT NULL,approver_principal_id uuid NOT NULL,reason text NOT NULL,idempotency_key text NOT NULL,
  prior_membership_active boolean NOT NULL,prior_tenant_active boolean NOT NULL,resulting_membership_active boolean NOT NULL,
  resulting_tenant_active boolean NOT NULL,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
 );
 ALTER TABLE b9.authority_audit_events OWNER TO b12_audit_owner;
 GRANT SELECT ON b9.authority_principal TO b12_authority_owner;
 GRANT SELECT,INSERT,UPDATE ON b9.authority_requests TO b12_authority_owner;
 GRANT INSERT ON b9.authority_audit_events TO b12_authority_owner;
 GRANT SELECT(tenant_id,membership_active,tenant_active),UPDATE(membership_active,tenant_active) ON b9.tenant_identity TO b12_authority_owner;

 CREATE FUNCTION b9.request_authority_change(p_tenant uuid,p_revoke boolean,p_suspend boolean,p_reason text,p_key text) RETURNS uuid
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b9 SET row_security=on AS $req$
 DECLARE principal b9.authority_principal%ROWTYPE; existing b9.authority_requests%ROWTYPE; result_id uuid;
 BEGIN
  SELECT * INTO STRICT principal FROM b9.authority_principal WHERE login_role=session_user;
  IF principal.principal_kind<>'requester' OR principal.tenant_id<>p_tenant THEN RAISE EXCEPTION 'B12_REQUESTER_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  IF NOT p_revoke AND NOT p_suspend THEN RAISE EXCEPTION 'B12_EMPTY_ACTION' USING ERRCODE='22023'; END IF;
  IF p_reason IS NULL OR length(btrim(p_reason))<10 OR length(p_reason)>500 THEN RAISE EXCEPTION 'B12_INVALID_REASON' USING ERRCODE='22023'; END IF;
  IF p_key IS NULL OR length(p_key)<8 OR length(p_key)>128 THEN RAISE EXCEPTION 'B12_INVALID_IDEMPOTENCY_KEY' USING ERRCODE='22023'; END IF;
  INSERT INTO b9.authority_requests(tenant_id,requester_principal_id,revoke_membership,suspend_tenant,reason,idempotency_key)
   VALUES(p_tenant,principal.principal_id,p_revoke,p_suspend,p_reason,p_key)
   ON CONFLICT(tenant_id,requester_principal_id,idempotency_key) DO NOTHING RETURNING request_id INTO result_id;
  IF result_id IS NULL THEN
   SELECT * INTO STRICT existing FROM b9.authority_requests WHERE tenant_id=p_tenant AND requester_principal_id=principal.principal_id AND idempotency_key=p_key;
   IF existing.revoke_membership<>p_revoke OR existing.suspend_tenant<>p_suspend OR existing.reason<>p_reason THEN RAISE EXCEPTION 'B12_IDEMPOTENCY_CONFLICT' USING ERRCODE='22023'; END IF;
   RETURN existing.request_id;
  END IF;
  RETURN result_id;
 END $req$;
 ALTER FUNCTION b9.request_authority_change(uuid,boolean,boolean,text,text) OWNER TO b12_authority_owner;
 REVOKE ALL ON FUNCTION b9.request_authority_change(uuid,boolean,boolean,text,text) FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION b9.request_authority_change(uuid,boolean,boolean,text,text) TO b12_requester;

 CREATE FUNCTION b9.approve_authority_change(p_id uuid) RETURNS uuid
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,b9 SET row_security=on AS $app$
 DECLARE principal b9.authority_principal%ROWTYPE; req b9.authority_requests%ROWTYPE;
  prior_m boolean; prior_t boolean; next_m boolean; next_t boolean;
 BEGIN
  IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'B12_UNSUPPORTED_ISOLATION' USING ERRCODE='25001'; END IF;
  SELECT * INTO STRICT principal FROM b9.authority_principal WHERE login_role=session_user;
  IF principal.principal_kind<>'approver' THEN RAISE EXCEPTION 'B12_APPROVER_REQUIRED' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(918273,1);
  SELECT * INTO STRICT req FROM b9.authority_requests WHERE request_id=p_id FOR UPDATE;
  IF req.tenant_id<>principal.tenant_id THEN RAISE EXCEPTION 'B12_APPROVER_SCOPE_DENIED' USING ERRCODE='42501'; END IF;
  IF req.requester_principal_id=principal.principal_id THEN RAISE EXCEPTION 'B12_SELF_APPROVAL_DENIED' USING ERRCODE='42501'; END IF;
  IF req.status<>'pending' THEN RAISE EXCEPTION 'B12_REQUEST_NOT_PENDING' USING ERRCODE='55000'; END IF;
  IF req.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'B12_REQUEST_EXPIRED' USING ERRCODE='55000'; END IF;
  SELECT membership_active,tenant_active INTO STRICT prior_m,prior_t FROM b9.tenant_identity WHERE tenant_id=req.tenant_id;
  IF (req.revoke_membership AND NOT prior_m) OR (req.suspend_tenant AND NOT prior_t) THEN RAISE EXCEPTION 'B12_AUTHORITY_ALREADY_REVOKED' USING ERRCODE='55000'; END IF;
  next_m:=CASE WHEN req.revoke_membership THEN false ELSE prior_m END;
  next_t:=CASE WHEN req.suspend_tenant THEN false ELSE prior_t END;
  IF req.revoke_membership AND req.suspend_tenant THEN UPDATE b9.tenant_identity SET membership_active=false,tenant_active=false WHERE tenant_id=req.tenant_id;
  ELSIF req.revoke_membership THEN UPDATE b9.tenant_identity SET membership_active=false WHERE tenant_id=req.tenant_id;
  ELSE UPDATE b9.tenant_identity SET tenant_active=false WHERE tenant_id=req.tenant_id; END IF;
  UPDATE b9.authority_requests SET status='approved',approver_principal_id=principal.principal_id,decided_at=clock_timestamp() WHERE request_id=p_id;
  INSERT INTO b9.authority_audit_events(request_id,tenant_id,action,requester_principal_id,approver_principal_id,reason,idempotency_key,prior_membership_active,prior_tenant_active,resulting_membership_active,resulting_tenant_active)
   VALUES(req.request_id,req.tenant_id,CASE WHEN req.revoke_membership AND req.suspend_tenant THEN 'revoke_membership_and_suspend_tenant' WHEN req.revoke_membership THEN 'revoke_membership' ELSE 'suspend_tenant' END,
    req.requester_principal_id,principal.principal_id,req.reason,req.idempotency_key,prior_m,prior_t,next_m,next_t);
  RETURN p_id;
 END $app$;
 ALTER FUNCTION b9.approve_authority_change(uuid) OWNER TO b12_authority_owner;
 REVOKE ALL ON FUNCTION b9.approve_authority_change(uuid) FROM PUBLIC;
 GRANT EXECUTE ON FUNCTION b9.approve_authority_change(uuid) TO b12_approver,b12_approver_two,b12_approver_b,b12_self_approver;
 REVOKE CREATE ON SCHEMA b9 FROM b12_authority_owner,b12_principal_owner,b12_request_owner,b12_audit_owner;`);

 const owners=["b12_authority_owner","b12_principal_owner","b12_request_owner","b12_audit_owner"];
 for(const role of owners){
  assert.equal((await admin.query("SELECT rolcanlogin FROM pg_roles WHERE rolname=$1",[role])).rows[0].rolcanlogin,false);
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=$1)",[role])).rows[0].n,0);
 }
 const registryOwner=(await admin.query("SELECT pg_get_userbyid(relowner) owner FROM pg_class WHERE oid='b9.authority_principal'::regclass")).rows[0].owner;
 assert.equal(registryOwner,"b12_principal_owner");
 assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname='b12_principal_owner')")).rows[0].n,0);
 for(const privilege of ["INSERT","UPDATE","DELETE","TRUNCATE"])
  assert.equal((await admin.query("SELECT has_table_privilege('b12_authority_owner','b9.authority_principal',$1) ok",[privilege])).rows[0].ok,false);
 const publicRegistryAccess=(await admin.query("SELECT count(*)::int n FROM pg_class c,LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE c.oid='b9.authority_principal'::regclass AND a.grantee=0")).rows[0].n;
 assert.equal(publicRegistryAccess,0);
 async function expectRegistryWriteDenied(sql,values=[]){
  const c=await admin.connect();
  try{await c.query("BEGIN");await c.query("SET LOCAL ROLE b12_authority_owner");await assert.rejects(c.query(sql,values),e=>e.code==="42501");}
  finally{try{await c.query("ROLLBACK");}catch{}c.release();}
 }
 await expectRegistryWriteDenied("INSERT INTO b9.authority_principal VALUES('b12_forged_login','b12b0000-0000-4000-8000-000000000099','approver',$1)",[tenantAId]);
 await expectRegistryWriteDenied("UPDATE b9.authority_principal SET principal_kind='approver' WHERE login_role='b12_requester'");
 await expectRegistryWriteDenied("DELETE FROM b9.authority_principal WHERE login_role='b12_requester'");
 const operatorRoles=["b12_requester","b12_approver","b12_approver_two","b12_approver_b","b12_self_approver"];
 for(const role of operatorRoles){
  const attrs=(await admin.query("SELECT rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolreplication FROM pg_roles WHERE rolname=$1",[role])).rows[0];
  assert.deepEqual(attrs,{rolcanlogin:true,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false});
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=$1)",[role])).rows[0].n,0);
  for(const table of ["b9.authority_principal","b9.authority_requests","b9.authority_audit_events","b9.tenant_identity","b9.enquiries"])
   for(const privilege of ["SELECT","INSERT","UPDATE","DELETE","TRUNCATE"])
    assert.equal((await admin.query("SELECT has_table_privilege($1,$2,$3) ok",[role,table,privilege])).rows[0].ok,false,role+" direct "+privilege+" "+table);
 }
 const grants=(await admin.query("SELECT has_table_privilege('b12_authority_owner','b9.authority_principal','SELECT') principal_read,has_table_privilege('b12_authority_owner','b9.authority_requests','SELECT') request_read,has_table_privilege('b12_authority_owner','b9.authority_requests','INSERT') request_insert,has_table_privilege('b12_authority_owner','b9.authority_requests','UPDATE') request_update,has_table_privilege('b12_authority_owner','b9.authority_audit_events','INSERT') audit_insert,has_table_privilege('b12_authority_owner','b9.authority_audit_events','UPDATE') audit_update,has_table_privilege('b12_authority_owner','b9.authority_audit_events','DELETE') audit_delete")).rows[0];
 assert.deepEqual(grants,{principal_read:true,request_read:true,request_insert:true,request_update:true,audit_insert:true,audit_update:false,audit_delete:false});
 for(const sig of ["b9.request_authority_change(uuid,boolean,boolean,text,text)","b9.approve_authority_change(uuid)"]){
  const fn=(await admin.query("SELECT pg_get_userbyid(proowner) owner,prosecdef,proconfig FROM pg_proc WHERE oid=$1::regprocedure",[sig])).rows[0];
  assert.equal(fn.owner,"b12_authority_owner");assert.equal(fn.prosecdef,true);assert.ok(fn.proconfig.some(x=>x.startsWith("search_path=pg_catalog")));assert.ok(fn.proconfig.includes("row_security=on"));
  const pub=(await admin.query("SELECT EXISTS(SELECT 1 FROM pg_proc p,LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid=$1::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') ok",[sig])).rows[0].ok;
  assert.equal(pub,false);
 }
 await assert.rejects(approver.query("SELECT b9.request_authority_change($1,true,false,'Valid reason for test','idem-approve-01')",[tenantAId]),e=>e.code==="42501");
 await assert.rejects(requester.query("SELECT b9.approve_authority_change(gen_random_uuid())"),e=>e.code==="42501");
 await requester.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.user_id','forged',false)",[tenantBId]);
 await assert.rejects(makeRequest("idem-cross-001",tenantBId),e=>e.code==="42501");
 await assert.rejects(makeRequest("idem-empty-001",tenantAId,false,false),e=>e.code==="22023");
 await assert.rejects(makeRequest("idem-short-01",tenantAId,true,false,"short"),e=>e.code==="22023");
 const firstId=await makeRequest("idem-key-0001");
 assert.equal(await makeRequest("idem-key-0001"),firstId);
 await assert.rejects(makeRequest("idem-key-0001",tenantAId,false,true),e=>e.code==="22023");
 await assert.rejects(approve(selfApprover,firstId),e=>e.code==="42501");
 await assert.rejects(approve(approverB,firstId),e=>e.code==="42501");
 const rollback=await client(approver);
 await rollback.query("BEGIN");await approve(rollback,firstId);await rollback.query("ROLLBACK");
 assert.equal((await admin.query("SELECT status FROM b9.authority_requests WHERE request_id=$1",[firstId])).rows[0].status,"pending");
 assert.equal((await admin.query("SELECT count(*)::int n FROM b9.authority_audit_events WHERE request_id=$1",[firstId])).rows[0].n,0);
 const concurrentId=await makeRequest("idem-key-0002");
 const concurrent=await Promise.allSettled([approve(approver,concurrentId),approve(approver2,concurrentId)]);
 assert.equal(concurrent.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(concurrent.filter(x=>x.status==="rejected"&&x.reason.code==="55000").length,1);
 assert.equal((await admin.query("SELECT count(*)::int n FROM b9.authority_audit_events WHERE request_id=$1",[concurrentId])).rows[0].n,1);
 await assert.rejects(approve(approver,concurrentId),e=>e.code==="55000");
 await admin.query("UPDATE b9.authority_requests SET expires_at=clock_timestamp()-interval '1 second' WHERE request_id=$1",[firstId]);
 await assert.rejects(approve(approver,firstId),e=>e.code==="55000");
 const event=(await admin.query("SELECT requester_principal_id,approver_principal_id,reason,idempotency_key,prior_membership_active,resulting_membership_active FROM b9.authority_audit_events WHERE request_id=$1",[concurrentId])).rows[0];
 assert.equal(event.requester_principal_id,"b12b0000-0000-4000-8000-000000000001");
 assert.ok(["b12b0000-0000-4000-8000-000000000002","b12b0000-0000-4000-8000-000000000003"].includes(event.approver_principal_id));
 assert.equal(event.reason,"Verified synthetic authority request");
 assert.equal(event.idempotency_key,"idem-key-0002");
 assert.equal(event.prior_membership_active,true);
 assert.equal(event.resulting_membership_active,false);
 assert.equal((await admin.query("SELECT count(*)::int n FROM b9.authority_audit_events")).rows[0].n,1);

 await admin.query("UPDATE b9.tenant_identity SET membership_active=true,tenant_active=true WHERE tenant_id=$1",[tenantAId]);
 const orderOne=await makeRequest("idem-lock-0001");
 const writer=await client(tenantA),approvalClient=await client(approver);
 await writer.query("BEGIN");assert.equal((await writer.query("SELECT b9.mutate($1,'writer-before-approval') ok",[rowA])).rows[0].ok,true);
 await approvalClient.query("BEGIN");const approvalPid=await pid(approvalClient);const waitingApproval=approve(approvalClient,orderOne);
 await waitForLock(approvalPid);await writer.query("COMMIT");await waitingApproval;await approvalClient.query("COMMIT");
 assert.equal((await admin.query("SELECT membership_active FROM b9.tenant_identity WHERE tenant_id=$1",[tenantAId])).rows[0].membership_active,false);

 await admin.query("UPDATE b9.tenant_identity SET membership_active=true,tenant_active=true WHERE tenant_id=$1",[tenantAId]);
 const orderTwo=await makeRequest("idem-lock-0002");
 const approvalFirst=await client(approver),waitingMutation=await client(tenantA);
 await approvalFirst.query("BEGIN");await approve(approvalFirst,orderTwo);
 await waitingMutation.query("BEGIN");const mutationPid=await pid(waitingMutation);
 const blockedMutation=waitingMutation.query("SELECT b9.mutate($1,'must-not-apply')",[rowA]);
 await waitForLock(mutationPid);await approvalFirst.query("COMMIT");
 await assert.rejects(blockedMutation,e=>e.code==="42501");await waitingMutation.query("ROLLBACK");
 assert.equal(await payload(),"writer-before-approval");
 assert.equal((await admin.query("SELECT count(*)::int n FROM b9.authority_audit_events")).rows[0].n,3);
 console.log("B12 PASS: authenticated requester/approver separation, tenant binding, idempotency, expiry and self-approval denial");
 console.log("B12 PASS: one-time concurrent approval, atomic rollback, attributable audit and append-only grants");
 console.log("B12 PASS: authority approval and tenant mutation serialize in both lock orderings");
 console.log("B13 PASS: principal registry has NOLOGIN isolated ownership and no runtime provisioning or mutation path");
}finally{
 for(const c of clients){try{await c.query("ROLLBACK");}catch{}c.release();}
 for(const p of [tenantA,requester,approver,approver2,approverB,selfApprover])await p.end();
 try{await admin.query("DROP SCHEMA IF EXISTS b9 CASCADE; DROP ROLE IF EXISTS b9_tenant_a; DROP ROLE IF EXISTS b9_tenant_b; DROP ROLE IF EXISTS b9_api_owner; DROP ROLE IF EXISTS b12_requester; DROP ROLE IF EXISTS b12_approver; DROP ROLE IF EXISTS b12_approver_two; DROP ROLE IF EXISTS b12_approver_b; DROP ROLE IF EXISTS b12_self_approver; DROP ROLE IF EXISTS b12_authority_owner; DROP ROLE IF EXISTS b12_principal_owner; DROP ROLE IF EXISTS b12_request_owner; DROP ROLE IF EXISTS b12_audit_owner");}
 finally{await admin.end();}
}
