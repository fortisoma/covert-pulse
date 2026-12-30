import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { createInvoiceService } from "../../src/domain/invoices.mjs";
import { createCommercialReportingService } from "../../src/domain/commercial-reporting.mjs";
import { createInvoiceConversionRoute } from "../../src/infrastructure/invoice-conversion-route.mjs";
import {
  createPostgresAuthenticatedRequestBoundary,
  SESSION_COOKIE_NAME,
  WORKSPACE_SELECTION_HEADER
} from "../../src/infrastructure/authenticated-request-boundary.mjs";
import { createPostgresRepository } from "../../src/infrastructure/postgres-repository.mjs";

const databaseUrl = process.env.CP_DISPOSABLE_DATABASE_URL;
if (!databaseUrl) throw new Error("Set CP_DISPOSABLE_DATABASE_URL to an explicitly disposable PostgreSQL database.");
const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
if (!/(test|disposable|ci)/i.test(databaseName)) {
  throw new Error("Refusing to run: database name must contain test, disposable or ci.");
}

const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 3,
  application_name: "covert-pulse-invoice-conversion-route-integration"
});
const ids = {
  tenant: randomUUID(),
  user: randomUUID(),
  enquiry: randomUUID(),
  quote: randomUUID(),
  secondTenant: randomUUID(),
  secondEnquiry: randomUUID(),
  secondQuote: randomUUID()
};
const issuer = "https://identity.integration.example";
const subject = "invoice-route-" + randomUUID();
const origin = "https://app.example.test";
const sessionToken = "integration-session-" + randomUUID();
const idempotencyKey = "route-invoice-" + randomUUID();

try {
  await pool.query("INSERT INTO tenants (id,name) VALUES ($1,'Invoice route integration')", [ids.tenant]);
  await pool.query(
    "INSERT INTO app_users (id,auth_issuer,auth_subject) VALUES ($1,$2,$3)",
    [ids.user, issuer, subject]
  );
  await pool.query(
    "INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",
    [ids.tenant, ids.user]
  );
  await pool.query(
    "INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Route Integration','route-integration@example.test','contacted',$3)",
    [ids.enquiry, ids.tenant, ids.user]
  );
  await pool.query(
    `INSERT INTO quotes
      (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
     VALUES ($1,$2,$3,'Q-ROUTE-INTEGRATION','Accepted cleaning contract',12000,'accepted',now(),now(),$4)`,
    [ids.quote, ids.tenant, ids.enquiry, ids.user]
  );

  await pool.query("INSERT INTO tenants (id,name) VALUES ($1,'Second tenant isolation fixture')", [ids.secondTenant]);
  await pool.query(
    "INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",
    [ids.secondTenant, ids.user]
  );
  await pool.query(
    "INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Second Tenant','second-tenant@example.test','contacted',$3)",
    [ids.secondEnquiry, ids.secondTenant, ids.user]
  );
  await pool.query(
    `INSERT INTO quotes
      (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
     VALUES ($1,$2,$3,'Q-SECOND-TENANT','Separate tenant contract',9000,'accepted',now(),now(),$4)`,
    [ids.secondQuote, ids.secondTenant, ids.secondEnquiry, ids.user]
  );

  const boundary = createPostgresAuthenticatedRequestBoundary({
    pool,
    sessionVerifier: {
      async verify(token) {
        assert.equal(token, sessionToken);
        return { issuer, subject, expiresAt: Date.now() + 60_000 };
      }
    },
    expectedOrigin: origin
  });
  const repository = createPostgresRepository({ pool });
  const invoiceService = createInvoiceService({
    repository,
    clock: () => new Date(),
    idFactory: randomUUID
  });
  const route = createInvoiceConversionRoute({ boundary, invoiceService });

  const payload = {
    enquiryId: ids.enquiry,
    quoteId: ids.quote,
    reference: "INV-ROUTE-INTEGRATION",
    description: "Accepted cleaning contract",
    amountMinor: 12000,
    dueAt: "2027-01-15T12:00:00.000Z",
    idempotencyKey
  };
  const headers = {
    "content-type": "application/json",
    cookie: SESSION_COOKIE_NAME + "=" + sessionToken,
    origin,
    [WORKSPACE_SELECTION_HEADER]: ids.tenant
  };
  const servicePrincipal = await boundary.authenticate(new Request(
    "https://app.example.test/api/invoices/convert",
    { method: "POST", headers }
  ));
  const send = (body, overrides = {}) => route(new Request(
    "https://app.example.test/api/invoices/convert",
    { method: "POST", headers: { ...headers, ...overrides }, body: JSON.stringify(body) }
  ));

  const firstResponse = await send(payload);
  assert.equal(firstResponse.status, 201, "first authenticated conversion should create an invoice");
  const firstBody = await firstResponse.json();
  assert.equal(firstBody.data.replayed, false);
  assert.equal(firstBody.data.tenantId, ids.tenant);
  assert.equal(firstBody.data.enquiryId, ids.enquiry);
  assert.equal(firstBody.data.quoteId, ids.quote);

  const retryResponse = await send(payload);
  assert.equal(retryResponse.status, 200, "same-key retry should recover the original invoice");
  const retryBody = await retryResponse.json();
  assert.equal(retryBody.data.replayed, true);
  assert.equal(retryBody.data.id, firstBody.data.id);

  const conflictingRetry = await send({ ...payload, reference: "INV-ALTERED-REQUEST" });
  assert.equal(conflictingRetry.status, 409);
  assert.equal((await conflictingRetry.json()).error, "IDEMPOTENCY_KEY_REUSED");

  const issued = await invoiceService.issue(
    servicePrincipal,
    { invoiceId: firstBody.data.id, expectedVersion: 1 }
  );
  assert.equal(issued.status, "issued");
  assert.equal(issued.version, 2);
  const firstReceiptInput = {
    invoiceId: firstBody.data.id,
    amountMinor: 5000,
    reference: "BANK-RECEIPT-001",
    paymentMethod: "bank_transfer",
    idempotencyKey: "receipt-one-" + randomUUID()
  };
  const firstReceipt = await invoiceService.recordReceipt(
    servicePrincipal,
    firstReceiptInput
  );
  assert.equal(firstReceipt.invoice.status, "partially_paid");
  assert.equal(firstReceipt.netReceivedMinor, 5000);
  assert.equal(firstReceipt.outstandingMinor, 7000);
  assert.equal(firstReceipt.replayed, false);

  await assert.rejects(
    invoiceService.recordReceipt(
      servicePrincipal,
      {
        invoiceId: firstBody.data.id,
        amountMinor: 7001,
        reference: "OVERPAYMENT",
        paymentMethod: "bank_transfer",
        idempotencyKey: "receipt-overpayment-" + randomUUID()
      }
    ),
    error => error.code === "OVERPAYMENT" && error.status === 409
  );

  const secondReceipt = await invoiceService.recordReceipt(
    servicePrincipal,
    {
      invoiceId: firstBody.data.id,
      amountMinor: 7000,
      reference: "BANK-RECEIPT-002",
      paymentMethod: "bank_transfer",
      idempotencyKey: "receipt-two-" + randomUUID()
    }
  );
  assert.equal(secondReceipt.invoice.status, "paid");
  assert.equal(secondReceipt.netReceivedMinor, 12000);
  assert.equal(secondReceipt.outstandingMinor, 0);
  assert.equal(secondReceipt.replayed, false);

  const receiptReplay = await invoiceService.recordReceipt(
    servicePrincipal,
    firstReceiptInput
  );
  assert.equal(receiptReplay.replayed, true);
  assert.equal(receiptReplay.payment.id, firstReceipt.payment.id);
  assert.equal(receiptReplay.netReceivedMinor, 12000);
  assert.equal(receiptReplay.outstandingMinor, 0);

  const crossOrigin = await send(payload, { origin: "https://attacker.example" });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await crossOrigin.json()).error, "CSRF_REJECTED");

  const counts = await pool.query(
    `SELECT
       (SELECT COUNT(*)::integer FROM invoices WHERE tenant_id=$1 AND quote_id=$2) AS invoices,
       (SELECT COUNT(*)::integer FROM invoice_creation_idempotency WHERE tenant_id=$1 AND idempotency_key=$3) AS creation_claims,
       (SELECT COUNT(*)::integer FROM invoice_payments WHERE tenant_id=$1 AND invoice_id=$5) AS payments,
       (SELECT COUNT(*)::integer FROM invoice_payment_idempotency WHERE tenant_id=$1 AND invoice_id=$5) AS payment_claims,
       (SELECT COUNT(*)::integer FROM enquiry_activities WHERE tenant_id=$1 AND enquiry_id=$4 AND activity_type IN ('invoice.created','invoice.issued','invoice.payment_received')) AS activities,
       (SELECT COUNT(*)::integer FROM audit_events WHERE tenant_id=$1 AND
          ((entity_type='invoice' AND entity_id=$5 AND action IN ('invoice.created','invoice.issued')) OR
           (entity_type='invoice_payment' AND action='invoice.payment_received'))) AS audits`,
    [ids.tenant, ids.quote, idempotencyKey, ids.enquiry, firstBody.data.id]
  );
  assert.deepEqual(counts.rows[0], {
    invoices: 1, creation_claims: 1, payments: 2, payment_claims: 2, activities: 4, audits: 4
  });
  const finalInvoice = await invoiceService.get(
    servicePrincipal, firstBody.data.id
  );
  assert.equal(finalInvoice.status, "paid");
  assert.equal(finalInvoice.version, 4);

  // Seed a second tenant with internally consistent commercial activity.
  // Its larger quote, invoice and receipt totals must never enter tenant A's report.
  await pool.query("BEGIN");
  try {
    await pool.query(
      "INSERT INTO tenants (id,name) VALUES ($1,'Reporting isolation decoy tenant')",
      [ids.otherTenant]
    );
    await pool.query(
      "INSERT INTO app_users (id,auth_subject) VALUES ($1,$2)",
      [ids.otherUser, "reporting-isolation-" + randomUUID()]
    );
    await pool.query(
      "INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",
      [ids.otherTenant, ids.otherUser]
    );
    await pool.query(
      "INSERT INTO enquiries (id,tenant_id,contact_name,email,status,created_by) VALUES ($1,$2,'Decoy Customer','decoy@example.test','contacted',$3)",
      [ids.otherEnquiry, ids.otherTenant, ids.otherUser]
    );
    await pool.query(
      `INSERT INTO quotes
        (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
       VALUES ($1,$2,$3,'Q-REPORTING-DECOY','Foreign tenant contract',99000,'accepted',now(),now(),$4)`,
      [ids.otherQuote, ids.otherTenant, ids.otherEnquiry, ids.otherUser]
    );
    await pool.query(
      `INSERT INTO invoices
        (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,status,issued_at,due_at,created_by)
       VALUES ($1,$2,$3,$4,'INV-REPORTING-DECOY','Foreign tenant invoice',99000,'issued',now(),now()+interval '30 days',$5)`,
      [ids.otherInvoice, ids.otherTenant, ids.otherEnquiry, ids.otherQuote, ids.otherUser]
    );
    await pool.query(
      `INSERT INTO invoice_payments
        (id,tenant_id,invoice_id,entry_type,amount_minor,reference,payment_method,recorded_by,received_at)
       VALUES ($1,$2,$3,'receipt',45000,'DECOY-RECEIPT','bank_transfer',$4,now())`,
      [ids.otherPayment, ids.otherTenant, ids.otherInvoice, ids.otherUser]
    );
    await pool.query(
      "UPDATE invoices SET status='partially_paid',version=version+1 WHERE tenant_id=$1 AND id=$2",
      [ids.otherTenant, ids.otherInvoice]
    );
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }

  const reportingService = createCommercialReportingService({ repository });
  const commercialSummary = await reportingService.summary(servicePrincipal);
  assert.deepEqual(commercialSummary, {
    currency: "GBP",
    enquiryCount: 1,
    acceptedQuoteCount: 1,
    acceptedEnquiryCount: 1,
    acceptedQuoteValueMinor: 12000,
    enquiryToAcceptedQuotePercent: 100,
    invoiceCount: 1,
    invoicedValueMinor: 12000,
    grossReceiptsMinor: 12000,
    refundsMinor: 0,
    netCollectedMinor: 12000,
    outstandingMinor: 0
  });

  const secondTenantHeaders = {
    ...headers,
    [WORKSPACE_SELECTION_HEADER]: ids.secondTenant
  };
  const secondTenantPrincipal = await boundary.authenticate(new Request(
    "https://app.example.test/api/invoices/convert",
    { method: "POST", headers: secondTenantHeaders }
  ));
  const secondTenantPayload = {
    enquiryId: ids.secondEnquiry,
    quoteId: ids.secondQuote,
    reference: "INV-SECOND-TENANT",
    description: "Separate tenant contract",
    amountMinor: 9000,
    dueAt: "2027-01-15T12:00:00.000Z",
    idempotencyKey: "second-tenant-invoice-" + randomUUID()
  };
  const secondTenantResponse = await route(new Request(
    "https://app.example.test/api/invoices/convert",
    { method: "POST", headers: secondTenantHeaders, body: JSON.stringify(secondTenantPayload) }
  ));
  assert.equal(secondTenantResponse.status, 201);
  const secondTenantInvoice = await secondTenantResponse.json();
  assert.equal(secondTenantInvoice.data.tenantId, ids.secondTenant);
  await invoiceService.issue(secondTenantPrincipal, {
    invoiceId: secondTenantInvoice.data.id,
    expectedVersion: 1
  });
  const secondTenantReceipt = await invoiceService.recordReceipt(secondTenantPrincipal, {
    invoiceId: secondTenantInvoice.data.id,
    amountMinor: 3000,
    reference: "SECOND-TENANT-RECEIPT",
    paymentMethod: "bank_transfer",
    idempotencyKey: "second-tenant-receipt-" + randomUUID()
  });
  assert.equal(secondTenantReceipt.outstandingMinor, 6000);

  const firstTenantSummaryAfterOtherTenantWrites = await reportingService.summary(servicePrincipal);
  assert.deepEqual(firstTenantSummaryAfterOtherTenantWrites, commercialSummary);
  const secondTenantSummary = await reportingService.summary(secondTenantPrincipal);
  assert.deepEqual(secondTenantSummary, {
    currency: "GBP",
    enquiryCount: 1,
    acceptedQuoteCount: 1,
    acceptedEnquiryCount: 1,
    acceptedQuoteValueMinor: 9000,
    enquiryToAcceptedQuotePercent: 100,
    invoiceCount: 1,
    invoicedValueMinor: 9000,
    grossReceiptsMinor: 3000,
    refundsMinor: 0,
    netCollectedMinor: 3000,
    outstandingMinor: 6000
  });

  console.log("PASS: authenticated route resolves real PostgreSQL membership and creates one tenant-scoped invoice.");
  console.log("PASS: same-key invoice replay returns the original; changed request conflicts without duplication.");
  console.log("PASS: invoice is issued, partially paid, then fully paid through the domain service.");
  console.log("PASS: receipt replay recovers the original ledger entry; overpayment is rejected.");
  console.log("PASS: invoice, receipts, idempotency claims, activity and audit reconcile exactly once.");
  console.log("PASS: commercial reporting reconciles the accepted quote, issued invoice, gross and net receipts, and zero outstanding balance.");
  console.log("PASS: a second tenant's accepted quote, partially paid invoice and receipt are excluded from the first tenant's commercial summary.");
  console.log("PASS: second-tenant invoice and payment activity remain isolated from the first tenant's commercial summary.");
  console.log("PASS: cross-origin mutation is rejected before invoice creation.");
  console.log("NOTE: immutable fixtures remain in this disposable CI database by design.");
} finally {
  await pool.end();
}
