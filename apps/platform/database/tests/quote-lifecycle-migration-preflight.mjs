import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set CP_DISPOSABLE_DATABASE_URL to a disposable PostgreSQL database containing migrations 001–006 only.");
}
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must contain test, disposable or ci.");
}

const migration = await readFile(
  new URL("../migrations/007_quote_lifecycle_integrity.sql", import.meta.url),
  "utf8"
);
const pool = new pg.Pool({ connectionString: databaseUrl, max: 1, application_name: "covert-pulse-quote-migration-preflight-test" });
const client = await pool.connect();
const tenantId = randomUUID();
const userId = randomUUID();
const enquiryId = randomUUID();
const quoteOne = randomUUID();
const quoteTwo = randomUUID();
let seeded = false;

try {
  const existing = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quotes' AND column_name = 'superseded_at'"
  );
  assert.equal(existing.rowCount, 0, "migration-preflight test must start before migration 007");

  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id, name) VALUES ($1, 'Migration 007 preflight test')", [tenantId]);
  await client.query(
    "INSERT INTO app_users (id, auth_issuer, auth_subject) VALUES ($1, 'https://migration-test.example.test', $2)",
    [userId, "migration-" + userId]
  );
  await client.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, status) VALUES ($1, $2, 'tenant_owner', 'active')",
    [tenantId, userId]
  );
  await client.query(
    "INSERT INTO enquiries (id, tenant_id, contact_name, email, status, created_by) VALUES ($1, $2, 'Duplicate Accepted', 'migration@example.test', 'contacted', $3)",
    [enquiryId, tenantId, userId]
  );
  for (const [id, reference] of [[quoteOne, "MIG-ACCEPTED-1"], [quoteTwo, "MIG-ACCEPTED-2"]]) {
    await client.query(
      `INSERT INTO quotes
         (id, tenant_id, enquiry_id, reference, description, amount_minor,
          status, issued_at, decided_at, created_by)
       VALUES ($1, $2, $3, $4, 'Historical accepted quote', 10000,
               'accepted', now() - interval '2 days', now() - interval '1 day', $5)`,
      [id, tenantId, enquiryId, reference, userId]
    );
  }
  await client.query("COMMIT");
  seeded = true;

  let migrationError;
  try {
    await client.query(migration);
  } catch (error) {
    migrationError = error;
    await client.query("ROLLBACK");
  }
  assert.equal(migrationError?.code, "23514", "duplicate accepted history must stop migration 007 with check_violation");
  assert.match(migrationError.message, /multiple accepted quotations exist/);

  const rolledBackColumn = await client.query(
    "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'quotes' AND column_name = 'superseded_at'"
  );
  assert.equal(rolledBackColumn.rowCount, 0, "failed migration must roll back the added timestamp column");

  const remaining = await client.query(
    "SELECT count(*)::int AS count FROM quotes WHERE tenant_id = $1 AND enquiry_id = $2 AND status = 'accepted'",
    [tenantId, enquiryId]
  );
  assert.equal(remaining.rows[0].count, 2, "failed migration must preserve the historical duplicate rows");

  await client.query("DELETE FROM quotes WHERE id = $1", [quoteTwo]);
  await client.query(migration);

  const applied = await client.query(
    `SELECT
       EXISTS (SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'quotes' AND column_name = 'superseded_at') AS has_superseded_at,
       to_regclass('public.quotes_one_accepted_per_enquiry_idx') IS NOT NULL AS has_accepted_unique_index,
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'quotes_enquiry_eligibility_guard' AND NOT tgisinternal) AS has_quote_guard,
       EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'enquiries_open_quote_closure_guard' AND NOT tgisinternal) AS has_closure_guard`
  );
  assert.deepEqual(applied.rows[0], {
    has_superseded_at: true,
    has_accepted_unique_index: true,
    has_quote_guard: true,
    has_closure_guard: true
  });

  console.log("PASS: migration 007 rejects duplicate accepted history atomically, preserves rows on rollback, and applies with a single accepted quotation.");
} finally {
  try { await client.query("ROLLBACK"); } catch {}
  if (seeded) {
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM quotes WHERE tenant_id = $1", [tenantId]);
      await client.query("DELETE FROM enquiries WHERE tenant_id = $1", [tenantId]);
      await client.query("DELETE FROM tenant_memberships WHERE tenant_id = $1", [tenantId]);
      await client.query("DELETE FROM app_users WHERE id = $1", [userId]);
      await client.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      console.error("Fixture cleanup failed:", error);
      throw error;
    }
  }
  client.release();
  await pool.end();
}
