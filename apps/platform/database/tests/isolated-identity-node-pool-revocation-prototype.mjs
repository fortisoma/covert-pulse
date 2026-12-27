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
    `CREATE ROLE "${role}" LOGIN PASSWORD $1 NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS`,
    [password]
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
    `CREATE POLICY tenant_policy ON "${schema}".records USING (session_user = $1 AND tenant_id = 'tenant-a') WITH CHECK (session_user = $1 AND tenant_id = 'tenant-a')`,
    [role]
  );
  await admin.query(`GRANT SELECT, UPDATE ON "${schema}".records TO "${role}"`);

  // Acquire both actual node-postgres pool connections and keep their
  // transactions open while long-running statements occupy each backend.
  for (let i = 0; i < 2; i += 1) {
    const client = await app.connect();
    clients.push(client);
    await client.query("BEGIN");
    await client.query(
      `UPDATE "${schema}".records SET value = $1 WHERE id = $2`,
      [`uncommitted-${i + 1}`, i + 1]
    );
    pendingQueries.push(client.query("SELECT pg_sleep(60)"));
  }

  let backendPids = [];
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await admin.query(
      `SELECT pid FROM pg_stat_activity
       WHERE usename = $1 AND application_name = $2
         AND state = 'active' AND query LIKE '%pg_sleep(60)%'
       ORDER BY pid`,
      [role, appName]
    );
    backendPids = result.rows.map(row => row.pid);
    if (backendPids.length === 2) break;
    await delay(100);
  }
  assert.equal(backendPids.length, 2, "both pooled PostgreSQL backends must be observable");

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
  assert.equal(termination.rows.length, 2, "the two pool backends must be enumerated");
  assert.ok(termination.rows.every(row => row.terminated === true), "both pool backends must accept termination");

  const settled = await Promise.allSettled(pendingQueries);
  assert.ok(settled.every(item => item.status === "rejected"), "both checked-out pool queries must fail after backend termination");

  // Destroy dead checked-out clients so the pool cannot hand them out again.
  for (const client of clients) client.release(true);
  clients.length = 0;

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

  console.log("DISPOSABLE NODE-POSTGRES POOL REVOCATION PROTOTYPE PASSED: two real pool connections were terminated, checked-out work failed, dead clients were discarded, pool reconnection was denied, and uncommitted writes rolled back.");
  console.log("LIMITATION: this covers node-postgres Pool with two checked-out direct connections in one database. It does not prove third-party pooler behaviour, transaction pooling, multi-process fleet completeness, connection-creation races, or production least-privilege revocation authority.");
} finally {
  await cleanup();
}
