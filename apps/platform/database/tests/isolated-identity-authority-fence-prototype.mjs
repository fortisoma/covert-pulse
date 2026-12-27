import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;
for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(`${name} must identify the disposable PostgreSQL test service.`);
}

const suffix = randomBytes(6).toString("hex");
const schema = `cp_authority_fence_${suffix}`;
const ownerRole = `cp_fence_owner_${suffix}`;
const runtimeRole = `cp_fence_runtime_${suffix}`;
const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";
const otherTenantId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const otherUserId = "22222222-2222-4222-8222-222222222222";
const pool = new Pool({
  host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE,
  max: 8, application_name: `cp_authority_fence_${suffix}`
});
const clients = [];
let schemaCreated = false;
let ownerCreated = false;
let runtimeCreated = false;

async function backendPid(client) {
  const result = await client.query("SELECT pg_backend_pid() AS pid");
  return result.rows[0].pid;
}

async function finishTransaction(client, command = "COMMIT") {
  await client.query(command);
  client.release();
  const index = clients.indexOf(client);
  if (index !== -1) clients.splice(index, 1);
}

async function waitForAdvisoryWait(pid) {
  for (let attempt = 0; attempt < 160; attempt += 1) {
    const result = await pool.query(
      "SELECT wait_event_type, wait_event FROM pg_stat_activity WHERE pid = $1",
      [pid]
    );
    if (result.rows[0]?.wait_event_type === "Lock" &&
        result.rows[0]?.wait_event === "advisory") return;
    await delay(25);
  }
  throw new Error(`backend ${pid} did not enter an advisory-lock wait`);
}

async function cleanup() {
  for (const client of clients) {
    try { await client.query("ROLLBACK"); } catch {}
    try { await client.query("RESET ROLE"); } catch {}
    try { client.release(); } catch {}
  }
  // Drop dependent policies/triggers/functions first, then clear any remaining
  // grants owned by the disposable roles. DROP OWNED before the schema would
  // fail because policies and triggers depend on the SECURITY DEFINER functions.
  if (schemaCreated) {
    try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } catch {}
  }
  if (runtimeCreated) {
    try { await pool.query(`DROP OWNED BY "${runtimeRole}"`); } catch {}
  }
  if (ownerCreated) {
    try { await pool.query(`DROP OWNED BY "${ownerRole}"`); } catch {}
  }
  if (runtimeCreated) {
    try { await pool.query(`DROP ROLE IF EXISTS "${runtimeRole}"`); } catch {}
  }
  if (ownerCreated) {
    try { await pool.query(`DROP ROLE IF EXISTS "${ownerRole}"`); } catch {}
  }
  await pool.end();
}

try {
  await pool.query(`CREATE ROLE "${ownerRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
  ownerCreated = true;
  await pool.query(`CREATE ROLE "${runtimeRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
  runtimeCreated = true;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${ownerRole}", "${runtimeRole}"`);

  await pool.query(`CREATE TABLE "${schema}".tenants (
    id uuid PRIMARY KEY, status text NOT NULL CHECK (status IN ('active', 'suspended'))
  )`);
  await pool.query(`CREATE TABLE "${schema}".memberships (
    tenant_id uuid NOT NULL REFERENCES "${schema}".tenants(id),
    user_id uuid NOT NULL, active boolean NOT NULL,
    PRIMARY KEY (tenant_id, user_id)
  )`);
  await pool.query(`CREATE TABLE "${schema}".records (
    tenant_id uuid NOT NULL, id integer NOT NULL, value text NOT NULL,
    PRIMARY KEY (tenant_id, id)
  )`);
  await pool.query(`INSERT INTO "${schema}".tenants VALUES
    ('${tenantId}', 'active'), ('${otherTenantId}', 'active')`);
  await pool.query(`INSERT INTO "${schema}".memberships VALUES
    ('${tenantId}', '${userId}', true), ('${otherTenantId}', '${otherUserId}', true)`);
  await pool.query(`INSERT INTO "${schema}".records VALUES
    ('${tenantId}', 1, 'tenant-a-original'), ('${otherTenantId}', 1, 'tenant-b-original')`);

  // Dedicated NOLOGIN function owner; it receives only the lookup rights required
  // by the SECURITY DEFINER predicate and is neither superuser nor BYPASSRLS.
  await pool.query(`GRANT SELECT ON "${schema}".tenants, "${schema}".memberships TO "${ownerRole}"`);
  await pool.query(`REVOKE ALL ON "${schema}".tenants, "${schema}".memberships FROM PUBLIC`);

  await pool.query(`CREATE FUNCTION "${schema}".authority_allows(p_tenant_id uuid, p_user_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql
  VOLATILE
  PARALLEL UNSAFE
  SECURITY DEFINER
  SET search_path = pg_catalog, "${schema}"
  AS $function$
  DECLARE
    allowed boolean;
  BEGIN
    IF p_tenant_id IS NULL OR p_user_id IS NULL THEN
      RETURN false;
    END IF;

    -- The shared xact lock remains held through the caller's commit/rollback.
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended(p_tenant_id::text, 918273)
    );

    -- VOLATILE PL/pgSQL executes this query after lock acquisition using a
    -- fresh READ COMMITTED command snapshot; the post-wait test below verifies it.
    SELECT EXISTS (
      SELECT 1
      FROM tenants t
      JOIN memberships m ON m.tenant_id = t.id
      WHERE t.id = p_tenant_id
        AND t.status = 'active'
        AND m.user_id = p_user_id
        AND m.active
    ) INTO allowed;
    RETURN allowed;
  END
  $function$`);
  await pool.query(`ALTER FUNCTION "${schema}".authority_allows(uuid, uuid) OWNER TO "${ownerRole}"`);
  await pool.query(`REVOKE ALL ON FUNCTION "${schema}".authority_allows(uuid, uuid) FROM PUBLIC`);
  await pool.query(`GRANT EXECUTE ON FUNCTION "${schema}".authority_allows(uuid, uuid) TO "${runtimeRole}"`);

  await pool.query(`CREATE FUNCTION "${schema}".fence_authority_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  VOLATILE
  SECURITY DEFINER
  SET search_path = pg_catalog, "${schema}"
  AS $function$
  DECLARE
    old_tenant uuid;
    new_tenant uuid;
  BEGIN
    IF TG_OP <> 'INSERT' THEN
      IF TG_TABLE_NAME = 'tenants' THEN old_tenant := OLD.id;
      ELSE old_tenant := OLD.tenant_id;
      END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      IF TG_TABLE_NAME = 'tenants' THEN new_tenant := NEW.id;
      ELSE new_tenant := NEW.tenant_id;
      END IF;
    END IF;

    IF old_tenant IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(old_tenant::text, 918273)
      );
    END IF;
    IF new_tenant IS NOT NULL AND new_tenant IS DISTINCT FROM old_tenant THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(new_tenant::text, 918273)
      );
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END
  $function$`);
  await pool.query(`ALTER FUNCTION "${schema}".fence_authority_mutation() OWNER TO "${ownerRole}"`);
  await pool.query(`REVOKE ALL ON FUNCTION "${schema}".fence_authority_mutation() FROM PUBLIC`);

  await pool.query(`CREATE TRIGGER membership_authority_fence
    BEFORE INSERT OR UPDATE OR DELETE ON "${schema}".memberships
    FOR EACH ROW EXECUTE FUNCTION "${schema}".fence_authority_mutation()`);
  await pool.query(`CREATE TRIGGER tenant_authority_fence
    BEFORE UPDATE OF status OR DELETE ON "${schema}".tenants
    FOR EACH ROW EXECUTE FUNCTION "${schema}".fence_authority_mutation()`);

  await pool.query(`ALTER TABLE "${schema}".records ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE "${schema}".records FORCE ROW LEVEL SECURITY`);
  await pool.query(`CREATE POLICY authority_fenced_access ON "${schema}".records
    USING (
      tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
      AND "${schema}".authority_allows(
        tenant_id,
        nullif(current_setting('app.user_id', true), '')::uuid
      )
    )
    WITH CHECK (
      tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
      AND "${schema}".authority_allows(
        tenant_id,
        nullif(current_setting('app.user_id', true), '')::uuid
      )
    )`);

  await pool.query(`GRANT SELECT, UPDATE ON "${schema}".records TO "${runtimeRole}"`);
  await pool.query(`REVOKE ALL ON "${schema}".tenants, "${schema}".memberships FROM "${runtimeRole}"`);

  async function runtimeClient(isolationLevel = "READ COMMITTED") {
    const allowedIsolationLevels = new Set(["READ COMMITTED", "REPEATABLE READ", "SERIALIZABLE"]);
    if (!allowedIsolationLevels.has(isolationLevel)) {
      throw new Error(`Unsupported disposable-test isolation level: ${isolationLevel}`);
    }
    const client = await pool.connect();
    clients.push(client);
    await client.query(`BEGIN ISOLATION LEVEL ${isolationLevel}`);
    await client.query(`SET LOCAL ROLE "${runtimeRole}"`);
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    return client;
  }

  // Positive control: active tenant + active membership permit the RLS path.
  const positive = await runtimeClient();
  const positiveRead = await positive.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  assert.deepEqual(positiveRead.rows, [{ value: "tenant-a-original" }]);
  await finishTransaction(positive);

  // Identity-provenance negative control: transaction-local custom GUCs are
  // caller-settable. One-sided substitutions must fail because the pair no
  // longer matches an active membership; replacing both with another valid
  // pair must reproduce cross-tenant access under the shared runtime role.
  const substitution = await runtimeClient();
  await substitution.query("SELECT set_config('app.tenant_id', $1, true)", [otherTenantId]);
  const tenantOnlySubstitution = await substitution.query(
    `SELECT value FROM "${schema}".records WHERE tenant_id = $1`, [otherTenantId]
  );
  assert.equal(tenantOnlySubstitution.rowCount, 0,
    "tenant-only GUC substitution must not match the original user's membership");

  await substitution.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  await substitution.query("SELECT set_config('app.user_id', $1, true)", [otherUserId]);
  const userOnlySubstitution = await substitution.query(
    `SELECT value FROM "${schema}".records WHERE tenant_id = $1`, [tenantId]
  );
  assert.equal(userOnlySubstitution.rowCount, 0,
    "user-only GUC substitution must not match the original tenant's membership");

  await substitution.query("SELECT set_config('app.tenant_id', $1, true)", [otherTenantId]);
  const completeSubstitution = await substitution.query(
    `SELECT value FROM "${schema}".records WHERE tenant_id = $1`, [otherTenantId]
  );
  assert.deepEqual(completeSubstitution.rows, [{ value: "tenant-b-original" }],
    "expected negative control: arbitrary SQL can replace both GUCs with another valid principal pair");
  await finishTransaction(substitution);
  console.log("EXPECTED IDENTITY-PROVENANCE NEGATIVE CONTROL PASSED: one-sided GUC substitutions were denied, but replacing both caller-settable GUCs with another valid tenant/user pair admitted cross-tenant access.");

  // Ordering A: a protected SQL operation obtains the shared lock through RLS.
  const protectedFirst = await runtimeClient();
  const protectedRead = await protectedFirst.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  assert.equal(protectedRead.rowCount, 1);
  await protectedFirst.query(`UPDATE "${schema}".records SET value = 'committed-before-revocation'
    WHERE tenant_id = $1 AND id = 1`, [tenantId]);

  const revokeSecond = await pool.connect();
  clients.push(revokeSecond);
  await revokeSecond.query("BEGIN");
  const revokePid = await backendPid(revokeSecond);
  const revokeQuery = revokeSecond.query(`UPDATE "${schema}".memberships SET active = false
    WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  await waitForAdvisoryWait(revokePid);
  await finishTransaction(protectedFirst);
  await revokeQuery;
  await finishTransaction(revokeSecond);
  const afterA = await pool.query(`SELECT active FROM "${schema}".memberships WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  const recordA = await pool.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  assert.equal(afterA.rows[0].active, false);
  assert.equal(recordA.rows[0].value, "committed-before-revocation");

  // Ordering B: revocation commits first; RLS waits for its exclusive lock,
  // then the VOLATILE predicate must observe inactive membership.
  await pool.query(`UPDATE "${schema}".memberships SET active = true WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  const revokeFirst = await pool.connect();
  clients.push(revokeFirst);
  await revokeFirst.query("BEGIN");
  await revokeFirst.query(`UPDATE "${schema}".memberships SET active = false
    WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  const protectedSecond = await runtimeClient();
  const protectedPid = await backendPid(protectedSecond);
  const blockedRead = protectedSecond.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  await waitForAdvisoryWait(protectedPid);
  await finishTransaction(revokeFirst);
  const deniedRead = await blockedRead;
  assert.equal(deniedRead.rowCount, 0,
    "RLS must re-check membership after the lock wait and deny the now-revoked principal");
  const deniedWrite = await protectedSecond.query(`UPDATE "${schema}".records SET value = 'must-not-commit'
    WHERE tenant_id = $1 AND id = 1 RETURNING value`, [tenantId]);
  assert.equal(deniedWrite.rowCount, 0);
  await finishTransaction(protectedSecond);

  // Tenant suspension uses the same tenant-keyed exclusive fence.
  await pool.query(`UPDATE "${schema}".memberships SET active = true WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  await pool.query(`UPDATE "${schema}".tenants SET status = 'active' WHERE id = $1`, [tenantId]);
  const suspend = await pool.connect();
  clients.push(suspend);
  await suspend.query("BEGIN");
  await suspend.query(`UPDATE "${schema}".tenants SET status = 'suspended' WHERE id = $1`, [tenantId]);
  const suspendedAttempt = await runtimeClient();
  const suspendedPid = await backendPid(suspendedAttempt);
  const blockedSuspendedRead = suspendedAttempt.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  await waitForAdvisoryWait(suspendedPid);
  await finishTransaction(suspend);
  const suspendedRead = await blockedSuspendedRead;
  assert.equal(suspendedRead.rowCount, 0,
    "RLS must re-check tenant status after the lock wait and deny the suspended tenant");
  await finishTransaction(suspendedAttempt);
  const finalRead = await pool.query(`SELECT status FROM "${schema}".tenants WHERE id = $1`, [tenantId]);
  assert.equal(finalRead.rows[0].status, "suspended");

  // Isolation-level negative control: REPEATABLE READ pins a transaction
  // snapshot before revocation. The later RLS predicate still acquires its
  // shared lock, but its authority SELECT is constrained by that old snapshot.
  // This deliberately proves the prototype is not safe at REPEATABLE READ.
  await pool.query(`UPDATE "${schema}".tenants SET status = 'active' WHERE id = $1`, [tenantId]);
  await pool.query(`UPDATE "${schema}".memberships SET active = true WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  const repeatableReader = await runtimeClient("REPEATABLE READ");
  await repeatableReader.query("SELECT txid_current_snapshot()");
  await pool.query(`UPDATE "${schema}".memberships SET active = false WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  const staleSnapshotRead = await repeatableReader.query(`SELECT value FROM "${schema}".records WHERE tenant_id = $1 AND id = 1`, [tenantId]);
  assert.equal(staleSnapshotRead.rowCount, 1,
    "expected negative control: REPEATABLE READ should retain the pre-revocation authority snapshot");
  await finishTransaction(repeatableReader);

  console.log("EXPECTED ISOLATION-LEVEL NEGATIVE CONTROL PASSED: REPEATABLE READ retained the pre-revocation snapshot and admitted a protected read after revocation committed.");
  console.log("DISPOSABLE AUTHORITY-FENCE PROTOTYPE PASSED: RLS acquired a shared tenant lock through a VOLATILE SECURITY DEFINER predicate; membership and tenant mutations acquired the matching exclusive transaction lock.");
  console.log("VERIFIED MECHANICS: protected work committed before revocation; post-revocation direct SQL waited, then RLS denied it; suspended-tenant reads were denied.");
  console.log("LIMITATIONS: disposable PostgreSQL 16 only; safe ordering demonstrated at READ COMMITTED only; REPEATABLE READ negative control confirms stale-snapshot admission; SERIALIZABLE not yet tested; single tenant-keyed hash lock; no proof of production role topology, collision governance, all-table policy coverage, deadlock-free multi-tenant operations, pooler/fleet behaviour, or caller-controlled GUC identity provenance.");
  console.log("SECURITY CAVEAT: both app.tenant_id and app.user_id remain caller-settable. The paired-GUC negative control above reproduces cross-tenant access under arbitrary SQL; authority freshness/ordering does not authenticate identity provenance.");
} finally {
  await cleanup();
}
