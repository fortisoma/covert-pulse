import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const env = process.env;
for (const key of ["PGHOST", "PGUSER", "PGPASSWORD", "PGDATABASE"]) {
  if (!env[key]) throw new Error("Missing disposable PostgreSQL setting: " + key);
}
const config = { host: env.PGHOST, database: env.PGDATABASE, statement_timeout: 10000, connectionTimeoutMillis: 5000 };
const admin = new Pool({ ...config, user: env.PGUSER, password: env.PGPASSWORD });
const a = new Pool({ ...config, user: "b9_tenant_a", password: "b9_ci_tenant_a_only" });
const b = new Pool({ ...config, user: "b9_tenant_b", password: "b9_ci_tenant_b_only" });
const authorityOperator = new Pool({ ...config, user: "b9_authority_operator", password: "b9_ci_authority_operator_only" });
const clients = [];
const tenantA = "b9b90000-0000-4000-8000-000000000001";
const tenantB = "b9b90000-0000-4000-8000-000000000002";
const rowA = "b9b90000-0000-4000-8000-000000000011";
const rowB = "b9b90000-0000-4000-8000-000000000012";
const lockClass = 918273;
const lockObject = 1;
async function waitForLock(pid) {
  for (let i = 0; i < 200; i++) {
    const r = await admin.query("SELECT wait_event_type, wait_event FROM pg_stat_activity WHERE pid=$1", [pid]);
    if (r.rows[0]?.wait_event_type === "Lock" && r.rows[0]?.wait_event === "advisory") return;
    await delay(25);
  }
  throw new Error("Expected advisory lock wait for backend " + pid);
}
async function pid(c) { return (await c.query("SELECT pg_backend_pid() pid")).rows[0].pid; }
async function client(pool) { const c = await pool.connect(); clients.push(c); return c; }
async function reset() {
  await admin.query("UPDATE b9.tenant_identity SET membership_active=true, tenant_active=true");
  const authority = await admin.query("SELECT bool_and(membership_active) membership_active, bool_and(tenant_active) tenant_active FROM b9.tenant_identity");
  assert.deepEqual(authority.rows[0], { membership_active: true, tenant_active: true }, "fixture reset must restore every synthetic tenant authority row");
  await admin.query("UPDATE b9.enquiries SET payload=CASE WHEN tenant_id=$1 THEN 'tenant-a-record' ELSE 'tenant-b-record' END", [tenantA]);
}
async function authority(c, column) {
  assert.ok(["membership_active", "tenant_active"].includes(column));
  const result = await c.query("SELECT b9.set_authority($1,$2,$3) changed", [tenantA, column === "membership_active", column === "tenant_active"]);
  assert.equal(result.rows[0].changed, true, "authority API must update exactly one synthetic tenant");
}
async function value(id) { return (await admin.query("SELECT payload FROM b9.enquiries WHERE id=$1", [id])).rows[0].payload; }
try {
  execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-X", "-f", "apps/platform/database/tests/authenticated-login-api-b9-setup.sql"], { stdio: "inherit" });
  await admin.query("ALTER TABLE b9.tenant_identity ADD COLUMN membership_active boolean NOT NULL DEFAULT true, ADD COLUMN tenant_active boolean NOT NULL DEFAULT true");
  await admin.query("GRANT UPDATE(payload) ON b9.enquiries TO b9_api_owner");
  await admin.query("GRANT CREATE ON SCHEMA b9 TO b9_api_owner");
  await admin.query(`CREATE FUNCTION b9.mutate(p_id uuid, p_value text) RETURNS boolean
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path=pg_catalog,b9 SET row_security=on AS $fn$
    DECLARE t uuid; allowed boolean; n integer;
    BEGIN
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'B10_UNSUPPORTED_ISOLATION' USING ERRCODE='25001';
      END IF;
      SELECT tenant_id INTO STRICT t FROM b9.tenant_identity WHERE login_role=session_user;
      PERFORM pg_advisory_xact_lock_shared(918273,1);
      SELECT membership_active AND tenant_active INTO STRICT allowed FROM b9.tenant_identity WHERE login_role=session_user;
      IF NOT allowed THEN RAISE EXCEPTION 'B10_AUTHORITY_DENIED' USING ERRCODE='42501'; END IF;
      UPDATE b9.enquiries SET payload=p_value WHERE id=p_id AND tenant_id=t;
      GET DIAGNOSTICS n=ROW_COUNT;
      RETURN n=1;
    END $fn$;
    ALTER FUNCTION b9.mutate(uuid,text) OWNER TO b9_api_owner;
    REVOKE ALL ON FUNCTION b9.mutate(uuid,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION b9.mutate(uuid,text) TO b9_tenant_a,b9_tenant_b;
    CREATE ROLE b9_authority_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    CREATE ROLE b9_authority_operator LOGIN PASSWORD 'b9_ci_authority_operator_only' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    GRANT USAGE ON SCHEMA b9 TO b9_authority_owner,b9_authority_operator;
    GRANT SELECT(tenant_id), UPDATE(membership_active,tenant_active) ON b9.tenant_identity TO b9_authority_owner;
    CREATE FUNCTION b9.set_authority(p_tenant uuid, p_revoke_membership boolean, p_suspend_tenant boolean)
    RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER
    SET search_path=pg_catalog,b9 SET row_security=on AS $authority$
    DECLARE n integer;
    BEGIN
      IF NOT p_revoke_membership AND NOT p_suspend_tenant THEN
        RAISE EXCEPTION 'B11_NO_AUTHORITY_CHANGE' USING ERRCODE='22023';
      END IF;
      PERFORM pg_advisory_xact_lock(918273,1);
      IF p_revoke_membership AND p_suspend_tenant THEN
        UPDATE b9.tenant_identity SET membership_active=false, tenant_active=false WHERE tenant_id=p_tenant;
      ELSIF p_revoke_membership THEN
        UPDATE b9.tenant_identity SET membership_active=false WHERE tenant_id=p_tenant;
      ELSE
        UPDATE b9.tenant_identity SET tenant_active=false WHERE tenant_id=p_tenant;
      END IF;
      GET DIAGNOSTICS n=ROW_COUNT;
      RETURN n=1;
    END $authority$;
    ALTER FUNCTION b9.set_authority(uuid,boolean,boolean) OWNER TO b9_authority_owner;
    REVOKE ALL ON FUNCTION b9.set_authority(uuid,boolean,boolean) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION b9.set_authority(uuid,boolean,boolean) TO b9_authority_operator;
    REVOKE CREATE ON SCHEMA b9 FROM b9_api_owner,b9_authority_owner;`);
  const owner = (await admin.query("SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname='b9_api_owner'")).rows[0];
  assert.deepEqual(owner, { rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false });
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='b9_api_owner')")).rows[0].n, 0);
  assert.notEqual((await admin.query("SELECT pg_get_userbyid(relowner) owner FROM pg_class WHERE oid='b9.enquiries'::regclass")).rows[0].owner, "b9_api_owner");
  assert.equal((await admin.query("SELECT has_table_privilege('b9_api_owner','b9.enquiries','SELECT') s, has_column_privilege('b9_api_owner','b9.enquiries','payload','UPDATE') u")).rows[0].s, true);
  assert.equal((await admin.query("SELECT has_column_privilege('b9_api_owner','b9.enquiries','payload','UPDATE')")).rows[0].has_column_privilege, true);
  for (const login of ["b9_tenant_a", "b9_tenant_b"]) {
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
      assert.equal((await admin.query("SELECT has_table_privilege($1,'b9.enquiries',$2) allowed", [login, privilege])).rows[0].allowed, false, login + " unexpectedly has " + privilege);
    }
    assert.equal((await admin.query("SELECT has_table_privilege($1,'b9.tenant_identity','SELECT') allowed", [login])).rows[0].allowed, false);
    assert.equal((await admin.query("SELECT has_function_privilege($1,'b9.current_tenant_id()','EXECUTE') allowed", [login])).rows[0].allowed, false);
    assert.equal((await admin.query("SELECT has_function_privilege($1,'b9.mutate(uuid,text)','EXECUTE') allowed", [login])).rows[0].allowed, true);
  }
  const publicExec = await admin.query("SELECT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) a WHERE p.oid='b9.mutate(uuid,text)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') allowed");
  assert.equal(publicExec.rows[0].allowed, false, "PUBLIC must not execute mutation API");
  assert.equal((await admin.query("SELECT pg_get_userbyid(proowner) owner FROM pg_proc WHERE oid='b9.mutate(uuid,text)'::regprocedure")).rows[0].owner, "b9_api_owner");
  const authorityOperatorRole = (await admin.query("SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname='b9_authority_operator'")).rows[0];
  assert.deepEqual(authorityOperatorRole, { rolcanlogin: true, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false });
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='b9_authority_operator')")).rows[0].n, 0, "authority operator must not inherit any role");
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE roleid=(SELECT oid FROM pg_roles WHERE rolname='b9_authority_operator')")).rows[0].n, 0, "no role may inherit authority operator");
  for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) {
    assert.equal((await admin.query("SELECT has_table_privilege('b9_authority_operator','b9.tenant_identity',$1) allowed", [privilege])).rows[0].allowed, false, "authority operator unexpectedly has direct " + privilege);
  }
  assert.equal((await admin.query("SELECT has_table_privilege('b9_authority_operator','b9.enquiries','SELECT') allowed")).rows[0].allowed, false);
  const authorityOwner = (await admin.query("SELECT rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication FROM pg_roles WHERE rolname='b9_authority_owner'")).rows[0];
  assert.deepEqual(authorityOwner, { rolcanlogin: false, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false });
  assert.equal((await admin.query("SELECT count(*)::int n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='b9_authority_owner')")).rows[0].n, 0);
  assert.notEqual((await admin.query("SELECT pg_get_userbyid(relowner) owner FROM pg_class WHERE oid='b9.tenant_identity'::regclass")).rows[0].owner, "b9_authority_owner");
  const authorityOwnerGrants = (await admin.query("SELECT has_column_privilege('b9_authority_owner','b9.tenant_identity','tenant_id','SELECT') tenant_id_select, has_column_privilege('b9_authority_owner','b9.tenant_identity','membership_active','SELECT') membership_select, has_column_privilege('b9_authority_owner','b9.tenant_identity','tenant_active','SELECT') tenant_select, has_column_privilege('b9_authority_owner','b9.tenant_identity','membership_active','UPDATE') membership_update, has_column_privilege('b9_authority_owner','b9.tenant_identity','tenant_active','UPDATE') tenant_update, has_table_privilege('b9_authority_owner','b9.tenant_identity','SELECT') broad_select, has_table_privilege('b9_authority_owner','b9.tenant_identity','UPDATE') broad_update")).rows[0];
  assert.deepEqual(authorityOwnerGrants, { tenant_id_select: true, membership_select: false, tenant_select: false, membership_update: true, tenant_update: true, broad_select: false, broad_update: false });
  for (const role of ["b9_api_owner","b9_tenant_a","b9_tenant_b","b9_authority_operator"]) {
    const grants = (await admin.query("SELECT has_column_privilege($1,'b9.tenant_identity','membership_active','UPDATE') m, has_column_privilege($1,'b9.tenant_identity','tenant_active','UPDATE') t, has_function_privilege($1,'b9.set_authority(uuid,boolean,boolean)','EXECUTE') execute", [role])).rows[0];
    assert.deepEqual(grants, { m: false, t: false, execute: role === "b9_authority_operator" }, role + " authority grants mismatch");
  }
  const authorityPublic = await admin.query("SELECT EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(COALESCE(p.proacl, acldefault('f',p.proowner))) a WHERE p.oid='b9.set_authority(uuid,boolean,boolean)'::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') allowed");
  assert.equal(authorityPublic.rows[0].allowed, false, "PUBLIC must not execute authority API");
  const authorityFunction = (await admin.query("SELECT pg_get_userbyid(proowner) owner, prosecdef, proconfig FROM pg_proc WHERE oid='b9.set_authority(uuid,boolean,boolean)'::regprocedure")).rows[0];
  assert.equal(authorityFunction.owner, "b9_authority_owner");
  assert.equal(authorityFunction.prosecdef, true);
  assert.ok(authorityFunction.proconfig.some(x => x.startsWith("search_path=pg_catalog")));
  assert.ok(authorityFunction.proconfig.includes("row_security=on"));
  for (const pool of [a,b,authorityOperator]) {
    const c = await client(pool);
    await assert.rejects(c.query("UPDATE b9.tenant_identity SET membership_active=false WHERE tenant_id=$1", [tenantA]), e => e.code === "42501");
  }
  const mutationOwner = await client(admin);
  await mutationOwner.query("SET ROLE b9_api_owner");
  await assert.rejects(mutationOwner.query("UPDATE b9.tenant_identity SET tenant_active=false WHERE tenant_id=$1", [tenantA]), e => e.code === "42501");
  await mutationOwner.query("RESET ROLE");
  const operator = await client(authorityOperator);
  await assert.rejects(operator.query("SELECT b9.set_authority($1,false,false)", [tenantA]), e => e.code === "22023");
  for (const pool of [a,b]) {
    const c = await client(pool);
    await assert.rejects(c.query("SELECT b9.set_authority($1,false,true)", [tenantA]), e => e.code === "42501");
  }
  await a.query("SELECT set_config('app.tenant_id',$1,false), set_config('app.user_id','forged',false)", [tenantB]);
  assert.equal((await a.query("SELECT b9.mutate($1,'foreign') ok", [rowB])).rows[0].ok, false);
  assert.equal(await value(rowB), "tenant-b-record");
  assert.equal((await b.query("SELECT b9.mutate($1,'own-b') ok", [rowB])).rows[0].ok, true);
  for (const sql of ["SELECT * FROM b9.enquiries", "UPDATE b9.enquiries SET payload='x'", "INSERT INTO b9.enquiries VALUES ('b9b90000-0000-4000-8000-000000000099',$1,'x')", "DELETE FROM b9.enquiries", "TRUNCATE b9.enquiries", "SELECT * FROM b9.tenant_identity", "SELECT b9.current_tenant_id()"]) {
    await assert.rejects(a.query(sql, sql.includes("$1") ? [tenantA] : []), e => e.code === "42501");
  }
  await assert.rejects(a.query("SET ROLE b9_tenant_b"), e => e.code === "42501");
  for (const column of ["membership_active", "tenant_active"]) {
    await reset();
    const writer = await client(a), revoker = await client(authorityOperator);
    await writer.query("BEGIN");
    assert.equal((await writer.query("SELECT b9.mutate($1,'before') ok", [rowA])).rows[0].ok, true);
    await revoker.query("BEGIN");
    const revokerPid = await pid(revoker);
    const revoke = authority(revoker, column);
    await waitForLock(revokerPid);
    assert.equal((await admin.query("SELECT " + column + " active FROM b9.tenant_identity WHERE tenant_id=$1", [tenantA])).rows[0].active, true);
    await writer.query("COMMIT");
    await revoke;
    await revoker.query("COMMIT");
    assert.equal(await value(rowA), "before");
    await assert.rejects(a.query("SELECT b9.mutate($1,'after')", [rowA]), e => e.code === "42501");

    await reset();
    const first = await client(authorityOperator), second = await client(a);
    await first.query("BEGIN");
    await authority(first, column);
    await second.query("BEGIN");
    const secondPid = await pid(second);
    // Attach the rejection assertion immediately: the blocked query may fail as soon as
    // the authority transaction commits, and a delayed handler can become an unhandled
    // rejection under Node's strict CI rejection policy.
    const blocked = assert.rejects(second.query("SELECT b9.mutate($1,'forbidden')", [rowA]), e => e.code === "42501");
    await waitForLock(secondPid);
    await first.query("COMMIT");
    await blocked;
    await second.query("ROLLBACK");
    assert.equal(await value(rowA), "tenant-a-record");
    console.log("B11 PASS: authority API enforced both concurrency orderings for", column);
  }
  await reset();
  for (const isolation of ["REPEATABLE READ", "SERIALIZABLE"]) {
    const c = await client(a);
    await c.query("BEGIN ISOLATION LEVEL " + isolation);
    await c.query("SELECT pg_current_snapshot()");
    await admin.query("UPDATE b9.tenant_identity SET membership_active=false WHERE tenant_id=$1", [tenantA]);
    await assert.rejects(c.query("SELECT b9.mutate($1,'stale')", [rowA]), e => e.code === "25001");
    await c.query("ROLLBACK");
    assert.equal(await value(rowA), "tenant-a-record");
    await reset();
  }
  const rollback = await client(a);
  await rollback.query("BEGIN");
  await rollback.query("SELECT b9.mutate($1,'rolled-back')", [rowA]);
  await rollback.query("ROLLBACK");
  assert.equal(await value(rowA), "tenant-a-record");
  const held = await client(admin), timed = await client(a);
  await held.query("BEGIN");
  await held.query("SELECT pg_advisory_xact_lock($1,$2)", [lockClass,lockObject]);
  await timed.query("BEGIN");
  await timed.query("SET LOCAL lock_timeout='200ms'");
  await assert.rejects(timed.query("SELECT b9.mutate($1,'timeout')", [rowA]), e => e.code === "55P03");
  await timed.query("ROLLBACK");
  await held.query("ROLLBACK");
  assert.equal(await value(rowA), "tenant-a-record");
  console.log("B10 PASS: authenticated mutation, isolation rejection, rollback and timeout");\n  console.log("B11 PASS: revocation-only authority API, separate least-privilege owner/operator, direct-DML denial and both concurrency orderings");
} finally {
  for (const c of clients) { try { await c.query("ROLLBACK"); } catch {} c.release(); }
  await a.end(); await b.end(); await authorityOperator.end();
  try {
    await admin.query("DROP SCHEMA IF EXISTS b9 CASCADE; DROP ROLE IF EXISTS b9_tenant_a; DROP ROLE IF EXISTS b9_tenant_b; DROP ROLE IF EXISTS b9_api_owner; DROP ROLE IF EXISTS b9_authority_operator; DROP ROLE IF EXISTS b9_authority_owner");
  } finally { await admin.end(); }
}
