import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
}
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must contain test, disposable or ci.");
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, application_name: "covert-pulse-invoice-quote-integrity-test" });
const ids = {
  tenant: randomUUID(),
  user: randomUUID(),
  enquiryA: randomUUID(),
  enquiryB: randomUUID(),
  quoteAccepted: randomUUID(),
  quoteIssued: randomUUID(),
  quoteSuperseded: randomUUID(),
  quoteConcurrent: randomUUID()
};
const client = await pool.connect();
let seeded = false;

async function expectSqlState(sql, values, expectedCode, label) {
  const savepoint = "expected_failure_" + randomUUID().replaceAll("-", "");
  await client.query("SAVEPOINT " + savepoint);
  let actual;
  try {
    await client.query(sql, values);
  } catch (error) {
    actual = error.code;
  }
  await client.query("ROLLBACK TO SAVEPOINT " + savepoint);
  await client.query("RELEASE SAVEPOINT " + savepoint);
  assert.equal(actual, expectedCode, label + " (expected SQLSTATE " + expectedCode + ", got " + actual + ")");
}

async function insertQuote({ id, enquiryId, status, issuedAt = null, decidedAt = null, supersededAt = null, amountMinor = 12000 }) {
  await client.query(
    `INSERT INTO quotes
      (id, tenant_id, enquiry_id, reference, description, amount_minor, status,
       issued_at, decided_at, superseded_at, created_by)
     VALUES ($1,$2,$3,$4,'Invoice integrity test',$5,$6,$7,$8,$9,$10)`,
    [id, ids.tenant, enquiryId, "IQ-" + id.slice(0, 8), amountMinor, status, issuedAt, decidedAt, supersededAt, ids.user]
  );
}

async function insertInvoice({ quoteId, enquiryId = ids.enquiryA, amountMinor = 12000, reference = "INV-" + randomUUID().slice(0, 8) }) {
  const result = await client.query(
    `INSERT INTO invoices
      (tenant_id, enquiry_id, quote_id, reference, description, amount_minor, created_by)
     VALUES ($1,$2,$3,$4,'Invoice integrity test',$5,$6)
     RETURNING id`,
    [ids.tenant, enquiryId, quoteId, reference, amountMinor, ids.user]
  );
  return result.rows[0].id;
}

try {
  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id, name) VALUES ($1, 'Invoice quote integrity test')", [ids.tenant]);
  await client.query(
    "INSERT INTO app_users (id, auth_subject) VALUES ($1, $2)",
    [ids.user, "invoice-integrity-" + ids.user]
  );
  await client.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, status) VALUES ($1,$2,'tenant_owner','active')",
    [ids.tenant, ids.user]
  );
  for (const [id, email] of [[ids.enquiryA, "invoice-a@example.test"], [ids.enquiryB, "invoice-b@example.test"]]) {
    await client.query(
      "INSERT INTO enquiries (id, tenant_id, contact_name, email, status, created_by) VALUES ($1,$2,'Invoice Test',$3,'contacted',$4)",
      [id, ids.tenant, email, ids.user]
    );
  }
  await insertQuote({ id: ids.quoteAccepted, enquiryId: ids.enquiryA, status: "accepted", issuedAt: new Date(), decidedAt: new Date() });
  await insertQuote({ id: ids.quoteIssued, enquiryId: ids.enquiryA, status: "issued", issuedAt: new Date() });
  await insertQuote({ id: ids.quoteSuperseded, enquiryId: ids.enquiryA, status: "superseded", issuedAt: new Date(), supersededAt: new Date() });
  await insertQuote({ id: ids.quoteConcurrent, enquiryId: ids.enquiryB, status: "accepted", issuedAt: new Date(), decidedAt: new Date() });
  await client.query("COMMIT");
  seeded = true;

  await client.query("BEGIN");
  await expectSqlState(
    `INSERT INTO invoices (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'INV-ISSUED','Invalid issued quote',12000,$4)`,
    [ids.tenant, ids.enquiryA, ids.quoteIssued, ids.user],
    "23514",
    "invoice from issued quotation is rejected"
  );
  await expectSqlState(
    `INSERT INTO invoices (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'INV-SUPERSEDED','Invalid superseded quote',12000,$4)`,
    [ids.tenant, ids.enquiryA, ids.quoteSuperseded, ids.user],
    "23514",
    "invoice from superseded quotation is rejected"
  );
  await expectSqlState(
    `INSERT INTO invoices (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'INV-WRONG-ENQUIRY','Wrong enquiry',12000,$4)`,
    [ids.tenant, ids.enquiryB, ids.quoteAccepted, ids.user],
    "23514",
    "invoice linked to a different enquiry is rejected"
  );
  await expectSqlState(
    `INSERT INTO invoices (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'INV-WRONG-AMOUNT','Wrong amount',12001,$4)`,
    [ids.tenant, ids.enquiryA, ids.quoteAccepted, ids.user],
    "23514",
    "invoice amount differing from accepted quote is rejected"
  );

  const invoiceId = await insertInvoice({ quoteId: ids.quoteAccepted });
  await expectSqlState(
    "UPDATE invoices SET quote_id=NULL WHERE tenant_id=$1 AND id=$2",
    [ids.tenant, invoiceId],
    "23514",
    "an invoice cannot be detached from its accepted quotation"
  );
  await expectSqlState(
    `INSERT INTO invoices (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
     VALUES ($1,$2,$3,'INV-DUPLICATE','Second invoice',12000,$4)`,
    [ids.tenant, ids.enquiryA, ids.quoteAccepted, ids.user],
    "23505",
    "accepted quotation cannot be invoiced twice"
  );
  await expectSqlState(
    "UPDATE quotes SET status='rejected', decided_at=now() WHERE tenant_id=$1 AND id=$2",
    [ids.tenant, ids.quoteAccepted],
    "23514",
    "invoiced accepted quotation cannot be moved to another status"
  );
  await expectSqlState(
    "UPDATE quotes SET amount_minor=12001 WHERE tenant_id=$1 AND id=$2",
    [ids.tenant, ids.quoteAccepted],
    "23514",
    "invoiced accepted quotation amount cannot be changed"
  );
  await client.query("COMMIT");

  // Competing invoice conversions must be serialised by the unique
  // (tenant_id, quote_id) index. Both requests run in independent transactions.
  async function competingConversion(reference) {
    const contender = await pool.connect();
    try {
      await contender.query("BEGIN");
      const result = await contender.query(
        `INSERT INTO invoices
          (tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by)
         VALUES ($1,$2,$3,$4,'Concurrent invoice conversion',12000,$5)
         RETURNING id`,
        [ids.tenant, ids.enquiryB, ids.quoteConcurrent, reference, ids.user]
      );
      await contender.query("COMMIT");
      return { status: "created", id: result.rows[0].id };
    } catch (error) {
      try { await contender.query("ROLLBACK"); } catch {}
      return { status: "rejected", code: error.code };
    } finally {
      contender.release();
    }
  }

  const competing = await Promise.all([
    competingConversion("INV-RACE-A"),
    competingConversion("INV-RACE-B")
  ]);
  assert.equal(competing.filter(result => result.status === "created").length, 1,
    "exactly one concurrent conversion may create an invoice");
  assert.equal(competing.filter(result => result.status === "rejected" && result.code === "23505").length, 1,
    "the losing conversion must fail on the unique accepted-quote constraint");
  const concurrentInvoices = await client.query(
    "SELECT COUNT(*)::integer AS count FROM invoices WHERE tenant_id=$1 AND quote_id=$2",
    [ids.tenant, ids.quoteConcurrent]
  );
  assert.equal(concurrentInvoices.rows[0].count, 1,
    "the accepted quotation must have exactly one invoice after concurrent conversion");
  console.log("PASS: invoice quotation status, enquiry, amount, uniqueness, accepted-quote immutability, and concurrent conversion.");
} finally {
  try { await client.query("ROLLBACK"); } catch {}
  if (seeded) {
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM invoices WHERE tenant_id=$1", [ids.tenant]);
      await client.query("DELETE FROM quotes WHERE tenant_id=$1", [ids.tenant]);
      await client.query("DELETE FROM enquiries WHERE tenant_id=$1", [ids.tenant]);
      await client.query("DELETE FROM tenant_memberships WHERE tenant_id=$1", [ids.tenant]);
      await client.query("DELETE FROM app_users WHERE id=$1", [ids.user]);
      await client.query("DELETE FROM tenants WHERE id=$1", [ids.tenant]);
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
