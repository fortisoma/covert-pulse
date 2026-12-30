import { createHash } from "node:crypto";
import { DomainError } from "./enquiries.mjs";

const READ = new Set(["tenant_owner", "administrator", "manager", "team_member", "read_only"]);
const WRITE = new Set(["tenant_owner", "administrator", "manager", "team_member"]);
const STATUSES = new Set(["draft", "issued", "partially_paid", "paid", "void"]);

function principal(value, roles) {
  if (!value || typeof value.userId !== "string" || typeof value.tenantId !== "string" || typeof value.role !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
  }
  if (!roles.has(value.role)) throw new DomainError("FORBIDDEN", "Your role cannot perform this action.", 403);
}
function requiredText(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}
function amount(value, field = "amountMinor") {
  if (!Number.isSafeInteger(value) || value < 1 || value > 999999999999) {
    throw new DomainError("VALIDATION_ERROR", field + " must be a positive integer in pence.");
  }
  return value;
}
function date(value, field) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/(Z|[+-][0-9]{2}:[0-9]{2})$/.test(value) || Number.isNaN(new Date(value).valueOf())) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with timezone.");
  }
  return new Date(value).toISOString();
}
const snapshot = value => Object.freeze({ ...value });
function paymentKey(value) {
  return requiredText(value, "idempotencyKey", 128);
}
function invoiceCreationReplay(claim, requestHash, enquiryId, quoteId) {
  if (!claim || claim.requestHash !== requestHash ||
      claim.enquiryId !== enquiryId || claim.quoteId !== quoteId) {
    throw new DomainError("IDEMPOTENCY_KEY_REUSED",
      "This idempotency key was already used for a different invoice conversion.", 409);
  }
}
function invoiceCreationFailure(error, canReplayByKey) {
  if (error?.code === "23505" && error.constraint === "invoices_one_per_accepted_quote_idx") {
    return new DomainError("QUOTE_ALREADY_INVOICED",
      "This accepted quotation already has an invoice. Refresh the enquiry to retrieve it.", 409);
  }
  if (error?.code === "POSTGRES_COMMIT_OUTCOME_UNKNOWN") {
    const message = canReplayByKey
      ? "We could not confirm whether the invoice was committed. Retry the exact same request with the same idempotency key to safely recover the result."
      : "We could not confirm whether the invoice was committed. Do not submit another invoice until the uncertain result has been reconciled.";
    return new DomainError("INVOICE_CREATION_OUTCOME_UNKNOWN", message, 503);
  }
  return error;
}
function paymentRequestHash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
function paymentReplay(claim, requestHash, invoiceId, entryType) {
  if (!claim || claim.requestHash !== requestHash || claim.invoiceId !== invoiceId || claim.entryType !== entryType) {
    throw new DomainError("IDEMPOTENCY_KEY_REUSED", "This idempotency key was already used for a different payment request.", 409);
  }
}

export function createInvoiceService({ repository, clock = () => new Date(), idFactory } = {}) {
  if (typeof repository?.withTenantTransaction !== "function" || typeof idFactory !== "function") {
    throw new TypeError("A tenant repository and idFactory are required.");
  }
  return Object.freeze({
    async create(p, input = {}) {
      principal(p, WRITE);
      const enquiryId = requiredText(input.enquiryId, "enquiryId", 128);
      const quoteId = input.quoteId == null || input.quoteId === "" ? null : requiredText(input.quoteId, "quoteId", 128);
      const reference = requiredText(input.reference, "reference", 64);
      const description = requiredText(input.description, "description", 2000);
      const amountMinor = amount(input.amountMinor);
      const dueAt = date(input.dueAt, "dueAt");
      const idempotencyKey = quoteId ? paymentKey(input.idempotencyKey) : null;
      const requestHash = quoteId ? paymentRequestHash({
        enquiryId, quoteId, reference, description, amountMinor, dueAt
      }) : null;
      const now = clock().toISOString();
      try {
        return await repository.withTenantTransaction(p, async tx => {
        if (!await tx.getEnquiry(enquiryId)) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        if (quoteId) {
          const quote = await tx.getQuote(quoteId);
          if (!quote || quote.enquiryId !== enquiryId) throw new DomainError("NOT_FOUND", "Accepted quotation not found for this enquiry.", 404);
          if (quote.status !== "accepted") throw new DomainError("QUOTE_NOT_ACCEPTED", "Only an accepted quotation can be invoiced.", 409);
          if (quote.amountMinor !== amountMinor) throw new DomainError("QUOTE_AMOUNT_MISMATCH", "Invoice amount must match the accepted quotation.", 409);
        }
        let creationClaim = null;
        if (quoteId) {
          creationClaim = await tx.claimInvoiceCreationIdempotency({
            idempotencyKey, requestHash, enquiryId, quoteId
          });
          invoiceCreationReplay(creationClaim, requestHash, enquiryId, quoteId);
          if (creationClaim.invoiceId) {
            const original = await tx.getInvoice(creationClaim.invoiceId);
            if (!original || original.enquiryId !== enquiryId || original.quoteId !== quoteId) {
              throw new DomainError("INVOICE_IDEMPOTENCY_INVARIANT",
                "The original invoice for this idempotency claim is unavailable.", 500);
            }
            return Object.freeze({ ...original, replayed: true });
          }
        }
        const invoice = {
          id: idFactory(), tenantId: p.tenantId, enquiryId, quoteId, reference, description,
          amountMinor, currency: "GBP", status: "draft", issuedAt: null, dueAt,
          createdBy: p.userId, createdAt: now, updatedAt: now, version: 1
        };
        await tx.insertInvoice(invoice);
        if (quoteId && !await tx.completeInvoiceCreationIdempotency(idempotencyKey, invoice.id)) {
          throw new DomainError("INVOICE_IDEMPOTENCY_INVARIANT",
            "Invoice creation idempotency claim could not be settled.", 500);
        }
        await tx.appendActivity({
          id: idFactory(), enquiryId, eventType: "invoice.created",
          summary: "Draft invoice created", occurredAt: now,
          metadata: { invoiceId: invoice.id, amountMinor, currency: "GBP", quoteId }
        });
        await tx.appendAudit({
          id: idFactory(), entityType: "invoice", entityId: invoice.id,
          action: "invoice.created", occurredAt: now,
          metadata: { enquiryId, quoteId, amountMinor, currency: "GBP" }
        });
        return Object.freeze({ ...snapshot(invoice), ...(quoteId ? { replayed: false } : {}) });
        });
      } catch (error) {
        throw invoiceCreationFailure(error, Boolean(quoteId && idempotencyKey));
      }
    },

    async list(p, { enquiryId, status, limit = 50 } = {}) {
      principal(p, READ);
      if (status !== undefined && !STATUSES.has(status)) throw new DomainError("VALIDATION_ERROR", "Invoice status is not recognised.");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new DomainError("VALIDATION_ERROR", "limit must be from 1 to 100.");
      const eid = enquiryId == null ? null : requiredText(enquiryId, "enquiryId", 128);
      return repository.withTenantTransaction(p, async tx => {
        if (eid && !await tx.getEnquiry(eid)) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        return (await tx.listInvoices({ enquiryId: eid, status, limit })).map(snapshot);
      });
    },

    async get(p, invoiceId) {
      principal(p, READ);
      const id = requiredText(invoiceId, "invoiceId", 128);
      return repository.withTenantTransaction(p, async tx => {
        const invoice = await tx.getInvoice(id);
        if (!invoice) throw new DomainError("NOT_FOUND", "Invoice not found.", 404);
        return snapshot(invoice);
      });
    },

    async issue(p, { invoiceId, expectedVersion } = {}) {
      principal(p, WRITE);
      const id = requiredText(invoiceId, "invoiceId", 128);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) throw new DomainError("VERSION_REQUIRED", "expectedVersion is required.");
      return repository.withTenantTransaction(p, async tx => {
        const current = await tx.getInvoice(id, { forUpdate: true });
        if (!current) throw new DomainError("NOT_FOUND", "Invoice not found.", 404);
        if (current.version !== expectedVersion) throw new DomainError("VERSION_CONFLICT", "Invoice changed; refresh before retrying.", 409);
        if (current.status !== "draft") throw new DomainError("INVALID_INVOICE_TRANSITION", "Only draft invoices can be issued.");
        const now = clock().toISOString();
        const updated = await tx.updateInvoice(id, expectedVersion, {
          status: "issued", issuedAt: now, updatedAt: now, version: expectedVersion + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "Invoice changed; refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), enquiryId: current.enquiryId, eventType: "invoice.issued",
          summary: "Invoice issued", occurredAt: now,
          metadata: { invoiceId: id, amountMinor: current.amountMinor, currency: "GBP", version: updated.version }
        });
        await tx.appendAudit({
          id: idFactory(), entityType: "invoice", entityId: id, action: "invoice.issued",
          occurredAt: now, metadata: { enquiryId: current.enquiryId, version: updated.version }
        });
        return snapshot(updated);
      });
    },

    async recordReceipt(p, { invoiceId, amountMinor, reference = null, paymentMethod = null, receivedAt, idempotencyKey } = {}) {
      principal(p, WRITE);
      const id = requiredText(invoiceId, "invoiceId", 128);
      const receivedMinor = amount(amountMinor);
      const cleanReference = reference == null || reference === "" ? null : requiredText(reference, "reference", 160);
      const cleanMethod = paymentMethod == null || paymentMethod === "" ? null : requiredText(paymentMethod, "paymentMethod", 40);
      const received = date(receivedAt ?? clock().toISOString(), "receivedAt");
      const key = paymentKey(idempotencyKey);
      const requestHash = paymentRequestHash({ invoiceId: id, entryType: "receipt", amountMinor: receivedMinor,
        reference: cleanReference, paymentMethod: cleanMethod, receivedAt: receivedAt == null ? null : received });
      return repository.withTenantTransaction(p, async tx => {
        const current = await tx.getInvoice(id, { forUpdate: true });
        if (!current) throw new DomainError("NOT_FOUND", "Invoice not found.", 404);
        const claim = await tx.claimInvoicePaymentIdempotency({ idempotencyKey: key, requestHash, invoiceId: id, entryType: "receipt" });
        paymentReplay(claim, requestHash, id, "receipt");
        if (claim.paymentId) {
          const payment = await tx.getInvoicePayment(claim.paymentId);
          if (!payment) throw new DomainError("PAYMENT_IDEMPOTENCY_INVARIANT", "The original payment record is unavailable.", 500);
          const entries = await tx.listInvoicePayments(id);
          const net = entries.reduce((sum, entry) => sum + (entry.entryType === "receipt" ? entry.amountMinor : -entry.amountMinor), 0);
          return Object.freeze({ invoice: snapshot(current), payment: snapshot(payment), netReceivedMinor: net,
            outstandingMinor: current.amountMinor - net, replayed: true });
        }
        if (!["issued", "partially_paid"].includes(current.status)) throw new DomainError("INVALID_INVOICE_TRANSITION", "Receipts can only be recorded against an issued invoice.");
        const entries = await tx.listInvoicePayments(id);
        const netReceived = entries.reduce((sum, entry) => sum + (entry.entryType === "receipt" ? entry.amountMinor : -entry.amountMinor), 0);
        const outstanding = current.amountMinor - netReceived;
        if (receivedMinor > outstanding) throw new DomainError("OVERPAYMENT", "Receipt exceeds the outstanding invoice balance.", 409);
        const now = clock().toISOString();
        const payment = {
          id: idFactory(), tenantId: p.tenantId, invoiceId: id, entryType: "receipt",
          amountMinor: receivedMinor, reference: cleanReference, paymentMethod: cleanMethod,
          reversalOfPaymentId: null, recordedBy: p.userId, receivedAt: received
        };
        await tx.insertInvoicePayment(payment);
        if (!await tx.completeInvoicePaymentIdempotency(key, payment.id)) throw new DomainError("PAYMENT_IDEMPOTENCY_INVARIANT", "Payment idempotency claim could not be settled.", 500);
        const newNet = netReceived + receivedMinor;
        const updated = await tx.updateInvoice(id, current.version, {
          status: newNet === current.amountMinor ? "paid" : "partially_paid",
          issuedAt: current.issuedAt, updatedAt: now, version: current.version + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "Invoice changed; refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), enquiryId: current.enquiryId, eventType: "invoice.payment_received",
          summary: "Invoice payment received", occurredAt: now,
          metadata: { invoiceId: id, paymentId: payment.id, amountMinor: receivedMinor, netReceivedMinor: newNet, outstandingMinor: current.amountMinor - newNet }
        });
        await tx.appendAudit({
          id: idFactory(), entityType: "invoice_payment", entityId: payment.id,
          action: "invoice.payment_received", occurredAt: now,
          metadata: { invoiceId: id, amountMinor: receivedMinor, version: updated.version }
        });
        return Object.freeze({ invoice: snapshot(updated), payment: snapshot(payment), netReceivedMinor: newNet, outstandingMinor: current.amountMinor - newNet, replayed: false });
      });
    },

    async refundReceipt(p, { invoiceId, receiptId, amountMinor, reference = null, receivedAt, idempotencyKey } = {}) {
      principal(p, WRITE);
      const id = requiredText(invoiceId, "invoiceId", 128);
      const originalId = requiredText(receiptId, "receiptId", 128);
      const refundMinor = amount(amountMinor);
      const cleanReference = reference == null || reference === "" ? null : requiredText(reference, "reference", 160);
      const received = date(receivedAt ?? clock().toISOString(), "receivedAt");
      const key = paymentKey(idempotencyKey);
      const requestHash = paymentRequestHash({ invoiceId: id, entryType: "refund", receiptId: originalId,
        amountMinor: refundMinor, reference: cleanReference, receivedAt: receivedAt == null ? null : received });
      return repository.withTenantTransaction(p, async tx => {
        const current = await tx.getInvoice(id, { forUpdate: true });
        if (!current) throw new DomainError("NOT_FOUND", "Invoice not found.", 404);
        const claim = await tx.claimInvoicePaymentIdempotency({ idempotencyKey: key, requestHash, invoiceId: id, entryType: "refund" });
        paymentReplay(claim, requestHash, id, "refund");
        if (claim.paymentId) {
          const refund = await tx.getInvoicePayment(claim.paymentId);
          if (!refund) throw new DomainError("PAYMENT_IDEMPOTENCY_INVARIANT", "The original refund record is unavailable.", 500);
          const entries = await tx.listInvoicePayments(id);
          const net = entries.reduce((sum, entry) => sum + (entry.entryType === "receipt" ? entry.amountMinor : -entry.amountMinor), 0);
          return Object.freeze({ invoice: snapshot(current), refund: snapshot(refund), netReceivedMinor: net,
            outstandingMinor: current.amountMinor - net, replayed: true });
        }
        if (!["issued", "partially_paid", "paid"].includes(current.status)) throw new DomainError("INVALID_INVOICE_TRANSITION", "This invoice cannot receive a refund.");
        const entries = await tx.listInvoicePayments(id);
        const original = entries.find(entry => entry.id === originalId && entry.entryType === "receipt");
        if (!original) throw new DomainError("NOT_FOUND", "Original receipt not found for this invoice.", 404);
        const alreadyRefunded = entries.filter(entry => entry.entryType === "refund" && entry.reversalOfPaymentId === originalId).reduce((sum, entry) => sum + entry.amountMinor, 0);
        if (alreadyRefunded + refundMinor > original.amountMinor) throw new DomainError("REFUND_EXCEEDS_RECEIPT", "Refund exceeds the unrefunded amount of the original receipt.", 409);
        const netReceived = entries.reduce((sum, entry) => sum + (entry.entryType === "receipt" ? entry.amountMinor : -entry.amountMinor), 0);
        if (refundMinor > netReceived) throw new DomainError("REFUND_EXCEEDS_COLLECTED", "Refund exceeds the net amount collected on this invoice.", 409);
        const now = clock().toISOString();
        const payment = {
          id: idFactory(), tenantId: p.tenantId, invoiceId: id, entryType: "refund",
          amountMinor: refundMinor, reference: cleanReference, paymentMethod: null,
          reversalOfPaymentId: originalId, recordedBy: p.userId, receivedAt: received
        };
        await tx.insertInvoicePayment(payment);
        if (!await tx.completeInvoicePaymentIdempotency(key, payment.id)) throw new DomainError("PAYMENT_IDEMPOTENCY_INVARIANT", "Payment idempotency claim could not be settled.", 500);
        const newNet = netReceived - refundMinor;
        const updated = await tx.updateInvoice(id, current.version, {
          status: newNet === 0 ? "issued" : "partially_paid",
          issuedAt: current.issuedAt, updatedAt: now, version: current.version + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "Invoice changed; refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), enquiryId: current.enquiryId, eventType: "invoice.payment_refunded",
          summary: "Invoice payment refunded", occurredAt: now,
          metadata: { invoiceId: id, refundId: payment.id, receiptId: originalId, amountMinor: refundMinor, netReceivedMinor: newNet }
        });
        await tx.appendAudit({
          id: idFactory(), entityType: "invoice_payment", entityId: payment.id,
          action: "invoice.payment_refunded", occurredAt: now,
          metadata: { invoiceId: id, receiptId: originalId, amountMinor: refundMinor, version: updated.version }
        });
        return Object.freeze({ invoice: snapshot(updated), refund: snapshot(payment), netReceivedMinor: newNet, outstandingMinor: current.amountMinor - newNet, replayed: false });
      });
    }
  });
}
