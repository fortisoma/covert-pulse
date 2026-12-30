import { createAuthenticatedRouteHandler } from "./authenticated-route-handler.mjs";

const DEFAULT_MAX_BODY_BYTES = 16 * 1024;

function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders
    }
  });
}

async function readBoundedJson(request, maxBytes) {
  const declaredLength = request.headers.get("content-length");
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxBytes) {
    return { ok: false, reason: "too_large" };
  }
  if (!request.body) return { ok: false, reason: "invalid" };

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid" };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

function conversionError(error) {
  const known = {
    VALIDATION_ERROR: [400, "The invoice conversion request is invalid."],
    NOT_FOUND: [404, "The enquiry or accepted quotation could not be found."],
    FORBIDDEN: [403, "Your workspace role cannot create invoices."],
    QUOTE_NOT_ACCEPTED: [409, "Only an accepted quotation can be converted."],
    QUOTE_AMOUNT_MISMATCH: [409, "The invoice amount must match the accepted quotation."],
    IDEMPOTENCY_KEY_REUSED: [409, "This retry key belongs to a different conversion request."],
    QUOTE_ALREADY_INVOICED: [409, "This accepted quotation already has an invoice."],
    INVOICE_CREATION_OUTCOME_UNKNOWN: [503, "The invoice outcome is uncertain. Retry the exact same request with the same idempotency key to recover it."]
  };
  const match = known[error?.code];
  if (!match) return json({ error: "INVOICE_CREATION_FAILED" }, 500);
  return json({ error: error.code, message: match[1] }, match[0]);
}

/**
 * Creates an authenticated POST adapter for accepted-quotation conversion.
 * This factory is intentionally not mounted as an application route: a caller
 * must supply the real provider-backed boundary before it can serve requests.
 * Tenant identity is always taken from the verified principal, never the body.
 */
export function createInvoiceConversionRoute({
  boundary, invoiceService, maxBodyBytes = DEFAULT_MAX_BODY_BYTES
} = {}) {
  if (typeof invoiceService?.create !== "function") {
    throw new TypeError("An invoice service is required.");
  }
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes < 1024 || maxBodyBytes > 65536) {
    throw new TypeError("maxBodyBytes must be an integer from 1024 to 65536.");
  }

  return createAuthenticatedRouteHandler({
    boundary,
    handler: async ({ request, principal }) => {
      if (request.method !== "POST") {
        return json({ error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "POST" });
      }
      const contentType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
      if (contentType !== "application/json") {
        return json({ error: "UNSUPPORTED_MEDIA_TYPE" }, 415);
      }

      const parsed = await readBoundedJson(request, maxBodyBytes);
      if (!parsed.ok) {
        return parsed.reason === "too_large"
          ? json({ error: "REQUEST_TOO_LARGE" }, 413)
          : json({ error: "INVALID_JSON" }, 400);
      }
      if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
        return json({ error: "INVALID_REQUEST_BODY" }, 400);
      }

      // This endpoint converts accepted quotations only. Standalone invoice
      // creation is a separate workflow and must not bypass conversion
      // idempotency or accepted-quote invariants.
      if (typeof parsed.value.quoteId !== "string" || !parsed.value.quoteId.trim() ||
          typeof parsed.value.idempotencyKey !== "string" || !parsed.value.idempotencyKey.trim()) {
        return json({ error: "INVALID_INVOICE_CONVERSION_REQUEST" }, 400);
      }

      // Explicit allowlist: browser-supplied tenant/user/role fields are ignored.
      const input = {
        enquiryId: parsed.value.enquiryId,
        quoteId: parsed.value.quoteId,
        reference: parsed.value.reference,
        description: parsed.value.description,
        amountMinor: parsed.value.amountMinor,
        dueAt: parsed.value.dueAt,
        idempotencyKey: parsed.value.idempotencyKey
      };
      try {
        const invoice = await invoiceService.create(principal, input);
        return json({ data: invoice }, invoice.replayed ? 200 : 201);
      } catch (error) {
        return conversionError(error);
      }
    }
  });
}
