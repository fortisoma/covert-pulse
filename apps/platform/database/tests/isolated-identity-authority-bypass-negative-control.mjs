import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const { PGHOST, PGUSER, PGPASSWORD, PGDATABASE } = process.env;
for (const [name, value] of Object.entries({ PGHOST, PGUSER, PGPASSWORD, PGDATABASE })) {
  if (!value) throw new Error(`${name} must identify the disposable PostgreSQL test service.`);
}

const suffix = randomBytes(6).toString("hex");
const schema = `cp_authority_bypass_${suffix}`;
const runtimeRole = `cp_bypass_runtime_${suffix}`;
const lockClass = Number.parseInt(randomBytes(4).toString("hex"), 16) & 0x7fffffff;
const lockObject = Number.parseInt(randomBytes(4).toString("hex"), 16) & 0x7fffffff;
const pool = new Pool({
  host: PGHOST, user: PGUSER, password: PGPASSWORD, database: PGDATABASE, max: 4
});
const clients = [];
let schemaCreated = false;
let roleCreated = false;

async function cleanup() {
  for (const client of clients) {
    try { await client.query("ROLLBACK"); } catch {}
    try { await client.query("RESET ROLE"); } catch {}
    try { client.release(); } catch {}
  }
  if (roleCreated) {
    try { await pool.query(`DROP OWNED BY "${runtimeRole}"`); } catch {}
    try { await pool.query(`DROP ROLE IF EXISTS "${runtimeRole}"`); } catch {}
  }
  if (schemaCreated) {
    try { await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } catch {}
  }
  await pool.end();
}

try {
  await pool.query(`CREATE ROLE "${runtimeRole}" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`);
  roleCreated = true;
  await pool.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  await pool.query(`CREATE TABLE "${schema}".memberships (
    tenant_id uuid NOT NULL, user_id uuid NOT NULL, active boolean NOT NULL,
    PRIMARY KEY (tenant_id, user_id)
  )`);
  await pool.query(`CREATE TABLE "${schema}".records (
    tenant_id uuid NOT NULL, id integer NOT NULL, value text NOT NULL,
    PRIMARY KEY (tenant_id, id)
  )`);
  await pool.query(`INSERT INTO "${schema}".memberships VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','11111111-1111-4111-8111-111111111111',true)`);
  await pool.query(`INSERT INTO "${schema}".records VALUES
    ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',1,'before')`);

  await pool.query(`ALTER TABLE "${schema}".records ENABLE ROW LEVEL SECURITY`);
  await pool.query(`ALTER TABLE "${schema}".records FORCE ROW LEVEL SECURITY`);
  await pool.query(`CREATE POLICY active_membership_only ON "${schema}".records
    USING (
      tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
      AND EXISTS (
        SELECT 1 FROM "${schema}".memberships m
        WHERE m.tenant_id = records.tenant_id
          AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
          AND m.active
      )
    )
    WITH CHECK (
      tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
      AND EXISTS (
        SELECT 1 FROM "${schema}".memberships m
        WHERE m.tenant_id = records.tenant_id
          AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
          AND m.active
      )
    )`);
  await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${runtimeRole}"`);
  await pool.query(`GRANT SELECT ON "${schema}".memberships TO "${runtimeRole}"`);
  await pool.query(`GRANT SELECT, UPDATE ON "${schema}".records TO "${runtimeRole}"`);

  const revoker = await pool.connect();
  clients.push(revoker);
  const runtime = await pool.connect();
  clients.push(runtime);

  // Revocation obtains the exclusive advisory lock and changes authority,
  // but deliberately has not committed yet.
  await revoker.query("BEGIN");
  await revoker.query("SELECT pg_advisory_xact_lock($1, $2)", [lockClass, lockObject]);
  await revoker.query(`UPDATE "${schema}".memberships SET active = false
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      AND user_id = '11111111-1111-4111-8111-111111111111'`);

  // Negative control: ordinary SQL under a non-owner, NOBYPASSRLS role.
  // It uses the valid context and RLS policy, but omits the advisory lock.
  // Since the revocation is uncommitted, READ COMMITTED still sees active=true.
  await runtime.query("BEGIN");
  await runtime.query(`SET LOCAL ROLE "${runtimeRole}"`);
  await runtime.query(`SELECT set_config('app.tenant_id', $1, true),
    set_config('app.user_id', $2, true)`, [
    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "11111111-1111-4111-8111-111111111111"
  ]);
  const bypass = await runtime.query(`UPDATE "${schema}".records SET value = 'updated-without-authority-lock'
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND id = 1
    RETURNING value`);
  assert.equal(bypass.rowCount, 1,
    "the RLS-protected direct SQL operation should reproduce the missing-lock bypass");
  await runtime.query("COMMIT");

  const whileRevocationOpen = await pool.query(`SELECT value FROM "${schema}".records WHERE id = 1`);
  assert.equal(whileRevocationOpen.rows[0].value, "updated-without-authority-lock",
    "the protected write must have committed while revocation still held the exclusive lock");

  await revoker.query("COMMIT");
  const final = await pool.query(`SELECT active FROM "${schema}".memberships`);
  assert.equal(final.rows[0].active, false);

  console.log("EXPECTED NEGATIVE CONTROL PASSED: direct RLS-protected SQL committed without acquiring the authority lock while revocation held the exclusive lock.");
  console.log("SECURITY FINDING: advisory-lock ordering is voluntary unless every protected SQL path is forced through the same enforcement boundary. Current RLS policies do not acquire this lock.");
  console.log("LIMITATION: disposable PostgreSQL 16 semantics only; this reproduces the current missing-lock integration and does not propose or implement a production control.");
} finally {
  await cleanup();
}
