import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;
for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(`${name} must identify the disposable PostgreSQL test service.`);
}

const suffix = randomBytes(6).toString("hex");
const role = `cp_multi_pool_${suffix}`;
const schema = `cp_multi_pool_proto_${suffix}`;
const appNames = [`cp_multi_pool_a_${suffix}`, `cp_multi_pool_b_${suffix}`];
const password = randomBytes(32).toString("hex");
const admin = new Pool({
  host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE,
  max: 2, application_name: `cp_multi_pool_admin_${suffix}`
});
const pools = appNames.map(application_name => new Pool({
  host: PGHOST, user: role, password, database: PGDATABASE,
  max: 2, connectionTimeoutMillis: 1500, idleTimeoutMillis: 10000, application_name
}));
const checkedOut = [];
const activeQueries = [];
const poolErrors = pools.map(() => []);
const clientErrors = [];
pools.forEach((pool, index) => pool.on("error", error => poolErrors[index].push(error)));
let roleCreated = false;
let schemaCreated = false;

async function cleanup() {
  for (const client of checkedOut) {
    try { client.release(true); } catch {}
  }
  for (const pool of pools) {
    try { await pool.end(); } catch {}
  }
  if (schemaCreated) {
    try { await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } catch {}
  }
  if (roleCreated) {
    try { await admin.query(`DROP ROLE IF EXISTS "${role}"`); } catch {}
  }
  try { await admin.end(); } catch {}
}

try {
  await admin.query(
    `CREATE ROLE "${role}" LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`
  );
  roleCreated = true;
  await admin.query(`CREATE SCHEMA "${schema}" AUTHORIZATION postgres`);
  schemaCreated = true;
  await admin.query(`REVOKE ALL ON SCHEMA "${schema}" FROM PUBLIC`);
  await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
  await admin.query(`CREATE TABLE "${schema}".records (id integer PRIMARY KEY, tenant_id text NOT NULL, value text NOT NULL)`);
  await admin.query(`ALTER TABLE "${schema}".records ENABLE ROW LEVEL SECURITY`);
  await admin.query(`ALTER TABLE "${schema}".records FORCE ROW LEVEL SECURITY`);
  await admin.query(
    `INSERT INTO "${schema}".records VALUES
      (1, 'tenant-a', 'original-1'), (2, 'tenant-a', 'original-2'),
      (3, 'tenant-a', 'original-3'), (4, 'tenant-a', 'original-4')`
  );
  await admin.query(
    `CREATE POLICY tenant_policy ON "${schema}".records
     USING (session_user = '${role}' AND tenant_id = 'tenant-a')
     WITH CHECK (session_user = '${role}' AND tenant_id = 'tenant-a')`
  );
  await admin.query(`GRANT SELECT, UPDATE ON "${schema}".records TO "${role}"`);

  // Two independently constructed pools each hold one active checked-out
  // client and one idle client. This remains a single-process experiment.
  for (let index = 0; index < pools.length; index += 1) {
    const pool = pools[index];
    const active = await pool.connect();
    // node-postgres emits a Client-level error for an unexpectedly terminated
    // checked-out socket in addition to rejecting the in-flight query promise.
    // Attach a listener before the administrator can terminate that backend.
    active.on("error", error => clientErrors.push(error));
    checkedOut.push(active);
    await active.query("BEGIN");
    await active.query(
      `UPDATE "${schema}".records SET value = 'uncommitted-pool-${index + 1}' WHERE id = ${index * 2 + 1}`
    );
    // Attach rejection handling immediately: PostgreSQL may terminate the
    // backend before the revocation phase awaits these promises.
    activeQueries.push(
      active.query("SELECT pg_sleep(60)").then(
        () => ({ status: "fulfilled" }),
        error => ({ status: "rejected", error })
      )
    );

    const idle = await pool.connect();
    await idle.query("SELECT 1");
    idle.release();
  }

  let backends = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await admin.query(
      `SELECT pid, application_name, state, query FROM pg_stat_activity
       WHERE usename = $1 AND application_name = ANY($2::text[])
       ORDER BY application_name, pid`,
      [role, appNames]
    );
    backends = result.rows;
    const eachPoolReady = appNames.every(name => {
      const own = backends.filter(row => row.application_name === name);
      return own.length === 2 &&
        own.some(row => row.state === "active" && row.query.includes("pg_sleep(60)")) &&
        own.some(row => row.state === "idle");
    });
    if (eachPoolReady) break;
    await delay(100);
  }
  assert.equal(backends.length, 4, "both independent pools must expose two PostgreSQL backends each");

  await admin.query(`ALTER ROLE "${role}" NOLOGIN`);
  const terminated = await admin.query(
    `SELECT pid, application_name, pg_terminate_backend(pid) AS terminated
     FROM pg_stat_activity
     WHERE usename = $1 AND application_name = ANY($2::text[]) AND pid <> pg_backend_pid()`,
    [role, appNames]
  );
  assert.equal(terminated.rows.length, 4, "revocation scan must find all four known pool backends");
  assert.ok(terminated.rows.every(row => row.terminated === true), "every observed pool backend must be terminated");

  const activeResults = await Promise.all(activeQueries);
  assert.ok(activeResults.every(result => result.status === "rejected"), "both active pool queries must fail");
  assert.ok(clientErrors.length >= 1, "terminated checked-out clients must surface their Client-level socket errors");
  for (const client of checkedOut) client.release(true);
  checkedOut.length = 0;

  for (let index = 0; index < pools.length; index += 1) {
    const pool = pools[index];
    for (let attempt = 0; attempt < 50 && pool.totalCount !== 0; attempt += 1) await delay(100);
    assert.equal(pool.totalCount, 0, `pool ${index + 1} must evict its terminated clients`);
    assert.ok(poolErrors[index].length >= 1, `pool ${index + 1} must surface its idle-client termination`);
    await assert.rejects(
      pool.query("SELECT 1"),
      error => error && (error.code === "28P01" || error.code === "28000" || error.code === "53300"),
      `pool ${index + 1} must fail closed when reconnecting after NOLOGIN`
    );
  }

  const remaining = await admin.query(
    `SELECT count(*)::int AS count FROM pg_stat_activity
     WHERE usename = $1 AND application_name = ANY($2::text[])`,
    [role, appNames]
  );
  assert.equal(remaining.rows[0].count, 0, "no backend from either pool may remain");
  const rows = await admin.query(`SELECT id, value FROM "${schema}".records ORDER BY id`);
  assert.deepEqual(rows.rows, [
    { id: 1, value: "original-1" }, { id: 2, value: "original-2" },
    { id: 3, value: "original-3" }, { id: 4, value: "original-4" }
  ], "all active transactions from both pools must roll back");

  console.log("DISPOSABLE MULTI-POOL REVOCATION PROTOTYPE PASSED: two independent node-postgres pools each lost one active and one idle connection; both pools evicted dead clients, rejected reconnects, and rolled back in-flight writes.");
  console.log("LIMITATION: two pools in one Node.js process, one direct PostgreSQL database, known application names, and disposable superuser termination. No multi-process fleet, external pooler, transaction pooling, connection-creation race, least-privilege revocation authority, or authority-change serialization is proven.");
} finally {
  await cleanup();
}
