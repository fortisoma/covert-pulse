import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createInvoiceConversionAttempt } from "./invoice-conversion-attempt.mjs";
import { createInvoiceService } from "./invoices.mjs";

const owner = { tenantId: "tenant-a", userId: "user-a", role: "tenant_owner" };
const reader = { ...owner, role: "read_only" };

function fixture() {
  const invoices = new Map();
  const payments = new Map();
  const claims = new Map();
  const invoiceClaims = new Map();
  const activities = [];
  const audits = [];
  const enquiry = { id: "enquiry-a" };
  const quote = { id: "quote-a", enquiryId: "enquiry-a", status: "accepted", amountMinor: 12000 };
  let n = 0;
  let now = "2026-12-27T12:00:00.000Z";
  let insertInvoiceError = null;
  let commitError = null;
  const repository = {
    async withTenantTransaction(p, work) {
      const tx = {
        async getEnquiry(id) { return id === enquiry.id && p.tenantId === "tenant-a" ? enquiry : null; },
        async getQuote(id) { return id === quote.id && p.tenantId === "tenant-a" ? quote : null; },
        async insertInvoice(value) {
          if (insertInvoiceError) throw insertInvoiceError;
          invoices.set(value.id, { ...value });
        },
        async claimInvoiceCreationIdempotency(value) {
          const existing = invoiceClaims.get(value.idempotencyKey);
          if (existing) return { ...existing };
          const claim = { ...value, invoiceId: null };
          invoiceClaims.set(value.idempotencyKey, claim);
          return { ...claim };
        },
        async completeInvoiceCreationIdempotency(key, invoiceId) {
          const claim = invoiceClaims.get(key);
          if (!claim || claim.invoiceId) return false;
          claim.invoiceId = invoiceId;
          return true;
        },
        async getInvoice(id) { const value = invoices.get(id); return value?.tenantId === p.tenantId ? { ...value } : null; },
        async listInvoices({ enquiryId, status, limit }) {
          return [...invoices.values()].filter(v => v.tenantId === p.tenantId && (!enquiryId || v.enquiryId === enquiryId) && (!status || v.status === status)).slice(0, limit);
        },
        async updateInvoice(id, version, patch) {
          const current = invoices.get(id);
          if (!current || current.tenantId !== p.tenantId || current.version !== version) return null;
          const updated = { ...current, ...patch };
          invoices.set(id, updated);
          return { ...updated };
        },
        async claimInvoicePaymentIdempotency(value) {
          const existing = claims.get(value.idempotencyKey);
          if (existing) return { ...existing };
          const claim = { ...value, paymentId: null, tenantId: p.tenantId };
          claims.set(value.idempotencyKey, claim);
          return { ...claim };
        },
        async completeInvoicePaymentIdempotency(key, paymentId) {
          const claim = claims.get(key);
          if (!claim || claim.paymentId) return false;
          claim.paymentId = paymentId;
          return true;
        },
        async getInvoicePayment(paymentId) {
          const value = payments.get(paymentId);
          return value?.tenantId === p.tenantId ? { ...value } : null;
        },
        async listInvoicePayments(invoiceId) {
          return [...payments.values()].filter(v => v.tenantId === p.tenantId && v.invoiceId === invoiceId).map(v => ({ ...v }));
        },
        async insertInvoicePayment(value) { payments.set(value.id, { ...value }); },
        async appendActivity(value) { activities.push(value); },
        async appendAudit(value) { audits.push(value); }
      };
      const result = await work(tx);
      if (commitError) throw commitError;
      return result;
    }
  };
  return {
    service: createInvoiceService({ repository, clock: () => new Date(now), idFactory: () => "generated-" + (++n) }),
    invoices, payments, activities, audits, setNow(value) { now = value; },
    setInsertInvoiceError(value) { insertInvoiceError = value; },
    setCommitError(value) { commitError = value; }, quote
  };
}
async function issuedInvoice(f, extra = {}) {
  const invoice = await f.service.create(owner, {
    enquiryId: "enquiry-a", reference: "INV-001", description: "Office cleaning",
    amountMinor: 12000, ...extra
  });
  return f.service.issue(owner, { invoiceId: invoice.id, expectedVersion: 1 });
}

test("client conversion attempts integrate with the invoice service and recover after a retry", async () => {
  const f = fixture();
  const input = {
    tenantId: owner.tenantId,
    enquiryId: "enquiry-a",
    quoteId: "quote-a",
    reference: "INV-CLIENT-001",
    description: "Office cleaning",
    amountMinor: 12000,
    dueAt: "2027-01-15T12:00:00.000Z",
    cryptoProvider: webcrypto
  };
  const firstAttempt = await createInvoiceConversionAttempt(input);
  const first = await f.service.create(owner, firstAttempt.body);
  const retryAttempt = await createInvoiceConversionAttempt(input);
  const retry = await f.service.create(owner, retryAttempt.body);
  assert.equal(retryAttempt.idempotencyKey, firstAttempt.idempotencyKey);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(retry.id, first.id);
  assert.equal(f.invoices.size, 1);
  assert.equal(f.activities.filter(value => value.eventType === "invoice.created").length, 1);
});

test("creates a draft invoice linked only to an accepted quote with matching amount", async () => {
  const f = fixture();
  const invoice = await f.service.create(owner, {
    enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-create-001", reference: "INV-001",
    description: "Office cleaning", amountMinor: 12000
  });
  assert.equal(invoice.status, "draft");
  assert.equal(invoice.quoteId, "quote-a");
  assert.equal(invoice.currency, "GBP");
  assert.equal(f.activities[0].eventType, "invoice.created");
  assert.equal(f.audits[0].action, "invoice.created");
  await assert.rejects(f.service.create(owner, {
    enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-create-wrong-amount", reference: "INV-002",
    description: "Wrong amount", amountMinor: 12001
  }), /match the accepted quotation/);
});


test("retries accepted-quote conversion with the same key and returns the original invoice", async () => {
  const f = fixture();
  const input = { enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-create-retry-001",
    reference: "INV-RETRY-001", description: "Office cleaning", amountMinor: 12000 };
  const first = await f.service.create(owner, input);
  const retry = await f.service.create(owner, input);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(retry.id, first.id);
  assert.equal(retry.reference, first.reference);
  assert.equal(f.invoices.size, 1);
  assert.equal(f.activities.filter(value => value.eventType === "invoice.created").length, 1);
  assert.equal(f.audits.filter(value => value.action === "invoice.created").length, 1);
});

test("rejects reuse of an invoice-conversion key for a different request", async () => {
  const f = fixture();
  const input = { enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-create-conflict-001",
    reference: "INV-CONFLICT-001", description: "Office cleaning", amountMinor: 12000 };
  await f.service.create(owner, input);
  await assert.rejects(f.service.create(owner, { ...input, reference: "INV-CONFLICT-002" }),
    error => error.code === "IDEMPOTENCY_KEY_REUSED" && error.status === 409);
  assert.equal(f.invoices.size, 1);
});

test("maps a second conversion with a different key to a stable already-invoiced conflict", async () => {
  const f = fixture();
  const first = await f.service.create(owner, {
    enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-first-key",
    reference: "INV-FIRST", description: "Office cleaning", amountMinor: 12000
  });
  const duplicate = Object.assign(new Error("duplicate key"), {
    code: "23505", constraint: "invoices_one_per_accepted_quote_idx"
  });
  f.setInsertInvoiceError(duplicate);
  await assert.rejects(f.service.create(owner, {
    enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-second-key",
    reference: "INV-SECOND", description: "Office cleaning", amountMinor: 12000
  }), error => error.code === "QUOTE_ALREADY_INVOICED" && error.status === 409);
  assert.equal(f.invoices.size, 1);
  assert.equal(f.invoices.get(first.id).id, first.id);
});

test("surfaces uncertain commit outcomes with an explicit same-key recovery instruction", async () => {
  const f = fixture();
  const input = { enquiryId: "enquiry-a", quoteId: "quote-a", idempotencyKey: "invoice-uncertain-commit",
    reference: "INV-UNCERTAIN", description: "Office cleaning", amountMinor: 12000 };
  f.setCommitError(Object.assign(new Error("connection dropped after COMMIT"), {
    code: "POSTGRES_COMMIT_OUTCOME_UNKNOWN"
  }));
  await assert.rejects(f.service.create(owner, input), error =>
    error.code === "INVOICE_CREATION_OUTCOME_UNKNOWN" && error.status === 503 &&
    error.message.includes("same idempotency key"));
  f.setCommitError(null);
  const recovered = await f.service.create(owner, input);
  assert.equal(recovered.replayed, true);
  assert.equal(recovered.reference, input.reference);
  assert.equal(f.invoices.size, 1);
});

test("does not advise a keyless standalone invoice retry after an uncertain commit", async () => {
  const f = fixture();
  f.setCommitError(Object.assign(new Error("connection dropped after COMMIT"), {
    code: "POSTGRES_COMMIT_OUTCOME_UNKNOWN"
  }));
  await assert.rejects(f.service.create(owner, {
    enquiryId: "enquiry-a", reference: "INV-KEYLESS-UNCERTAIN",
    description: "Office cleaning", amountMinor: 12000
  }), error => error.code === "INVOICE_CREATION_OUTCOME_UNKNOWN" &&
    error.status === 503 && !error.message.includes("same idempotency key") &&
    error.message.includes("reconciled"));
});

test("requires an idempotency key when converting an accepted quotation", async () => {
  const f = fixture();
  await assert.rejects(f.service.create(owner, {
    enquiryId: "enquiry-a", quoteId: "quote-a", reference: "INV-NO-KEY",
    description: "Office cleaning", amountMinor: 12000
  }), error => error.code === "VALIDATION_ERROR");
});

test("rejects missing enquiries, invalid amounts and read-only writes", async () => {
  const f = fixture();
  await assert.rejects(f.service.create(owner, {
    enquiryId: "missing", reference: "INV-1", description: "Work", amountMinor: 100
  }), /Enquiry not found/);
  await assert.rejects(f.service.create(owner, {
    enquiryId: "enquiry-a", reference: "INV-1", description: "Work", amountMinor: 1.5
  }), /positive integer/);
  await assert.rejects(f.service.create(reader, {
    enquiryId: "enquiry-a", reference: "INV-1", description: "Work", amountMinor: 100
  }), /cannot perform/);
});

test("issues an invoice with optimistic version protection", async () => {
  const f = fixture();
  const invoice = await f.service.create(owner, {
    enquiryId: "enquiry-a", reference: "INV-2", description: "Work", amountMinor: 12000
  });
  await assert.rejects(f.service.issue(owner, { invoiceId: invoice.id, expectedVersion: 2 }), /changed/);
  const issued = await f.service.issue(owner, { invoiceId: invoice.id, expectedVersion: 1 });
  assert.equal(issued.status, "issued");
  assert.equal(issued.version, 2);
  assert.equal(f.activities.at(-1).eventType, "invoice.issued");
  assert.equal(f.audits.at(-1).action, "invoice.issued");
});

test("records partial and final receipts, and refuses overpayment", async () => {
  const f = fixture();
  const invoice = await issuedInvoice(f);
  const first = await f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-1",
    invoiceId: invoice.id, amountMinor: 5000, reference: "BANK-001", paymentMethod: "bank_transfer"
  });
  assert.equal(first.invoice.status, "partially_paid");
  assert.equal(first.netReceivedMinor, 5000);
  assert.equal(first.outstandingMinor, 7000);
  await assert.rejects(f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-2", invoiceId: invoice.id, amountMinor: 7001 }), /exceeds the outstanding/);
  const final = await f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-3", invoiceId: invoice.id, amountMinor: 7000 });
  assert.equal(final.invoice.status, "paid");
  assert.equal(final.netReceivedMinor, 12000);
  assert.equal(final.outstandingMinor, 0);
  assert.equal([...f.payments.values()].length, 2);
  assert.equal(f.activities.at(-1).eventType, "invoice.payment_received");
  assert.equal(f.audits.at(-1).action, "invoice.payment_received");
});

test("refunds are linked to receipts and cannot exceed original or net collected amounts", async () => {
  const f = fixture();
  const invoice = await issuedInvoice(f);
  const receipt = await f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-4", invoiceId: invoice.id, amountMinor: 12000 });
  const refund = await f.service.refundReceipt(owner, { idempotencyKey: "refund-test-1",
    invoiceId: invoice.id, receiptId: receipt.payment.id, amountMinor: 2000, reference: "REF-001"
  });
  assert.equal(refund.invoice.status, "partially_paid");
  assert.equal(refund.netReceivedMinor, 10000);
  assert.equal(refund.outstandingMinor, 2000);
  await assert.rejects(f.service.refundReceipt(owner, { idempotencyKey: "refund-test-2",
    invoiceId: invoice.id, receiptId: receipt.payment.id, amountMinor: 10001
  }), /unrefunded amount/);
  await assert.rejects(f.service.refundReceipt(owner, { idempotencyKey: "refund-test-3",
    invoiceId: invoice.id, receiptId: "missing", amountMinor: 100
  }), /Original receipt not found/);
  const finalRefund = await f.service.refundReceipt(owner, { idempotencyKey: "refund-test-4",
    invoiceId: invoice.id, receiptId: receipt.payment.id, amountMinor: 10000
  });
  assert.equal(finalRefund.invoice.status, "issued");
  assert.equal(finalRefund.netReceivedMinor, 0);
  assert.equal(finalRefund.outstandingMinor, 12000);
  assert.equal([...f.payments.values()].filter(v => v.entryType === "refund").length, 2);
  assert.equal(f.activities.at(-1).eventType, "invoice.payment_refunded");
  assert.equal(f.audits.at(-1).action, "invoice.payment_refunded");
});

test("prevents refunding beyond net collected when multiple receipt reversals are involved", async () => {
  const f = fixture();
  const invoice = await issuedInvoice(f);
  const receiptA = await f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-5", invoiceId: invoice.id, amountMinor: 4000 });
  await f.service.recordReceipt(owner, { idempotencyKey: "receipt-test-6", invoiceId: invoice.id, amountMinor: 4000 });
  await f.service.refundReceipt(owner, { idempotencyKey: "refund-test-5", invoiceId: invoice.id, receiptId: receiptA.payment.id, amountMinor: 4000 });
  const secondReceipt = [...f.payments.values()].find(v => v.entryType === "receipt" && v.id !== receiptA.payment.id);
  await assert.rejects(f.service.refundReceipt(owner, { idempotencyKey: "refund-test-6",
    invoiceId: invoice.id, receiptId: secondReceipt.id, amountMinor: 4001
  }), /exceeds the unrefunded amount/);
});

test("lists and retrieves only records belonging to the authenticated tenant", async () => {
  const f = fixture();
  const invoice = await f.service.create(owner, {
    enquiryId: "enquiry-a", reference: "INV-3", description: "Work", amountMinor: 100
  });
  assert.equal((await f.service.list(owner)).length, 1);
  await assert.rejects(f.service.get({ ...owner, tenantId: "tenant-b" }, invoice.id), /not found/);
});

test("retries a receipt with the same idempotency key without creating a second ledger entry", async () => {
  const f = fixture();
  const invoice = await issuedInvoice(f);
  await assert.rejects(f.service.recordReceipt(owner, { invoiceId: invoice.id, amountMinor: 100 }),
    error => error.code === "VALIDATION_ERROR");
  const input = { idempotencyKey: "receipt-retry-001", invoiceId: invoice.id, amountMinor: 3000,
    reference: "BANK-RETRY", paymentMethod: "bank_transfer" };
  const first = await f.service.recordReceipt(owner, input);
  f.setNow("2026-12-28T12:00:00.000Z");
  const retry = await f.service.recordReceipt(owner, input);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(retry.payment.id, first.payment.id);
  assert.equal([...f.payments.values()].length, 1);
  await assert.rejects(f.service.recordReceipt(owner, { ...input, amountMinor: 3500 }),
    error => error.code === "IDEMPOTENCY_KEY_REUSED");
});

test("rejects reusing a tenant idempotency key across invoices or payment operations", async () => {
  const f = fixture();
  const invoiceA = await issuedInvoice(f);
  const invoiceB = await issuedInvoice(f, { reference: "INV-002" });
  const input = { idempotencyKey: "tenant-wide-payment-key", invoiceId: invoiceA.id, amountMinor: 2000 };
  const first = await f.service.recordReceipt(owner, input);

  await assert.rejects(
    f.service.recordReceipt(owner, { ...input, invoiceId: invoiceB.id }),
    error => error.code === "IDEMPOTENCY_KEY_REUSED"
  );
  await assert.rejects(
    f.service.refundReceipt(owner, {
      idempotencyKey: input.idempotencyKey, invoiceId: invoiceA.id,
      receiptId: first.payment.id, amountMinor: 1000
    }),
    error => error.code === "IDEMPOTENCY_KEY_REUSED"
  );

  assert.equal(f.payments.size, 1, "conflicting idempotency requests must not create additional ledger entries");
  assert.equal([...f.payments.values()][0].invoiceId, invoiceA.id);
});

test("refund retries reuse the original refund even when the server clock advances", async () => {
  const f = fixture();
  const invoice = await issuedInvoice(f);
  const receipt = await f.service.recordReceipt(owner, {
    idempotencyKey: "receipt-for-refund-001", invoiceId: invoice.id, amountMinor: 5000
  });
  const input = { idempotencyKey: "refund-retry-001", invoiceId: invoice.id,
    receiptId: receipt.payment.id, amountMinor: 1000, reference: "REFUND-RETRY" };
  const first = await f.service.refundReceipt(owner, input);
  f.setNow("2026-12-29T12:00:00.000Z");
  const retry = await f.service.refundReceipt(owner, input);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(retry.refund.id, first.refund.id);
  assert.equal([...f.payments.values()].filter(value => value.entryType === "refund").length, 1);
});


test("activity and audit records exclude invoice references and payment references", async () => {
  const f = fixture();
  const invoiceReference = "PRIVATE-INVOICE-REF-07123456789";
  const paymentReference = "PRIVATE-BANK-REFERENCE-998877";
  const invoice = await f.service.create(owner, {
    enquiryId: "enquiry-a", reference: invoiceReference, description: "Private scope", amountMinor: 12000
  });
  assert.equal(invoice.reference, invoiceReference);
  assert.equal(f.activities[0].summary, "Draft invoice created");
  assert.equal(JSON.stringify(f.activities).includes(invoiceReference), false);
  assert.equal(JSON.stringify(f.audits).includes(invoiceReference), false);
  const issued = await f.service.issue(owner, { invoiceId: invoice.id, expectedVersion: 1 });
  await f.service.recordReceipt(owner, {
    idempotencyKey: "pii-minimisation-receipt", invoiceId: issued.id, amountMinor: 1000,
    reference: paymentReference, paymentMethod: "bank_transfer"
  });
  assert.equal(JSON.stringify(f.activities).includes(invoiceReference), false);
  assert.equal(JSON.stringify(f.activities).includes(paymentReference), false);
  assert.equal(JSON.stringify(f.audits).includes(invoiceReference), false);
  assert.equal(JSON.stringify(f.audits).includes(paymentReference), false);
});
