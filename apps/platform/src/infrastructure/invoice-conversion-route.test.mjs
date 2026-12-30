import test from "node:test";
import assert from "node:assert/strict";
import { createInvoiceConversionRoute } from "./invoice-conversion-route.mjs";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";
import { createPostgresAuthenticatedRequestBoundary, SESSION_COOKIE_NAME, WORKSPACE_SELECTION_HEADER } from "./authenticated-request-boundary.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";
const payload = {
  enquiryId: "enquiry-a",
  quoteId: "quote-a",
  reference: "INV-ROUTE-001",
  description: "Office cleaning",
  amountMinor: 12000,
  dueAt: "2027-01-15T12:00:00.000Z",
  idempotencyKey: "stable-client-key"
};

async function verifiedPrincipal() {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      return { issuer: "https://identity.example", subject: "subject-1", expiresAt: 2000 };
    } },
    membershipDirectory: { async resolveActiveMembership() {
      return { userId, tenantId, role: "tenant_owner" };
    } },
    clock: () => 1000
  });
  return resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId });
}

function request(body = payload, extra = {}) {
  return new Request("https://app.example.test/api/invoices/convert", {
    method: "POST",
    headers: { "content-type": "application/json", ...extra.headers },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

test("creates an invoice through the verified principal and returns replay status distinctly", async () => {
  const principal = await verifiedPrincipal();
  const calls = [];
  let count = 0;
  const route = createInvoiceConversionRoute({
    boundary: { async authenticate() { return principal; } },
    invoiceService: { async create(value, input) {
      calls.push({ principal: value, input });
      count += 1;
      return { id: "invoice-a", replayed: count > 1 };
    } }
  });
  const first = await route(request({ ...payload, tenantId: "attacker-tenant", role: "tenant_owner" }));
  const retry = await route(request(payload));
  assert.equal(first.status, 201);
  assert.equal(retry.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await first.json(), { data: { id: "invoice-a", replayed: false } });
  assert.deepEqual(await retry.json(), { data: { id: "invoice-a", replayed: true } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].principal.tenantId, tenantId);
  assert.equal(calls[0].principal.userId, userId);
  assert.equal(Object.hasOwn(calls[0].input, "tenantId"), false);
  assert.equal(Object.hasOwn(calls[0].input, "role"), false);
});

test("uses the PostgreSQL-backed session and membership boundary with origin protection", async () => {
  const membershipQueries = [];
  const boundary = createPostgresAuthenticatedRequestBoundary({
    pool: { async query(sql, params) {
      membershipQueries.push({ sql, params });
      return { rows: [{ user_id: userId, tenant_id: tenantId, role: "tenant_owner" }] };
    } },
    sessionVerifier: { async verify(token) {
      assert.equal(token, "opaque-session");
      return { issuer: "https://identity.example", subject: "subject-1", expiresAt: 2000 };
    } },
    expectedOrigin: "https://app.example.test",
    clock: () => 1000
  });
  const calls = [];
  const route = createInvoiceConversionRoute({
    boundary,
    invoiceService: { async create(principal, input) {
      calls.push({ principal, input });
      return { id: "invoice-from-real-boundary", replayed: false };
    } }
  });
  const trustedHeaders = {
    cookie: SESSION_COOKIE_NAME + "=opaque-session",
    origin: "https://app.example.test",
    [WORKSPACE_SELECTION_HEADER]: tenantId
  };
  const accepted = await route(request(payload, { headers: trustedHeaders }));
  assert.equal(accepted.status, 201);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].principal.tenantId, tenantId);
  assert.equal(calls[0].principal.userId, userId);
  assert.equal(membershipQueries.length, 1);
  assert.deepEqual(membershipQueries[0].params, [
    "https://identity.example", "subject-1", tenantId
  ]);

  const crossOrigin = await route(request(payload, {
    headers: { ...trustedHeaders, origin: "https://attacker.example" }
  }));
  assert.equal(crossOrigin.status, 403);
  assert.deepEqual(await crossOrigin.json(), {
    error: "CSRF_REJECTED",
    message: "The request could not be validated."
  });
  assert.equal(calls.length, 1);

  const missingCookie = await route(request(payload, {
    headers: { origin: "https://app.example.test", [WORKSPACE_SELECTION_HEADER]: tenantId }
  }));
  assert.equal(missingCookie.status, 401);
  assert.equal(calls.length, 1);
});

test("requires an accepted quote and stable idempotency key before invoking the service", async () => {
  const principal = await verifiedPrincipal();
  let calls = 0;
  const route = createInvoiceConversionRoute({
    boundary: { async authenticate() { return principal; } },
    invoiceService: { async create() { calls += 1; return { id: "invoice-a", replayed: false }; } }
  });
  const missingQuote = await route(request({
    ...payload, quoteId: undefined
  }));
  const missingKey = await route(request({
    ...payload, idempotencyKey: undefined
  }));
  assert.equal(missingQuote.status, 400);
  assert.equal(missingKey.status, 400);
  assert.deepEqual(await missingQuote.json(), { error: "INVALID_INVOICE_CONVERSION_REQUEST" });
  assert.deepEqual(await missingKey.json(), { error: "INVALID_INVOICE_CONVERSION_REQUEST" });
  assert.equal(calls, 0);
});

test("authentication denial prevents invoice service execution", async () => {
  let called = false;
  const route = createInvoiceConversionRoute({
    boundary: { async authenticate() {
      const error = new Error("no active membership");
      error.code = "FORBIDDEN";
      throw error;
    } },
    invoiceService: { async create() { called = true; return {}; } }
  });
  const response = await route(request());
  assert.equal(response.status, 403);
  assert.equal(called, false);
});

test("rejects methods, media types, malformed JSON and oversized bodies", async () => {
  const principal = await verifiedPrincipal();
  const route = createInvoiceConversionRoute({
    boundary: { async authenticate() { return principal; } },
    invoiceService: { async create() { assert.fail("invalid requests must not reach the service"); } },
    maxBodyBytes: 1024
  });
  const get = await route(new Request("https://app.example.test/api/invoices/convert"));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  const media = await route(new Request("https://app.example.test/api/invoices/convert", {
    method: "POST", headers: { "content-type": "text/plain" }, body: "{}"
  }));
  assert.equal(media.status, 415);
  const malformed = await route(request("{"));
  assert.equal(malformed.status, 400);
  const large = await route(request({ data: "x".repeat(2048) }));
  assert.equal(large.status, 413);
});

test("maps known conversion conflicts and hides unexpected infrastructure errors", async () => {
  const principal = await verifiedPrincipal();
  let failure = Object.assign(new Error("raw database details"), {
    code: "IDEMPOTENCY_KEY_REUSED", status: 409
  });
  const route = createInvoiceConversionRoute({
    boundary: { async authenticate() { return principal; } },
    invoiceService: { async create() { throw failure; } }
  });
  const conflict = await route(request());
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: "IDEMPOTENCY_KEY_REUSED",
    message: "This retry key belongs to a different conversion request."
  });
  failure = new Error("password=do-not-leak");
  const failed = await route(request());
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "INVOICE_CREATION_FAILED" });
});

test("requires an authenticated boundary and invoice service", () => {
  assert.throws(() => createInvoiceConversionRoute({ invoiceService: { create() {} } }), /authenticated request boundary/);
  assert.throws(() => createInvoiceConversionRoute({ boundary: { authenticate() {} } }), /invoice service/);
  assert.throws(() => createInvoiceConversionRoute({
    boundary: { authenticate() {} }, invoiceService: { create() {} }, maxBodyBytes: 10
  }), /maxBodyBytes/);
});
