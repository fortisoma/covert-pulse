const MAX_KEY_LENGTH = 128;

function text(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new TypeError(field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function normalizedDueAt(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/(Z|[+-][0-9]{2}:[0-9]{2})$/.test(value) ||
      Number.isNaN(new Date(value).valueOf())) {
    throw new TypeError("dueAt must be an ISO date-time with timezone.");
  }
  return new Date(value).toISOString();
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)].map(value => value.toString(16).padStart(2, "0")).join("");
}

/**
 * Builds a deterministic client attempt for accepted-quotation conversion.
 *
 * The same normalized request always produces the same idempotency key,
 * including across reloads and browser tabs, provided the caller can reconstruct
 * the exact request. This helper deliberately does not persist customer data:
 * the caller must retain the submitted request while its outcome is uncertain.
 * The key contains no customer data. The server remains authoritative: its
 * tenant-scoped claim and accepted-quote uniqueness constraints decide whether
 * a conversion may commit.
 */
export async function createInvoiceConversionAttempt({
  tenantId, enquiryId, quoteId, reference, description, amountMinor, dueAt = null,
  cryptoProvider = globalThis.crypto
} = {}) {
  const tenant = text(tenantId, "tenantId", 128);
  const enquiry = text(enquiryId, "enquiryId", 128);
  const quote = text(quoteId, "quoteId", 128);
  const cleanReference = text(reference, "reference", 64);
  const cleanDescription = text(description, "description", 2000);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 1 || amountMinor > 999999999999) {
    throw new TypeError("amountMinor must be a positive integer in pence.");
  }
  const cleanDueAt = normalizedDueAt(dueAt);
  if (typeof cryptoProvider?.subtle?.digest !== "function") {
    throw new TypeError("A Web Crypto implementation is required.");
  }

  // Property order intentionally matches the server's paymentRequestHash input.
  const request = {
    enquiryId: enquiry,
    quoteId: quote,
    reference: cleanReference,
    description: cleanDescription,
    amountMinor,
    dueAt: cleanDueAt
  };
  const bytes = new TextEncoder().encode(JSON.stringify(request));
  const requestHash = toHex(await cryptoProvider.subtle.digest("SHA-256", bytes));
  const keyMaterial = new TextEncoder().encode(JSON.stringify({
    version: 1, tenantId: tenant, quoteId: quote, requestHash
  }));
  const keyDigest = toHex(await cryptoProvider.subtle.digest("SHA-256", keyMaterial));
  const idempotencyKey = "cp-invoice-v1-" + keyDigest;
  if (idempotencyKey.length > MAX_KEY_LENGTH) throw new TypeError("Generated idempotency key is too long.");

  return Object.freeze({
    idempotencyKey,
    requestHash,
    body: Object.freeze({ ...request, idempotencyKey })
  });
}
