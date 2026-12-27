import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const {
  PGHOST,
  PGUSER,
  PGPASSWORD,
  PGDATABASE
} = process.env;

for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(`${name} must identify the disposable PostgreSQL test service.`);
}

const suffix = randomBytes(6).toString("hex");
const role = `cp_pool_revocation_${suffix}`;
const schema = `cp_pool_proto_${suffix}`;
const appName = `cp_pool_probe_${suffix}`;
const password = randomBytes(32).toString("hex");

const admin = new Pool({
  host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE,
  max: 2, application_name: `${appName}_admin`
});
const app = new Pool({
  host: PGHOST, user: role, password, database: PGDATABASE,
  max: 2, connectionTimeoutMillis: 1500, idleTimeoutMillis: 10000,
  application_name: appName
});

let roleCreated = false;
let schemaCreated = false;
const clients = [];
const pendingQueries = [];
const idlePoolErrors = [];
const checkedOutClientErrors = [];
app.on("error", error => idlePoolErrors.push(error));

async function cleanup() {
  for (const client of clients) {
    try { client.release(true); } catch {}
  }
  try { await app.end(); } catch {}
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
  await admin.query(`INSERT INTO "${schema}".records VALUES (1, 'tenant-a', 'original-a'), (2, 'tenant-a', 'original-b')`);
  await admin.query(
    `CREATE POLICY tenant_policy ON "${schema}".records USING (session_user = '${role}' AND tenant_id = 'tenant-a') WITH CHECK (session_user = '${role}' AND tenant_id = 'tenant-a')`
  );
  await admin.query(`GRANT SELECT, UPDATE ON "${schema}".records TO "${role}"`);

  // One checked-out client has an in-flight transaction; a second client
  // is returned idle to the pool. Revocation must abort active work and make
  // the pool discard the dead idle socket rather than handing it out again.
  const activeClient = await app.connect();
  // A checked-out pg Client emits its own error event when the server
  // terminates the backend. The pool only handles this automatically for
  // idle clients, so observe the expected 57P01 instead of letting EventEmitter
  // surface it as an uncaught exception.
  activeClient.on("error", error => checkedOutClientErrors.push(error));
  clients.push(activeClient);
  await activeClient.query("BEGIN");
  await activeClient.query(
    `UPDATE "${schema}".records SET value = 'uncommitted-active' WHERE id = 1`
  );
  pendingQueries.push(
    activeClient.query("SELECT pg_sleep(60)").then(
      value => ({ status: "fulfilled", value }),
      reason => ({ status: "rejected", reason })
    )
  );

  const idleClient = await app.connect();
  await idleClient.query("SELECT 1");
  idleClient.release();

  let backendRows = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await admin.query(
      `SELECT pid, state, query FROM pg_stat_activity
       WHERE usename = $1 AND application_name = $2
       ORDER BY pid`,
      [role, appName]
    );
    backendRows = result.rows;
    if (backendRows.length === 2 &&
        backendRows.some(row => row.state === "active" && row.query.includes("pg_sleep(60)")) &&
        backendRows.some(row => row.state === "idle")) break;
    await delay(100);
  }
  assert.equal(backendRows.length, 2, "the active and idle pooled PostgreSQL backends must both be observable");
  assert.ok(backendRows.some(row => row.state === "idle"), "one pool connection must be idle before revocation");

  // Fence future pool dials, then terminate the two already-established
  // backends. The administrator is deliberately privileged only in this
  // disposable CI experiment.
  await admin.query(`ALTER ROLE "${role}" NOLOGIN`);
  const termination = await admin.query(
    `SELECT pid, pg_terminate_backend(pid) AS terminated
     FROM pg_stat_activity
     WHERE usename = $1 AND application_name = $2 AND pid <> pg_backend_pid()`,
    [role, appName]
  );
  assert.equal(termination.rows.length, 2, "the active and idle pool backends must be enumerated");
  assert.ok(termination.rows.every(row => row.terminated === true), "both pool backends must accept termination");

  const settled = await Promise.all(pendingQueries);
  assert.ok(settled.every(item => item.status === "rejected"), "the checked-out pool query must fail after backend termination");

  // The checked-out client is destroyed explicitly. node-postgres must evict
  // the idle connection itself when it receives the backend termination error.
  for (const client of clients) client.release(true);
  clients.length = 0;
  for (let attempt = 0; attempt < 50 && app.totalCount !== 0; attempt += 1) {
    await delay(100);
  }
  assert.equal(app.totalCount, 0, "the pool must evict both terminated connections");
  assert.ok(idlePoolErrors.length >= 1, "the pool must surface and discard its terminated idle client");
  assert.ok(settled.some(item => item.status === "rejected" && item.reason?.code === "57P01"), "the in-flight PostgreSQL query must reject with SQLSTATE 57P01 after administrator termination");

  await assert.rejects(
    app.query("SELECT 1"),
    error => error && (error.code === "28P01" || error.code === "28000" || error.code === "53300"),
    "the pool must fail closed when it tries to replace a terminated connection after NOLOGIN"
  );

  const remaining = await admin.query(
    `SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename = $1 AND application_name = $2`,
    [role, appName]
  );
  assert.equal(remaining.rows[0].count, 0, "no pool backend may remain");

  const rows = await admin.query(`SELECT id, value FROM "${schema}".records ORDER BY id`);
  assert.deepEqual(rows.rows, [
    { id: 1, value: "original-a" },
    { id: 2, value: "original-b" }
  ], "all uncommitted pool transactions must have rolled back");

  console.log("DISPOSABLE NODE-POSTGRES POOL REVOCATION PROTOTYPE PASSED: one checked-out active connection and one idle pool connection were terminated, active work failed, the idle socket was evicted, pool reconnection was denied, and the in-flight write rolled back.");
  console.log("LIMITATION: this covers node-postgres Pool with one active and one idle direct connection in one database. It does not prove third-party pooler behaviour, transaction pooling, multi-process fleet completeness, connection-creation races, or production least-privilege revocation authority.");
} finally {
  await cleanup();
}
