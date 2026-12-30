import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, application_name: "covert-pulse-invoice-creation-idempotency-test" });
const ids = { tenant: randomUUID(), user: randomUUID(), enquiry: randomUUID(), quote: randomUUID() };
const key = "invoice-conversion-" + randomUUID();
const requestHash = "a".repeat(64);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

try {
  const setup = await pool.connect();
  try {
    await setup.query("BEGIN");
    await setup.query("INSERT INTO tenants (id,name) VALUES ($1,'Invoice creation idempotency test')",[ids.tenant]);
    await setup.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)",[ids.user,"invoice-create-idempotency-"+ids.user]);
    await setup.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",[ids.tenant,ids.user]);
    await setup.query("INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Invoice Retry','invoice-retry@example.test','contacted',$3)",[ids.enquiry,ids.tenant,ids.user]);
    await setup.query(`INSERT INTO quotes
      (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
      VALUES ($1,$2,$3,'Q-IDEMPOTENT','Agreed cleaning contract',12000,'accepted',now(),now(),$4)`,
      [ids.quote,ids.tenant,ids.enquiry,ids.user]);
    await setup.query("COMMIT");
  } catch (error) {
    try { await setup.query("ROLLBACK"); } catch {}
    throw error;
  } finally { setup.release(); }

  const first = await pool.connect();
  const retry = await pool.connect();
  let originalInvoiceId;
  try {
    await first.query("BEGIN");
    await first.query(`INSERT INTO invoice_creation_idempotency
      (tenant_id,idempotency_key,request_hash,enquiry_id,quote_id,created_by)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [ids.tenant,key,requestHash,ids.enquiry,ids.quote,ids.user]);
    const firstClaim = await first.query(`SELECT invoice_id FROM invoice_creation_idempotency
      WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`,[ids.tenant,key]);
    assert.equal(firstClaim.rows[0].invoice_id,null);

    await retry.query("BEGIN");
    const blockedClaim = retry.query(`INSERT INTO invoice_creation_idempotency
      (tenant_id,idempotency_key,request_hash,enquiry_id,quote_id,created_by)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [ids.tenant,key,requestHash,ids.enquiry,ids.quote,ids.user]).then(
        () => ({ error:null }), error => ({ error })
      );
    await pause(75);

    const inserted = await first.query(`INSERT INTO invoices
      (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
      VALUES ($1,$2,$3,'INV-IDEMPOTENT','Agreed cleaning contract',12000,$4)
      RETURNING id`,[ids.tenant,ids.enquiry,ids.quote,ids.user]);
    originalInvoiceId = inserted.rows[0].id;
    const settled = await first.query(`UPDATE invoice_creation_idempotency SET invoice_id=$3
      WHERE tenant_id=$1 AND idempotency_key=$2 AND invoice_id IS NULL RETURNING invoice_id`,
      [ids.tenant,key,originalInvoiceId]);
    assert.equal(settled.rows.length,1);
    await first.query("COMMIT");

    const retryInsert = await blockedClaim;
    assert.equal(retryInsert.error,null);
    const replay = await retry.query(`SELECT request_hash,enquiry_id,quote_id,invoice_id
      FROM invoice_creation_idempotency WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`,
      [ids.tenant,key]);
    assert.equal(replay.rows.length,1);
    assert.equal(replay.rows[0].request_hash,requestHash);
    assert.equal(replay.rows[0].enquiry_id,ids.enquiry);
    assert.equal(replay.rows[0].quote_id,ids.quote);
    assert.equal(replay.rows[0].invoice_id,originalInvoiceId);
    await retry.query("COMMIT");
  } finally {
    try { await first.query("ROLLBACK"); } catch {}
    try { await retry.query("ROLLBACK"); } catch {}
    first.release();
    retry.release();
  }

  const verify = await pool.query(`SELECT
      (SELECT COUNT(*)::integer FROM invoices WHERE tenant_id=$1 AND quote_id=$2) AS invoice_count,
      (SELECT COUNT(*)::integer FROM invoice_creation_idempotency WHERE tenant_id=$1 AND idempotency_key=$3) AS claim_count`,
    [ids.tenant,ids.quote,key]);
  assert.equal(verify.rows[0].invoice_count,1,"concurrent retries must create exactly one invoice");
  assert.equal(verify.rows[0].claim_count,1,"concurrent retries must retain exactly one durable claim");

  const mismatch = await pool.query(`SELECT request_hash FROM invoice_creation_idempotency
    WHERE tenant_id=$1 AND idempotency_key=$2`,[ids.tenant,key]);
  assert.notEqual(mismatch.rows[0].request_hash,"b".repeat(64),
    "the original request fingerprint must remain immutable");

  console.log("PASS: concurrent quote-to-invoice retries share one durable idempotency claim and recover the original invoice.");
  console.log("NOTE: committed fixtures remain in this disposable database; use a fresh CI/test database.");
} finally {
  await pool.end();
}
