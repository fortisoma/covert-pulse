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
  const readOnlyUserId = randomUUID();
  const readOnlySubject = "invoice-read-only-session-" + randomUUID();
  await pool.query(
    "INSERT INTO app_users (id,auth_issuer,auth_subject) VALUES ($1,$2,$3)",
    [readOnlyUserId, issuer, readOnlySubject]
  );
  await pool.query(
    "INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'tenant_owner','active')",
    [ids.tenant, ids.user]
  );
  await pool.query(
    "INSERT INTO tenant_memberships (tenant_id,user_id,role,status) VALUES ($1,$2,'read_only','active')",
    [ids.tenant, readOnlyUserId]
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

  const readOnlySessionToken = "integration-read-only-session-" + randomUUID();
  const boundary = createPostgresAuthenticatedRequestBoundary({
    pool,
    sessionVerifier: {
      async verify(token) {
        if (token === sessionToken) {
          return { issuer, subject, expiresAt: Date.now() + 60_000 };
        }
        if (token === readOnlySessionToken) {
          return { issuer, subject: readOnlySubject, expiresAt: Date.now() + 60_000 };
        }
        throw new Error("Unexpected integration session token.");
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

  const firstRefundInput = {
    invoiceId: firstBody.data.id,
    receiptId: firstReceipt.payment.id,
    amountMinor: 2000,
    reference: "REFUND-001",
    idempotencyKey: "refund-one-" + randomUUID()
  };
  const firstRefund = await invoiceService.refundReceipt(servicePrincipal, firstRefundInput);
  assert.equal(firstRefund.invoice.status, "partially_paid");
  assert.equal(firstRefund.netReceivedMinor, 10000);
  assert.equal(firstRefund.outstandingMinor, 2000);
  assert.equal(firstRefund.replayed, false);

  const refundReplay = await invoiceService.refundReceipt(servicePrincipal, firstRefundInput);
  assert.equal(refundReplay.replayed, true);
  assert.equal(refundReplay.refund.id, firstRefund.refund.id);
  assert.equal(refundReplay.netReceivedMinor, 10000);

  await assert.rejects(
    invoiceService.refundReceipt(servicePrincipal, {
      ...firstRefundInput,
      amountMinor: 3001,
      idempotencyKey: "refund-exceeds-original-" + randomUUID()
    }),
    error => error.code === "REFUND_EXCEEDS_RECEIPT" && error.status === 409
  );
  const finalRefund = await invoiceService.refundReceipt(servicePrincipal, {
    invoiceId: firstBody.data.id,
    receiptId: firstReceipt.payment.id,
    amountMinor: 3000,
    reference: "REFUND-002",
    idempotencyKey: "refund-two-" + randomUUID()
  });
  assert.equal(finalRefund.invoice.status, "partially_paid");
  assert.equal(finalRefund.netReceivedMinor, 7000);
  assert.equal(finalRefund.outstandingMinor, 5000);

  const fullRefund = await invoiceService.refundReceipt(servicePrincipal, {
    invoiceId: firstBody.data.id,
    receiptId: secondReceipt.payment.id,
    amountMinor: 7000,
    reference: "REFUND-FULL-LIFECYCLE",
    idempotencyKey: "refund-full-lifecycle-" + randomUUID()
  });
  assert.equal(fullRefund.invoice.status, "issued",
    "fully refunding all collected cash must return the invoice to issued state");
  assert.equal(fullRefund.netReceivedMinor, 0);
  assert.equal(fullRefund.outstandingMinor, 12000);
  assert.equal(fullRefund.invoice.version, 7);

  const recollected = await invoiceService.recordReceipt(servicePrincipal, {
    invoiceId: firstBody.data.id,
    amountMinor: 12000,
    reference: "BANK-RECEIPT-AFTER-FULL-REFUND",
    paymentMethod: "bank_transfer",
    idempotencyKey: "receipt-after-full-refund-" + randomUUID()
  });
  assert.equal(recollected.invoice.status, "paid",
    "an issued invoice after full refund must accept a new valid receipt");
  assert.equal(recollected.netReceivedMinor, 12000);
  assert.equal(recollected.outstandingMinor, 0);
  assert.equal(recollected.invoice.version, 8);

  const crossOrigin = await send(payload, { origin: "https://attacker.example" });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await crossOrigin.json()).error, "CSRF_REJECTED");

  const counts = await pool.query(
    `SELECT
       (SELECT COUNT(*)::integer FROM invoices WHERE tenant_id=$1 AND quote_id=$2) AS invoices,
       (SELECT COUNT(*)::integer FROM invoice_creation_idempotency WHERE tenant_id=$1 AND idempotency_key=$3) AS creation_claims,
       (SELECT COUNT(*)::integer FROM invoice_payments WHERE tenant_id=$1 AND invoice_id=$5) AS payments,
       (SELECT COUNT(*)::integer FROM invoice_payment_idempotency WHERE tenant_id=$1 AND invoice_id=$5) AS payment_claims,
       (SELECT COUNT(*)::integer FROM enquiry_activities WHERE tenant_id=$1 AND enquiry_id=$4 AND activity_type IN ('invoice.created','invoice.issued','invoice.payment_received','invoice.payment_refunded')) AS activities,
       (SELECT COUNT(*)::integer FROM audit_events WHERE tenant_id=$1 AND
          ((entity_type='invoice' AND entity_id=$5 AND action IN ('invoice.created','invoice.issued')) OR
           (entity_type='invoice_payment' AND action IN ('invoice.payment_received','invoice.payment_refunded')))) AS audits`,
    [ids.tenant, ids.quote, idempotencyKey, ids.enquiry, firstBody.data.id]
  );
  assert.deepEqual(counts.rows[0], {
    invoices: 1, creation_claims: 1, payments: 6, payment_claims: 6, activities: 8, audits: 8
  });
  const finalInvoice = await invoiceService.get(
    servicePrincipal, firstBody.data.id
  );
  assert.equal(finalInvoice.status, "paid");
  assert.equal(finalInvoice.version, 8);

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
    grossReceiptsMinor: 24000,
    refundsMinor: 12000,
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
  const secondTenantRefund = await invoiceService.refundReceipt(secondTenantPrincipal, {
    invoiceId: secondTenantInvoice.data.id,
    receiptId: secondTenantReceipt.payment.id,
    amountMinor: 1000,
    reference: "SECOND-TENANT-REFUND",
    idempotencyKey: "second-tenant-refund-" + randomUUID()
  });
  assert.equal(secondTenantRefund.netReceivedMinor, 2000);
  assert.equal(secondTenantRefund.outstandingMinor, 7000);

  const concurrentRefunds = await Promise.allSettled([
    invoiceService.refundReceipt(secondTenantPrincipal, {
      invoiceId: secondTenantInvoice.data.id,
      receiptId: secondTenantReceipt.payment.id,
      amountMinor: 1500,
      reference: "SECOND-TENANT-CONCURRENT-REFUND-A",
      idempotencyKey: "second-tenant-concurrent-refund-a-" + randomUUID()
    }),
    invoiceService.refundReceipt(secondTenantPrincipal, {
      invoiceId: secondTenantInvoice.data.id,
      receiptId: secondTenantReceipt.payment.id,
      amountMinor: 1500,
      reference: "SECOND-TENANT-CONCURRENT-REFUND-B",
      idempotencyKey: "second-tenant-concurrent-refund-b-" + randomUUID()
    })
  ]);
  assert.equal(concurrentRefunds.filter(result => result.status === "fulfilled").length, 1,
    "only one concurrent refund may consume the remaining receipt balance");
  const rejectedConcurrentRefund = concurrentRefunds.find(result => result.status === "rejected");
  assert.equal(rejectedConcurrentRefund.reason.code, "REFUND_EXCEEDS_RECEIPT");
  const secondTenantLedger = await repository.withTenantTransaction(secondTenantPrincipal,
    tx => tx.listInvoicePayments(secondTenantInvoice.data.id));
  const secondTenantGross = secondTenantLedger.filter(entry => entry.entryType === "receipt")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  const secondTenantRefunds = secondTenantLedger.filter(entry => entry.entryType === "refund")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  assert.equal(secondTenantGross, 3000);
  assert.equal(secondTenantRefunds, 2500);
  assert.equal(secondTenantGross - secondTenantRefunds, 500);

  const concurrentReceiptRefund = await Promise.allSettled([
    invoiceService.recordReceipt(secondTenantPrincipal, {
      invoiceId: secondTenantInvoice.data.id,
      amountMinor: 1000,
      reference: "SECOND-TENANT-CONCURRENT-RECEIPT",
      paymentMethod: "bank_transfer",
      idempotencyKey: "second-tenant-concurrent-receipt-" + randomUUID()
    }),
    invoiceService.refundReceipt(secondTenantPrincipal, {
      invoiceId: secondTenantInvoice.data.id,
      receiptId: secondTenantReceipt.payment.id,
      amountMinor: 500,
      reference: "SECOND-TENANT-CONCURRENT-REFUND",
      idempotencyKey: "second-tenant-concurrent-refund-" + randomUUID()
    })
  ]);
  assert.equal(concurrentReceiptRefund.filter(result => result.status === "fulfilled").length, 2,
    "a valid receipt and refund against the same invoice must both serialize successfully");
  const concurrentLedger = await repository.withTenantTransaction(secondTenantPrincipal,
    tx => tx.listInvoicePayments(secondTenantInvoice.data.id));
  const concurrentGross = concurrentLedger.filter(entry => entry.entryType === "receipt")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  const concurrentRefundTotal = concurrentLedger.filter(entry => entry.entryType === "refund")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  assert.equal(concurrentGross, 4000);
  assert.equal(concurrentRefundTotal, 3000);
  assert.equal(concurrentGross - concurrentRefundTotal, 1000);
  const reconciledConcurrentInvoice = await invoiceService.get(secondTenantPrincipal, secondTenantInvoice.data.id);
  assert.equal(reconciledConcurrentInvoice.status, "partially_paid",
    "serialized receipt/refund operations must leave the invoice status aligned with net collected cash");

  const concurrentReceiptKey = "second-tenant-concurrent-idempotent-receipt-" + randomUUID();
  const concurrentReceiptInput = {
    invoiceId: secondTenantInvoice.data.id,
    amountMinor: 500,
    reference: "SECOND-TENANT-IDEMPOTENT-RECEIPT",
    paymentMethod: "bank_transfer",
    idempotencyKey: concurrentReceiptKey
  };
  const sameKeyReceipts = await Promise.all([
    invoiceService.recordReceipt(secondTenantPrincipal, concurrentReceiptInput),
    invoiceService.recordReceipt(secondTenantPrincipal, concurrentReceiptInput)
  ]);
  assert.deepEqual(sameKeyReceipts.map(result => result.replayed).sort(), [false, true],
    "concurrent identical receipt requests must create once and replay once");
  assert.equal(sameKeyReceipts[0].payment.id, sameKeyReceipts[1].payment.id,
    "concurrent receipt retries must resolve to the same ledger entry");

  const concurrentRefundKey = "second-tenant-concurrent-idempotent-refund-" + randomUUID();
  const concurrentRefundInput = {
    invoiceId: secondTenantInvoice.data.id,
    receiptId: sameKeyReceipts[0].payment.id,
    amountMinor: 200,
    reference: "SECOND-TENANT-IDEMPOTENT-REFUND",
    idempotencyKey: concurrentRefundKey
  };
  const sameKeyRefunds = await Promise.all([
    invoiceService.refundReceipt(secondTenantPrincipal, concurrentRefundInput),
    invoiceService.refundReceipt(secondTenantPrincipal, concurrentRefundInput)
  ]);
  assert.deepEqual(sameKeyRefunds.map(result => result.replayed).sort(), [false, true],
    "concurrent identical refund requests must create once and replay once");
  assert.equal(sameKeyRefunds[0].refund.id, sameKeyRefunds[1].refund.id,
    "concurrent refund retries must resolve to the same ledger entry");

  const idempotentLedger = await repository.withTenantTransaction(secondTenantPrincipal,
    tx => tx.listInvoicePayments(secondTenantInvoice.data.id));
  const idempotentGross = idempotentLedger.filter(entry => entry.entryType === "receipt")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  const idempotentRefunds = idempotentLedger.filter(entry => entry.entryType === "refund")
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  assert.equal(idempotentGross, 4500);
  assert.equal(idempotentRefunds, 3200);
  assert.equal(idempotentGross - idempotentRefunds, 1300);

  await assert.rejects(
    invoiceService.refundReceipt(servicePrincipal, {
      invoiceId: secondTenantInvoice.data.id,
      receiptId: secondTenantReceipt.payment.id,
      amountMinor: 100,
      idempotencyKey: "cross-tenant-refund-" + randomUUID()
    }),
    error => error.code === "NOT_FOUND" && error.status === 404
  );

  // Read-only tenant membership can inspect invoices but cannot mutate them.
  const readOnlyPrincipal = await boundary.authenticate(new Request(
    "https://app.example.test/api/invoices",
    {
      method: "GET",
      headers: {
        cookie: SESSION_COOKIE_NAME + "=" + readOnlySessionToken,
        origin,
        [WORKSPACE_SELECTION_HEADER]: ids.tenant
      }
    }
  ));
  assert.equal(readOnlyPrincipal.userId, readOnlyUserId);
  assert.equal(readOnlyPrincipal.tenantId, ids.tenant);
  assert.equal(readOnlyPrincipal.role, "read_only");
  const readOnlyInvoice = await invoiceService.get(readOnlyPrincipal, firstBody.data.id);
  assert.equal(readOnlyInvoice.id, firstBody.data.id);
  assert.equal(readOnlyInvoice.status, "paid");
  const readOnlyPaidInvoices = await invoiceService.list(readOnlyPrincipal, {
    status: "paid",
    limit: 10
  });
  assert.deepEqual(readOnlyPaidInvoices.map(invoice => invoice.id), [firstBody.data.id]);
  const readOnlyCommercialSummary = await reportingService.summary(readOnlyPrincipal);
  assert.deepEqual(readOnlyCommercialSummary, commercialSummary,
    "read-only members may view the same tenant-scoped commercial summary without gaining mutation access");
  await assert.rejects(
    invoiceService.create(readOnlyPrincipal, {
      enquiryId: ids.enquiry,
      reference: "INV-READ-ONLY-DENIED",
      description: "Must not be created",
      amountMinor: 1000
    }),
    error => error.code === "FORBIDDEN" && error.status === 403
  );
  await assert.rejects(
    invoiceService.issue(readOnlyPrincipal, {
      invoiceId: firstBody.data.id,
      expectedVersion: 8
    }),
    error => error.code === "FORBIDDEN" && error.status === 403
  );
  await assert.rejects(
    invoiceService.recordReceipt(readOnlyPrincipal, {
      invoiceId: firstBody.data.id,
      amountMinor: 100,
      idempotencyKey: "read-only-receipt-" + randomUUID()
    }),
    error => error.code === "FORBIDDEN" && error.status === 403
  );
  await assert.rejects(
    invoiceService.refundReceipt(readOnlyPrincipal, {
      invoiceId: firstBody.data.id,
      receiptId: "not-a-receipt",
      amountMinor: 100,
      idempotencyKey: "read-only-refund-" + randomUUID()
    }),
    error => error.code === "FORBIDDEN" && error.status === 403
  );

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
    grossReceiptsMinor: 4500,
    refundsMinor: 3200,
    netCollectedMinor: 1300,
    outstandingMinor: 7700
  });

  // Lifecycle invariants: optimistic concurrency and unsupported transitions.
  await assert.rejects(
    invoiceService.issue(servicePrincipal, {
      invoiceId: firstBody.data.id,
      expectedVersion: 7
    }),
    error => error.code === "VERSION_CONFLICT" && error.status === 409
  );
  await assert.rejects(
    invoiceService.issue(servicePrincipal, {
      invoiceId: firstBody.data.id,
      expectedVersion: 8
    }),
    error => error.code === "INVALID_INVOICE_TRANSITION"
  );

  const lifecycleDraft = await invoiceService.create(servicePrincipal, {
    enquiryId: ids.enquiry,
    reference: "INV-LIFECYCLE-DRAFT",
    description: "Lifecycle transition test invoice",
    amountMinor: 2500,
    dueAt: "2027-01-20T12:00:00.000Z"
  });
  assert.equal(lifecycleDraft.status, "draft");
  await assert.rejects(
    invoiceService.recordReceipt(servicePrincipal, {
      invoiceId: lifecycleDraft.id,
      amountMinor: 500,
      reference: "DRAFT-RECEIPT-REJECTED",
      paymentMethod: "bank_transfer",
      idempotencyKey: "draft-receipt-" + randomUUID()
    }),
    error => error.code === "INVALID_INVOICE_TRANSITION"
  );
  await assert.rejects(
    invoiceService.refundReceipt(servicePrincipal, {
      invoiceId: lifecycleDraft.id,
      receiptId: "not-a-receipt",
      amountMinor: 100,
      idempotencyKey: "draft-refund-" + randomUUID()
    }),
    error => error.code === "INVALID_INVOICE_TRANSITION"
  );
  await assert.rejects(
    invoiceService.issue(servicePrincipal, {
      invoiceId: lifecycleDraft.id,
      expectedVersion: 2
    }),
    error => error.code === "VERSION_CONFLICT" && error.status === 409
  );
  const lifecycleIssued = await invoiceService.issue(servicePrincipal, {
    invoiceId: lifecycleDraft.id,
    expectedVersion: 1
  });
  assert.equal(lifecycleIssued.status, "issued");
  assert.equal(lifecycleIssued.version, 2);
  await assert.rejects(
    invoiceService.issue(servicePrincipal, {
      invoiceId: lifecycleDraft.id,
      expectedVersion: 2
    }),
    error => error.code === "INVALID_INVOICE_TRANSITION"
  );

  console.log("PASS: authenticated route resolves real PostgreSQL membership and creates one tenant-scoped invoice.");
  console.log("PASS: same-key invoice replay returns the original; changed request conflicts without duplication.");
  console.log("PASS: invoice is issued, partially paid, then fully paid through the domain service.");
  console.log("PASS: receipt replay recovers the original ledger entry; overpayment is rejected.");
  console.log("PASS: partial refunds, cumulative receipt limits, same-key refund replay and refund audit/activity reconcile in PostgreSQL.");
  console.log("PASS: a full refund restores issued status; a subsequent receipt recollects the invoice and returns it to paid.");
  console.log("PASS: refund reconciliation reports gross receipts, refunds, net collected cash and outstanding invoice balance independently.");
  console.log("PASS: cross-tenant refund attempts cannot access another tenant's invoice.");
  console.log("PASS: a second tenant's accepted quote, partially paid invoice and receipt are excluded from the first tenant's commercial summary.");
  console.log("PASS: second-tenant invoice and payment activity remain isolated from the first tenant's commercial summary.");
  console.log("PASS: concurrent refunds serialize against the invoice and cannot collectively exceed the original receipt.");
  console.log("PASS: concurrent receipt and refund operations serialize to a reconciled net balance and invoice status.");
  console.log("PASS: concurrent same-key receipt and refund retries create one ledger entry and replay the original result.");
  console.log("PASS: read-only tenant members can retrieve and filter invoices without receiving write access.");
  console.log("PASS: read-only invoice creation, issue, receipt and refund attempts are denied with FORBIDDEN.");
  console.log("PASS: stale invoice versions conflict and repeated issue transitions are rejected.");
  console.log("PASS: draft invoices reject receipts and refunds; valid issue transition advances the version exactly once.");
  console.log("PASS: cross-origin mutation is rejected before invoice creation.");
  console.log("NOTE: immutable fixtures remain in this disposable CI database by design.");
} finally {
  await pool.end();
}
