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
  receipt: randomUUID(), refund: randomUUID()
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
  await client.query("COMMIT");
  seeded = true;

  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      return { issuer: "https://identity.example", subject: "commercial-reporting-test", expiresAt: Date.now() + 60000 };
    } },
    membershipDirectory: { async resolveActiveMembership({ tenantId }) {
      return tenantId === ids.tenant ? { userId: ids.user, tenantId, role: "tenant_owner" } : null;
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
    invoice_count: 2,
    invoiced_value_minor: 15000,
    gross_receipts_minor: 6000,
    refunds_minor: 1000,
    net_collected_minor: 5000,
    outstanding_minor: 10000
  });
  assert.equal(actual.gross_receipts_minor - actual.refunds_minor, actual.net_collected_minor);
  assert.equal(actual.invoiced_value_minor - actual.net_collected_minor, actual.outstanding_minor);
  console.log("PASS: tenant-scoped commercial reporting reconciles accepted quote value, invoiced value, gross receipts, refunds, net cash and outstanding balances against PostgreSQL records.");
} finally {
  try { await client.query("ROLLBACK"); } catch {}
  if (seeded) {
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM invoice_payments WHERE tenant_id=$1",[ids.tenant]);
      await client.query("DELETE FROM invoices WHERE tenant_id=$1",[ids.tenant]);
      await client.query("DELETE FROM quotes WHERE tenant_id=$1",[ids.tenant]);
      await client.query("DELETE FROM enquiries WHERE tenant_id=$1",[ids.tenant]);
      await client.query("DELETE FROM tenant_memberships WHERE tenant_id=$1",[ids.tenant]);
      await client.query("DELETE FROM app_users WHERE id=$1",[ids.user]);
      await client.query("DELETE FROM tenants WHERE id=$1",[ids.tenant]);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      console.error("Fixture cleanup failed:",error);
      throw error;
    }
  }
  client.release();
  await pool.end();
}
