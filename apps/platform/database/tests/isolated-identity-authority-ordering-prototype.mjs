import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Pool } from "pg";

const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;
for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(`${name} must identify the disposable PostgreSQL test service.`);
}

const suffix = randomBytes(6).toString("hex");
const schema = `cp_authority_order_${suffix}`;
const applicationName = `cp_authority_order_${suffix}`;
const lockClass = Number.parseInt(randomBytes(4).toString("hex"), 16) & 0x7fffffff;
const lockObject = Number.parseInt(randomBytes(4).toString("hex"), 16) & 0x7fffffff;
const pool = new Pool({
  host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE,
  max: 4, application_name: applicationName
});
const clients = [];
let schemaCreated = false;

async function waitForAdvisoryWait(pid) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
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

async function backendPid(client) {
  const result = await client.query("SELECT pg_backend_pid() AS pid");
  return result.rows[0].pid;
}

async function cleanup() {
  for (const client of clients) {
    try { await client.query("ROLLBACK"); } catch {}
    try { client.release(); } catch {}
  }
  try { await pool.end(); } catch {}
  if (schemaCreated) {
    const cleanupPool = new Pool({
      host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE
    });
    try { await cleanupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
    catch {}
    await cleanupPool.end();
  }
}

try {
  await pool.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  await pool.query(`CREATE TABLE "${schema}".memberships (id integer PRIMARY KEY, active boolean NOT NULL)`);
  await pool.query(`CREATE TABLE "${schema}".records (id integer PRIMARY KEY, value text NOT NULL)`);
  await pool.query(`INSERT INTO "${schema}".memberships VALUES (1, true)`);
  await pool.query(`INSERT INTO "${schema}".records VALUES (1, 'original')`);

  // Ordering A: protected transaction acquires shared authority lock first.
  const protectedFirst = await pool.connect();
  clients.push(protectedFirst);
  const revokeSecond = await pool.connect();
  clients.push(revokeSecond);
  await protectedFirst.query("BEGIN");
  const protectedFirstPid = await backendPid(protectedFirst);
  await protectedFirst.query(
    "SELECT pg_advisory_xact_lock_shared($1, $2)", [lockClass, lockObject]
  );
  const activeA = await protectedFirst.query(
    `SELECT active FROM "${schema}".memberships WHERE id = 1`
  );
  assert.equal(activeA.rows[0].active, true);
  await protectedFirst.query(`UPDATE "${schema}".records SET value = 'protected-before-revoke' WHERE id = 1`);

  await revokeSecond.query("BEGIN");
  const revokeSecondPid = await backendPid(revokeSecond);
  const revokeA = revokeSecond.query(
    "SELECT pg_advisory_xact_lock($1, $2)", [lockClass, lockObject]
  );
  await waitForAdvisoryWait(revokeSecondPid);
  const beforeProtectedCommit = await pool.query(
    `SELECT active FROM "${schema}".memberships WHERE id = 1`
  );
  assert.equal(beforeProtectedCommit.rows[0].active, true,
    "revocation must not commit while an earlier protected transaction holds the shared lock");
  await protectedFirst.query("COMMIT");
  await revokeA;
  await revokeSecond.query(`UPDATE "${schema}".memberships SET active = false WHERE id = 1`);
  await revokeSecond.query("COMMIT");
  const resultA = await pool.query(
    `SELECT m.active, r.value FROM "${schema}".memberships m CROSS JOIN "${schema}".records r WHERE m.id = 1 AND r.id = 1`
  );
  assert.deepEqual(resultA.rows[0], {
    active: false, value: "protected-before-revoke"
  });

  // Ordering B: revocation obtains the exclusive lock and commits first.
  await pool.query(`UPDATE "${schema}".memberships SET active = true WHERE id = 1`);
  const revokeFirst = await pool.connect();
  clients.push(revokeFirst);
  const protectedSecond = await pool.connect();
  clients.push(protectedSecond);
  await revokeFirst.query("BEGIN");
  await revokeFirst.query("SELECT pg_advisory_xact_lock($1, $2)", [lockClass, lockObject]);
  await revokeFirst.query(`UPDATE "${schema}".memberships SET active = false WHERE id = 1`);
  await protectedSecond.query("BEGIN");
  const protectedSecondPid = await backendPid(protectedSecond);
  const protectedB = protectedSecond.query(
    "SELECT pg_advisory_xact_lock_shared($1, $2)", [lockClass, lockObject]
  );
  await waitForAdvisoryWait(protectedSecondPid);
  await revokeFirst.query("COMMIT");
  await protectedB;
  const activeB = await protectedSecond.query(
    `SELECT active FROM "${schema}".memberships WHERE id = 1`
  );
  assert.equal(activeB.rows[0].active, false,
    "protected work acquiring the lock after revocation commits must observe inactive membership");
  await protectedSecond.query("ROLLBACK");
  const final = await pool.query(`SELECT value FROM "${schema}".records WHERE id = 1`);
  assert.equal(final.rows[0].value, "protected-before-revoke",
    "the post-revocation protected transaction must not mutate business data");

  console.log("DISPOSABLE AUTHORITY ORDERING PROTOTYPE PASSED: shared/exclusive transaction-scoped advisory locks produced both required commit orders.");
  console.log("LIMITATION: this proves PostgreSQL advisory-lock semantics only. It does not prove every application/RLS/SQL path is forced to acquire the lock, establish a production lock-key registry or least-privilege API, or close identity/pooler/connection-creation races.");
} finally {
  await cleanup();
}
