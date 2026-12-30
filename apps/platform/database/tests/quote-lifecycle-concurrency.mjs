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

const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 8,
  application_name: "covert-pulse-quote-lifecycle-test"
});
const ids = {
  tenant: randomUUID(),
  user: randomUUID(),
  enquiryNew: randomUUID(),
  enquiryEligible: randomUUID(),
  enquiryCloseFirst: randomUUID(),
  enquiryQuoteFirst: randomUUID()
};

async function insertEnquiry(client, id, status = "new") {
  await client.query(
    `INSERT INTO enquiries (id, tenant_id, contact_name, email, status, created_by)
     VALUES ($1, $2, 'Lifecycle Test', 'lifecycle@example.test', $3, $4)`,
    [id, ids.tenant, status, ids.user]
  );
}

async function insertQuote(client, {
  id = randomUUID(),
  enquiryId,
  reference = "QL-" + randomUUID().slice(0, 8),
  status = "draft",
  issuedAt = null,
  decidedAt = null,
  supersededAt = null
}) {
  await client.query(
    `INSERT INTO quotes
       (id, tenant_id, enquiry_id, reference, description, amount_minor,
        status, issued_at, decided_at, superseded_at, created_by)
     VALUES ($1, $2, $3, $4, 'Lifecycle integration test', 10000,
             $5, $6, $7, $8, $9)`,
    [id, ids.tenant, enquiryId, reference, status, issuedAt, decidedAt, supersededAt, ids.user]
  );
  return id;
}

async function expectSqlState(client, sql, values, expectedCode, label) {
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

async function waitUntilBlocked(observer, pid, label) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const result = await observer.query(
      "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
      [pid]
    );
    if (result.rows[0]?.wait_event_type === "Lock") return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(label + ": competing transaction did not reach a lock wait");
}

const admin = await pool.connect();
let acceptanceA;
let acceptanceB;
let closureA;
let quoteB;
let quoteA;
let closureB;
let seeded = false;

try {
  await admin.query("BEGIN");
  await admin.query(
    "INSERT INTO tenants (id, name) VALUES ($1, 'Quotation lifecycle integration test')",
    [ids.tenant]
  );
  await admin.query(
    "INSERT INTO app_users (id, auth_issuer, auth_subject) VALUES ($1, 'https://lifecycle.example.test', $2)",
    [ids.user, "lifecycle-" + ids.user]
  );
  await admin.query(
    "INSERT INTO tenant_memberships (tenant_id, user_id, role, status) VALUES ($1, $2, 'tenant_owner', 'active')",
    [ids.tenant, ids.user]
  );
  await insertEnquiry(admin, ids.enquiryNew, "new");
  await insertEnquiry(admin, ids.enquiryEligible, "contacted");
  await insertEnquiry(admin, ids.enquiryCloseFirst, "contacted");
  await insertEnquiry(admin, ids.enquiryQuoteFirst, "contacted");
  await admin.query("COMMIT");
  seeded = true;

  await admin.query("BEGIN");
  await insertQuote(admin, { enquiryId: ids.enquiryNew, status: "draft" });
  await expectSqlState(
    admin,
    `INSERT INTO quotes (tenant_id, enquiry_id, reference, description, amount_minor, status, issued_at, created_by)
     VALUES ($1, $2, $3, 'Issued against new enquiry', 10000, 'issued', now(), $4)`,
    [ids.tenant, ids.enquiryNew, "QL-NEW-ISSUED", ids.user],
    "23514",
    "issued quote against new enquiry is rejected"
  );
  await expectSqlState(
    admin,
    "UPDATE enquiries SET status = 'won' WHERE tenant_id = $1 AND id = $2",
    [ids.tenant, ids.enquiryNew],
    "23514",
    "enquiry with draft quote cannot close"
  );
  await admin.query("ROLLBACK");

  await admin.query("BEGIN");
  await insertQuote(admin, { enquiryId: ids.enquiryEligible, status: "issued", issuedAt: new Date() });
  await expectSqlState(
    admin,
    "UPDATE enquiries SET status = 'lost' WHERE tenant_id = $1 AND id = $2",
    [ids.tenant, ids.enquiryEligible],
    "23514",
    "enquiry with issued quote cannot close"
  );
  await admin.query(
    "UPDATE quotes SET status = 'withdrawn' WHERE tenant_id = $1 AND enquiry_id = $2 AND status = 'issued'",
    [ids.tenant, ids.enquiryEligible]
  );
  await admin.query(
    "UPDATE enquiries SET status = 'won' WHERE tenant_id = $1 AND id = $2",
    [ids.tenant, ids.enquiryEligible]
  );
  await expectSqlState(
    admin,
    `INSERT INTO quotes (tenant_id, enquiry_id, reference, description, amount_minor, status, created_by)
     VALUES ($1, $2, 'QL-CLOSED-DRAFT', 'Draft against closed enquiry', 10000, 'draft', $3)`,
    [ids.tenant, ids.enquiryEligible, ids.user],
    "23514",
    "draft quote against closed enquiry is rejected"
  );
  await admin.query("COMMIT");

  await admin.query("BEGIN");
  await insertQuote(admin, {
    enquiryId: ids.enquiryEligible,
    status: "superseded",
    supersededAt: new Date()
  });
  await insertQuote(admin, {
    enquiryId: ids.enquiryEligible,
    status: "superseded",
    issuedAt: new Date(),
    supersededAt: new Date()
  });
  await expectSqlState(
    admin,
    `INSERT INTO quotes
       (tenant_id, enquiry_id, reference, description, amount_minor, status,
        issued_at, decided_at, superseded_at, created_by)
     VALUES ($1, $2, 'QL-BAD-SUPERSEDED', 'Invalid superseded', 10000,
             'superseded', now(), now(), now(), $3)`,
    [ids.tenant, ids.enquiryEligible, ids.user],
    "23514",
    "superseded quote with decided_at is rejected"
  );
  await expectSqlState(
    admin,
    `INSERT INTO quotes
       (tenant_id, enquiry_id, reference, description, amount_minor, status,
        issued_at, decided_at, superseded_at, created_by)
     VALUES ($1, $2, 'QL-BAD-ACCEPTED', 'Invalid accepted', 10000,
             'accepted', now(), now(), now(), $3)`,
    [ids.tenant, ids.enquiryEligible, ids.user],
    "23514",
    "accepted quote with superseded_at is rejected"
  );
  await admin.query("ROLLBACK");

  // The partial unique index arbitrates concurrent acceptance attempts.
  const acceptedEnquiry = randomUUID();
  await admin.query("INSERT INTO enquiries (id, tenant_id, contact_name, email, status, created_by) VALUES ($1, $2, 'Concurrent Acceptance', 'accept@example.test', 'contacted', $3)", [acceptedEnquiry, ids.tenant, ids.user]);
  const acceptedOne = await insertQuote(admin, { enquiryId: acceptedEnquiry, status: "issued", issuedAt: new Date() });
  const acceptedTwo = await insertQuote(admin, { enquiryId: acceptedEnquiry, status: "issued", issuedAt: new Date() });
  acceptanceA = await pool.connect();
  acceptanceB = await pool.connect();
  await acceptanceA.query("BEGIN");
  await acceptanceB.query("BEGIN");
  const pidB = (await acceptanceB.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  await acceptanceA.query("UPDATE quotes SET status = 'accepted', decided_at = now() WHERE id = $1", [acceptedOne]);
  const losingAcceptance = acceptanceB.query(
    "UPDATE quotes SET status = 'accepted', decided_at = now() WHERE id = $1",
    [acceptedTwo]
  ).then(() => ({ error: null }), error => ({ error }));
  await waitUntilBlocked(admin, pidB, "concurrent quote acceptance");
  await acceptanceA.query("COMMIT");
  const acceptanceResult = await losingAcceptance;
  assert.equal(acceptanceResult.error?.code, "23505", "competing acceptance must lose to the unique accepted-quote index");
  await acceptanceB.query("ROLLBACK");

  // Closure wins the parent-row lock: a competing draft insert must re-read
  // the committed closed status and fail in the quote trigger.
  closureA = await pool.connect();
  quoteB = await pool.connect();
  await closureA.query("BEGIN");
  await quoteB.query("BEGIN");
  await closureA.query("UPDATE enquiries SET status = 'won' WHERE id = $1", [ids.enquiryCloseFirst]);
  const pidQuote = (await quoteB.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const losingInsert = insertQuote(quoteB, { enquiryId: ids.enquiryCloseFirst })
    .then(() => ({ error: null }), error => ({ error }));
  await waitUntilBlocked(admin, pidQuote, "enquiry closure before quote insert");
  await closureA.query("COMMIT");
  const insertResult = await losingInsert;
  assert.equal(insertResult.error?.code, "23514", "quote insert must observe the committed closed enquiry");
  await quoteB.query("ROLLBACK");

  // Quote creation wins the parent-row lock: closure must observe the newly
  // committed unresolved quotation and reject the close.
  quoteA = await pool.connect();
  closureB = await pool.connect();
  await quoteA.query("BEGIN");
  await closureB.query("BEGIN");
  await insertQuote(quoteA, { enquiryId: ids.enquiryQuoteFirst });
  const pidClosure = (await closureB.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
  const losingClosure = closureB.query(
    "UPDATE enquiries SET status = 'lost' WHERE id = $1",
    [ids.enquiryQuoteFirst]
  ).then(() => ({ error: null }), error => ({ error }));
  await waitUntilBlocked(admin, pidClosure, "quote insert before enquiry closure");
  await quoteA.query("COMMIT");
  const closureResult = await losingClosure;
  assert.equal(closureResult.error?.code, "23514", "enquiry closure must observe the committed unresolved quotation");
  await closureB.query("ROLLBACK");

  console.log("PASS: quotation lifecycle checks, accepted-quote uniqueness, and both enquiry/quote lock-order races.");
} finally {
  for (const client of [acceptanceA, acceptanceB, closureA, quoteB, quoteA, closureB]) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch {}
      client.release();
    }
  }
  try { await admin.query("ROLLBACK"); } catch {}
  if (seeded) {
    try {
      await admin.query("BEGIN");
      await admin.query("DELETE FROM quotes WHERE tenant_id = $1", [ids.tenant]);
      await admin.query("DELETE FROM enquiries WHERE tenant_id = $1", [ids.tenant]);
      await admin.query("DELETE FROM tenant_memberships WHERE tenant_id = $1", [ids.tenant]);
      await admin.query("DELETE FROM app_users WHERE id = $1", [ids.user]);
      await admin.query("DELETE FROM tenants WHERE id = $1", [ids.tenant]);
      await admin.query("COMMIT");
    } catch (error) {
      try { await admin.query("ROLLBACK"); } catch {}
      console.error("Fixture cleanup failed:", error);
      throw error;
    }
  }
  admin.release();
  await pool.end();
}
