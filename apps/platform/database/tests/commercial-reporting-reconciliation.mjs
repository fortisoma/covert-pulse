import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createPostgresRepository } from "../../src/infrastructure/postgres-repository.mjs";
import { createTenantPrincipalResolver } from "../../src/infrastructure/tenant-principal.mjs";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) throw new Error("Refusing to run: database name must contain test, disposable or ci.");

const pool = new pg.Pool({ connectionString: databaseUrl, max: 3, application_name: "covert-pulse-commercial-reporting-reconciliation" });
const ids = {
  tenant: randomUUID(), user: randomUUID(), enquiryA: randomUUID(), enquiryB: randomUUID(),
  quote: randomUUID(), paidInvoice: randomUUID(), unpaidInvoice: randomUUID(),
  receipt: randomUUID(), refund: randomUUID(), draftInvoice: randomUUID(), voidInvoice: randomUUID(),
  otherTenant: randomUUID(), otherUser: randomUUID(), otherEnquiry: randomUUID(),
  otherInvoice: randomUUID(), otherReceipt: randomUUID(),
  emptyTenant: randomUUID(), emptyUser: randomUUID()
};
const client = await pool.connect();
let seeded = false;

try {
  await client.query("BEGIN");
  await client.query("INSERT INTO tenants (id,name) VALUES ($1,'Commercial reporting reconciliation test')",[ids.tenant]);
  await client.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)",[ids.user,"commercial-reporting-"+ids.user]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",[ids.tenant,ids.user]);
  for (const [id,email] of [[ids.enquiryA,"reporting-a@example.test"],[ids.enquiryB,"reporting-b@example.test"]]) {
    await client.query(
      "INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Reporting Test',$3,'contacted',$4)",
      [id,ids.tenant,email,ids.user]
    );
  }
  await client.query(
    "INSERT INTO quotes (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by) VALUES ($1,$2,$3,'REPORT-QUOTE','Reporting quote',10000,'accepted',now(),now(),$4)",
    [ids.quote,ids.tenant,ids.enquiryA,ids.user]
  );
  await client.query(
    "INSERT INTO invoices (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,created_by) VALUES ($1,$2,$3,$4,'REPORT-INV-1','Part paid invoice',10000,$5),($6,$2,$7,NULL,'REPORT-INV-2','Unpaid invoice',5000,$5)",
    [ids.paidInvoice,ids.tenant,ids.enquiryA,ids.quote,ids.user,ids.unpaidInvoice,ids.enquiryB]
  );
  await client.query(
    "UPDATE invoices SET status='issued',issued_at=now() WHERE tenant_id=$1 AND id IN ($2,$3)",
    [ids.tenant,ids.paidInvoice,ids.unpaidInvoice]
  );
  await client.query(
    "INSERT INTO invoices (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,created_by) VALUES ($1,$2,$3,'REPORT-DRAFT','Draft invoice excluded from reporting',9000,'draft',NULL,$4),($5,$2,$3,'REPORT-VOID','Voided invoice excluded from reporting',7000,'void',now(),$4)",
    [ids.draftInvoice,ids.tenant,ids.enquiryA,ids.user,ids.voidInvoice]
  );
  await client.query(
    "INSERT INTO invoice_payments (id,tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at) VALUES ($1,$2,$3,'receipt',6000,$4,now())",
    [ids.receipt,ids.tenant,ids.paidInvoice,ids.user]
  );
  await client.query(
    "UPDATE invoices SET status='partially_paid',version=version+1 WHERE tenant_id=$1 AND id=$2",
    [ids.tenant,ids.paidInvoice]
  );
  await client.query(
    "INSERT INTO invoice_payments (id,tenant_id,invoice_id,entry_type,amount_minor,reversal_of_payment_id,recorded_by,received_at) VALUES ($1,$2,$3,'refund',1000,$4,$5,now())",
    [ids.refund,ids.tenant,ids.paidInvoice,ids.receipt,ids.user]
  );
  // Seed a second tenant with deliberately different commercial totals.
  // The first tenant's report must never absorb these records.
  await client.query("INSERT INTO tenants (id,name) VALUES ($1,'Commercial reporting isolation test')",[ids.otherTenant]);
  await client.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)",[ids.otherUser,"commercial-reporting-other-"+ids.otherUser]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",[ids.otherTenant,ids.otherUser]);
  await client.query(
    "INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Other Tenant','other-reporting@example.test','contacted',$3)",
    [ids.otherEnquiry,ids.otherTenant,ids.otherUser]
  );
  await client.query(
    "INSERT INTO invoices (id,tenant_id,enquiry_id,reference,description,amount_minor,created_by) VALUES ($1,$2,$3,'OTHER-REPORT-INV','Other tenant invoice',2500,$4)",
    [ids.otherInvoice,ids.otherTenant,ids.otherEnquiry,ids.otherUser]
  );
  await client.query("UPDATE invoices SET status='issued',issued_at=now() WHERE tenant_id=$1 AND id=$2",[ids.otherTenant,ids.otherInvoice]);
  await client.query(
    "INSERT INTO invoice_payments (id,tenant_id,invoice_id,entry_type,amount_minor,recorded_by,received_at) VALUES ($1,$2,$3,'receipt',2500,$4,now())",
    [ids.otherReceipt,ids.otherTenant,ids.otherInvoice,ids.otherUser]
  );
  await client.query("UPDATE invoices SET status='paid',version=version+1 WHERE tenant_id=$1 AND id=$2",[ids.otherTenant,ids.otherInvoice]);

  // A third tenant has membership but no commercial records. PostgreSQL
  // aggregates must return zeroes rather than NULLs for every measure.
  await client.query("INSERT INTO tenants (id,name) VALUES ($1,'Empty commercial reporting test')",[ids.emptyTenant]);
  await client.query("INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)",[ids.emptyUser,"commercial-reporting-empty-"+ids.emptyUser]);
  await client.query("INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",[ids.emptyTenant,ids.emptyUser]);

  // Verify reporting-specific covering indexes are installed.
  const reportingIndexes = await client.query(`
    SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = ANY($1::text[])
    ORDER BY indexname
  `, [[
    "quotes_reporting_accepted_cover_idx",
    "invoices_reporting_active_cover_idx",
    "invoice_payments_reporting_cover_idx"
  ]]);
  assert.deepEqual(reportingIndexes.rows.map(row => row.indexname), [
    "invoice_payments_reporting_cover_idx",
    "invoices_reporting_active_cover_idx",
    "quotes_reporting_accepted_cover_idx"
  ]);
  assert.match(reportingIndexes.rows.find(row => row.indexname === "quotes_reporting_accepted_cover_idx").indexdef, /WHERE.*accepted/);
  assert.match(reportingIndexes.rows.find(row => row.indexname === "invoices_reporting_active_cover_idx").indexdef, /WHERE.*issued.*partially_paid.*paid/);
  assert.match(reportingIndexes.rows.find(row => row.indexname === "invoice_payments_reporting_cover_idx").indexdef, /INCLUDE.*entry_type.*amount_minor/);

  await client.query("COMMIT");
  seeded = true;

  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      return { issuer: "https://identity.example", subject: "commercial-reporting-test", expiresAt: Date.now() + 60000 };
    } },
    membershipDirectory: { async resolveActiveMembership({ tenantId }) {
      if (tenantId === ids.tenant) return { userId: ids.user, tenantId, role: "tenant_owner" };
      if (tenantId === ids.otherTenant) return { userId: ids.otherUser, tenantId, role: "tenant_owner" };
      if (tenantId === ids.emptyTenant) return { userId: ids.emptyUser, tenantId, role: "tenant_owner" };
      return null;
    } }
  });
  const principal = await resolver.resolve({ sessionToken: "disposable-test-session", requestedTenantId: ids.tenant });
  const repository = createPostgresRepository({ pool });
  const summary = await repository.withTenantTransaction(principal, tx => tx.getCommercialSummary());

  const actual = Object.fromEntries(Object.entries(summary).map(([key,value]) => [key, Number(value)]));
  assert.deepEqual(actual, {
    enquiry_count: 2,
    accepted_quote_count: 1,
    accepted_enquiry_count: 1,
    accepted_quote_value_minor: 10000,
    // Draft and void invoices are deliberately present but are not reportable.
    invoice_count: 2,
    invoiced_value_minor: 15000,
    gross_receipts_minor: 6000,
    refunds_minor: 1000,
    net_collected_minor: 5000,
    outstanding_minor: 10000
  });
  assert.equal(actual.gross_receipts_minor - actual.refunds_minor, actual.net_collected_minor);
  assert.equal(actual.invoiced_value_minor - actual.net_collected_minor, actual.outstanding_minor);

  const otherPrincipal = await resolver.resolve({ sessionToken: "disposable-test-session", requestedTenantId: ids.otherTenant });
  const otherSummary = await repository.withTenantTransaction(otherPrincipal, tx => tx.getCommercialSummary());
  const otherActual = Object.fromEntries(Object.entries(otherSummary).map(([key,value]) => [key, Number(value)]));
  assert.deepEqual(otherActual, {
    enquiry_count: 1,
    accepted_quote_count: 0,
    accepted_enquiry_count: 0,
    accepted_quote_value_minor: 0,
    invoice_count: 1,
    invoiced_value_minor: 2500,
    gross_receipts_minor: 2500,
    refunds_minor: 0,
    net_collected_minor: 2500,
    outstanding_minor: 0
  });
  assert.notEqual(otherActual.enquiry_count, actual.enquiry_count);
  assert.notEqual(otherActual.net_collected_minor, actual.net_collected_minor);

  const emptyPrincipal = await resolver.resolve({ sessionToken: "disposable-test-session", requestedTenantId: ids.emptyTenant });
  const emptySummary = await repository.withTenantTransaction(emptyPrincipal, tx => tx.getCommercialSummary());
  const emptyActual = Object.fromEntries(Object.entries(emptySummary).map(([key,value]) => [key, Number(value)]));
  assert.deepEqual(emptyActual, {
    enquiry_count: 0,
    accepted_quote_count: 0,
    accepted_enquiry_count: 0,
    accepted_quote_value_minor: 0,
    invoice_count: 0,
    invoiced_value_minor: 0,
    gross_receipts_minor: 0,
    refunds_minor: 0,
    net_collected_minor: 0,
    outstanding_minor: 0
  });
  console.log("PASS: commercial reporting reconciles independently across two populated tenants and returns zero-valued aggregates for a genuinely empty tenant.");
} finally {
  // The payment ledger is intentionally append-only. Keep this committed
  // fixture in the ephemeral CI database rather than bypassing that invariant.
  if (seeded) console.log("NOTE: committed reconciliation fixtures remain in this disposable database; CI provisions a fresh database per run.");
  try { await client.query("ROLLBACK"); } catch {}
  client.release();
  await pool.end();
}
