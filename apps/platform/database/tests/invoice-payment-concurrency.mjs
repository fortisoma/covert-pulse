import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 4, application_name: "covert-pulse-payment-concurrency-test" });
const ids = { tenant: randomUUID(), user: randomUUID(), enquiry: randomUUID() };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function createInvoice(client, reference, amountMinor = 10000) {
  const r = await client.query(
    `INSERT INTO invoices (tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,created_by)
     VALUES ($1,$2,$3,'Payment concurrency test',$4,'issued',now(),$5) RETURNING id`,
    [ids.tenant, ids.enquiry, reference, amountMinor, ids.user]
  );
  return r.rows[0].id;
}
async function lockInvoice(client, invoiceId) {
  return client.query("SELECT id,status,amount_minor FROM invoices WHERE tenant_id=$1 AND id=$2 FOR UPDATE", [ids.tenant, invoiceId]);
}
async function insertPayment(client, invoiceId, entryType, amountMinor, reversalId = null) {
  const r = await client.query(
    `INSERT INTO invoice_payments
      (tenant_id,invoice_id,entry_type,amount_minor,reversal_of_payment_id,recorded_by,received_at)
     VALUES ($1,$2,$3,$4,$5,$6,now()) RETURNING id`,
    [ids.tenant, invoiceId, entryType, amountMinor, reversalId, ids.user]
  );
  return r.rows[0].id;
}
async function competingMutation(invoiceId, first, second, label) {
  const a = await pool.connect();
  const b = await pool.connect();
  try {
    await a.query("BEGIN");
    await lockInvoice(a, invoiceId);
    await first(a);

    await b.query("BEGIN");
    const waitingLock = lockInvoice(b, invoiceId);
    // Give PostgreSQL time to enqueue the second transaction behind the first.
    await pause(75);
    await a.query("COMMIT");
    await waitingLock;

    try {
      await second(b);
    } catch (error) {
      if (error.code !== "23514") throw error;
      await b.query("ROLLBACK");
      return error;
    }
    await b.query("ROLLBACK");
    throw new Error(label + ": competing mutation unexpectedly succeeded");
  } catch (error) {
    if (error.message === label + ": competing mutation unexpectedly succeeded") throw error;
    if (b) { try { await b.query("ROLLBACK"); } catch {} }
    throw error;
  } finally {
    try { await a.query("ROLLBACK"); } catch {}
    try { await b.query("ROLLBACK"); } catch {}
    a.release();
    b.release();
  }
}

try {
  const setup = await pool.connect();
  const invoices = {};
  let receiptId;
  try {
    await setup.query("BEGIN");
    await setup.query("INSERT INTO tenants (id,name) VALUES ($1,'Payment concurrency test')", [ids.tenant]);
    await setup.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)", [ids.user,"payment-concurrency-" + ids.user]);
    await setup.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')", [ids.tenant,ids.user]);
    await setup.query("INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Payment Test','payment-concurrency@example.test','contacted',$3)", [ids.enquiry,ids.tenant,ids.user]);

    invoices.receiptRace = await createInvoice(setup,"PAY-RACE-RECEIPT");
    invoices.refundRace = await createInvoice(setup,"PAY-RACE-REFUND");
    receiptId = await insertPayment(setup,invoices.refundRace,"receipt",10000);
    await setup.query("UPDATE invoices SET status='paid',version=version+1 WHERE id=$1",[invoices.refundRace]);
    invoices.idempotency = await createInvoice(setup,"PAY-RACE-IDEMPOTENCY");
    await setup.query("COMMIT");
  } catch (error) {
    try { await setup.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    setup.release();
  }

  await competingMutation(
    invoices.receiptRace,
    async client => {
      await insertPayment(client,invoices.receiptRace,"receipt",7000);
      await client.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[invoices.receiptRace]);
    },
    client => insertPayment(client,invoices.receiptRace,"receipt",7000),
    "concurrent receipt overpayment"
  );
  const receiptState = await pool.query(
    "SELECT i.status,COALESCE(SUM(CASE WHEN p.entry_type='receipt' THEN p.amount_minor ELSE -p.amount_minor END),0)::bigint AS net FROM invoices i LEFT JOIN invoice_payments p ON p.tenant_id=i.tenant_id AND p.invoice_id=i.id WHERE i.id=$1 GROUP BY i.id",
    [invoices.receiptRace]
  );
  assert.equal(receiptState.rows[0].status,"partially_paid");
  assert.equal(Number(receiptState.rows[0].net),7000);

  await competingMutation(
    invoices.refundRace,
    async client => {
      await insertPayment(client,invoices.refundRace,"refund",7000,receiptId);
      await client.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[invoices.refundRace]);
    },
    client => insertPayment(client,invoices.refundRace,"refund",7000,receiptId),
    "concurrent refund beyond original receipt"
  );
  const refundState = await pool.query(
    "SELECT COALESCE(SUM(amount_minor),0)::bigint AS refunded FROM invoice_payments WHERE tenant_id=$1 AND invoice_id=$2 AND entry_type='refund'",
    [ids.tenant,invoices.refundRace]
  );
  assert.equal(Number(refundState.rows[0].refunded),7000);

  // Simulate the repository's insert-on-conflict + row-lock claim protocol.
  const key = "same-request-" + randomUUID();
  const requestHash = "a".repeat(64);
  const conflictingHash = "b".repeat(64);
  const c1 = await pool.connect();
  const c2 = await pool.connect();
  try {
    await c1.query("BEGIN");
    await lockInvoice(c1,invoices.idempotency);
    await c1.query(
      `INSERT INTO invoice_payment_idempotency
        (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
       VALUES ($1,$2,$3,$4,'receipt',$5)`,
      [ids.tenant,key,requestHash,invoices.idempotency,ids.user]
    );
    const originalPaymentId = await insertPayment(c1,invoices.idempotency,"receipt",1000);
    await c1.query("UPDATE invoice_payment_idempotency SET payment_id=$3 WHERE tenant_id=$1 AND idempotency_key=$2",[ids.tenant,key,originalPaymentId]);
    await c1.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[invoices.idempotency]);

    await c2.query("BEGIN");
    const waitingLock = lockInvoice(c2,invoices.idempotency);
    await pause(75);
    await c1.query("COMMIT");
    await waitingLock;
    await c2.query(
      `INSERT INTO invoice_payment_idempotency
        (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
       VALUES ($1,$2,$3,$4,'receipt',$5)
       ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [ids.tenant,key,requestHash,invoices.idempotency,ids.user]
    );
    const replay = await c2.query(
      "SELECT request_hash,invoice_id,payment_id FROM invoice_payment_idempotency WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE",
      [ids.tenant,key]
    );
    assert.equal(replay.rows.length,1);
    assert.equal(replay.rows[0].request_hash,requestHash);
    assert.equal(replay.rows[0].invoice_id,invoices.idempotency);
    assert.equal(replay.rows[0].payment_id,originalPaymentId);

    await c2.query(
      `INSERT INTO invoice_payment_idempotency
        (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
       VALUES ($1,$2,$3,$4,'receipt',$5)
       ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
      [ids.tenant,key,conflictingHash,invoices.idempotency,ids.user]
    );
    const conflicting = await c2.query(
      "SELECT request_hash,payment_id FROM invoice_payment_idempotency WHERE tenant_id=$1 AND idempotency_key=$2",
      [ids.tenant,key]
    );
    assert.notEqual(conflicting.rows[0].request_hash,conflictingHash,"same key with a different payload must remain distinguishable as a conflict");
    assert.equal(conflicting.rows[0].payment_id,originalPaymentId);
    const count = await c2.query(
      "SELECT COUNT(*)::integer AS count FROM invoice_payments WHERE tenant_id=$1 AND invoice_id=$2",
      [ids.tenant,invoices.idempotency]
    );
    assert.equal(count.rows[0].count,1,"concurrent retry must not create a second ledger entry");
    await c2.query("COMMIT");
  } finally {
    try { await c1.query("ROLLBACK"); } catch {}
    try { await c2.query("ROLLBACK"); } catch {}
    c1.release();
    c2.release();
  }

  console.log("PASS: PostgreSQL serialises concurrent receipts/refunds and preserves idempotent replay without duplicate ledger entries.");
  console.log("NOTE: committed fixtures remain in this disposable database; use a fresh CI/test database.");
} finally {
  await pool.end();
}
