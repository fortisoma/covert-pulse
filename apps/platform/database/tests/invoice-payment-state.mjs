import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 2, application_name: "covert-pulse-invoice-payment-state-test" });
const ids = { tenant: randomUUID(), user: randomUUID(), enquiry: randomUUID(), otherEnquiry: randomUUID() };
const client = await pool.connect();

async function expectSqlState(sql, values, expectedCode, label) {
  const savepoint = "expected_failure_" + randomUUID().replaceAll("-", "");
  await client.query("SAVEPOINT " + savepoint);
  let actual;
  try { await client.query(sql, values); } catch (error) { actual = error.code; }
  await client.query("ROLLBACK TO SAVEPOINT " + savepoint);
  await client.query("RELEASE SAVEPOINT " + savepoint);
  assert.equal(actual, expectedCode, label + " (expected SQLSTATE " + expectedCode + ", got " + actual + ")");
}

async function expectDeferredFailure(work, label) {
  const savepoint = "deferred_failure_" + randomUUID().replaceAll("-", "");
  await client.query("SAVEPOINT " + savepoint);
  let actual;
  try {
    await work();
    await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency IMMEDIATE");
  } catch (error) { actual = error.code; }
  await client.query("ROLLBACK TO SAVEPOINT " + savepoint);
  await client.query("RELEASE SAVEPOINT " + savepoint);
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency DEFERRED");
  assert.equal(actual, "23514", label + " (expected deferred SQLSTATE 23514, got " + actual + ")");
}

async function createInvoice(reference) {
  const result = await client.query(
    `INSERT INTO invoices (tenant_id,enquiry_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'Payment state test',10000,$4) RETURNING id`,
    [ids.tenant, ids.enquiry, reference, ids.user]
  );
  return result.rows[0].id;
}
async function issueInvoice(invoiceId) {
  await client.query("UPDATE invoices SET status='issued', issued_at=now() WHERE tenant_id=$1 AND id=$2", [ids.tenant, invoiceId]);
}
async function addEntry(invoiceId, entryType, amountMinor, reversalOfPaymentId = null) {
  const result = await client.query(
    `INSERT INTO invoice_payments
      (tenant_id,invoice_id,entry_type,amount_minor,reversal_of_payment_id,recorded_by,received_at)
     VALUES ($1,$2,$3,$4,$5,$6,now()) RETURNING id`,
    [ids.tenant, invoiceId, entryType, amountMinor, reversalOfPaymentId, ids.user]
  );
  return result.rows[0].id;
}

try {
  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id,name) VALUES ($1,'Invoice payment state test')", [ids.tenant]);
  await client.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)", [ids.user,"invoice-payment-state-" + ids.user]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')", [ids.tenant,ids.user]);
  for (const [id,email] of [[ids.enquiry,"payment-state-a@example.test"],[ids.otherEnquiry,"payment-state-b@example.test"]]) {
    await client.query("INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Payment Test',$3,'contacted',$4)", [id,ids.tenant,email,ids.user]);
  }
  const draft = await createInvoice("PAY-DRAFT");
  await expectSqlState(
    `INSERT INTO invoice_payments (tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at)
     VALUES ($1,$2,'receipt',1000,$3,now())`,
    [ids.tenant,draft,ids.user],"23514","receipt against draft invoice is rejected"
  );

  const voidInvoice = await createInvoice("PAY-VOID");
  await client.query("UPDATE invoices SET status='void',issued_at=now() WHERE id=$1",[voidInvoice]);
  await expectSqlState(
    `INSERT INTO invoice_payments (tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at)
     VALUES ($1,$2,'receipt',1000,$3,now())`,
    [ids.tenant,voidInvoice,ids.user],"23514","receipt against void invoice is rejected"
  );

  const invoice = await createInvoice("PAY-VALID");
  await issueInvoice(invoice);
  const receipt = await addEntry(invoice,"receipt",4000);

  const claimKey = "payment-state-claim-" + randomUUID();
  await expectSqlState(
    `INSERT INTO invoice_payment_idempotency
      (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,payment_id,created_by)
     VALUES ($1,$2,$3,$4,'receipt',$5,$6)`,
    [ids.tenant,claimKey,"a".repeat(64),invoice,receipt,ids.user],
    "55000","idempotency claim cannot be inserted already settled"
  );
  await client.query(
    `INSERT INTO invoice_payment_idempotency
      (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
     VALUES ($1,$2,$3,$4,'receipt',$5)`,
    [ids.tenant,claimKey,"a".repeat(64),invoice,ids.user]
  );
  await client.query(
    "UPDATE invoice_payment_idempotency SET payment_id=$3 WHERE tenant_id=$1 AND idempotency_key=$2",
    [ids.tenant,claimKey,receipt]
  );
  await expectSqlState(
    "UPDATE invoice_payment_idempotency SET request_hash=$3 WHERE tenant_id=$1 AND idempotency_key=$2",
    [ids.tenant,claimKey,"b".repeat(64)],
    "55000","settled idempotency request hash is immutable"
  );
  await expectSqlState(
    "UPDATE invoice_payment_idempotency SET payment_id=NULL WHERE tenant_id=$1 AND idempotency_key=$2",
    [ids.tenant,claimKey],
    "55000","idempotency settlement cannot be cleared"
  );
  await expectSqlState(
    "DELETE FROM invoice_payment_idempotency WHERE tenant_id=$1 AND idempotency_key=$2",
    [ids.tenant,claimKey],
    "55000","idempotency claims are append-only"
  );

  await client.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[invoice]);
  await expectSqlState("UPDATE invoices SET amount_minor=11000 WHERE id=$1",[invoice],"23514","invoice amount is immutable after payment activity");
  await expectSqlState("UPDATE invoices SET enquiry_id=$2 WHERE id=$1",[invoice,ids.otherEnquiry],"23514","invoice enquiry basis is immutable after payment activity");
  await expectDeferredFailure(
    () => client.query("UPDATE invoices SET status='void' WHERE id=$1",[invoice]),
    "payment-bearing invoice cannot be voided"
  );
  await expectDeferredFailure(
    () => client.query("UPDATE invoices SET status='paid' WHERE id=$1",[invoice]),
    "paid status without full ledger settlement is rejected"
  );

  await addEntry(invoice,"refund",1000,receipt);
  await client.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[invoice]);
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency IMMEDIATE");
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency DEFERRED");

  const fullyPaid = await createInvoice("PAY-FULL");
  await issueInvoice(fullyPaid);
  await addEntry(fullyPaid,"receipt",10000);
  await client.query("UPDATE invoices SET status='paid',version=version+1 WHERE id=$1",[fullyPaid]);
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency IMMEDIATE");
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency DEFERRED");
  await addEntry(fullyPaid,"refund",1000,(await client.query(
    "SELECT id FROM invoice_payments WHERE tenant_id=$1 AND invoice_id=$2 AND entry_type='receipt'",
    [ids.tenant,fullyPaid]
  )).rows[0].id);
  await client.query("UPDATE invoices SET status='partially_paid',version=version+1 WHERE id=$1",[fullyPaid]);
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency IMMEDIATE");
  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency DEFERRED");

  await expectDeferredFailure(
    async () => {
      const unbacked = await createInvoice("PAY-UNBACKED");
      await client.query("UPDATE invoices SET status='paid',issued_at=now() WHERE id=$1",[unbacked]);
    },
    "paid status without any ledger entries is rejected"
  );

  await client.query("SET CONSTRAINTS invoices_payment_state_consistency, invoice_payments_state_consistency IMMEDIATE");
  console.log("PASS: payment eligibility, immutable invoice basis, one-way append-only idempotency claims, and deferred invoice/ledger state consistency.");
} finally {
  // The disposable fixture is deliberately rolled back as one transaction.
  // This also preserves the append-only payment ledger; no cleanup DELETE is attempted.
  try { await client.query("ROLLBACK"); } catch {}
  client.release();
  await pool.end();
}
