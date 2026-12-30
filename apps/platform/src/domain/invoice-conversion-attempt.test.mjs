import test from "node:test";
import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import { createInvoiceConversionAttempt } from "./invoice-conversion-attempt.mjs";

const base = {
  tenantId: "tenant-a",
  enquiryId: "enquiry-a",
  quoteId: "quote-a",
  reference: " INV-001 ",
  description: " Office cleaning ",
  amountMinor: 12000,
  dueAt: "2027-01-15T12:00:00+00:00",
  cryptoProvider: webcrypto
};

test("same normalized conversion request has a stable key across independent attempts", async () => {
  const first = await createInvoiceConversionAttempt(base);
  const retry = await createInvoiceConversionAttempt({
    ...base,
    reference: "INV-001",
    description: "Office cleaning",
    dueAt: "2027-01-15T12:00:00.000Z"
  });
  assert.equal(first.idempotencyKey, retry.idempotencyKey);
  assert.equal(first.requestHash, retry.requestHash);
  assert.equal(first.body.dueAt, "2027-01-15T12:00:00.000Z");
  assert.equal(first.body.idempotencyKey, first.idempotencyKey);
  assert.ok(first.idempotencyKey.length <= 128);
  const expectedRequestHash = createHash("sha256").update(JSON.stringify({
    enquiryId: "enquiry-a",
    quoteId: "quote-a",
    reference: "INV-001",
    description: "Office cleaning",
    amountMinor: 12000,
    dueAt: "2027-01-15T12:00:00.000Z"
  })).digest("hex");
  assert.equal(first.requestHash, expectedRequestHash, "client request fingerprint must match the server canonical field order and normalization");
});

test("request changes produce a different key while tenant scope changes the key", async () => {
  const first = await createInvoiceConversionAttempt(base);
  const changed = await createInvoiceConversionAttempt({ ...base, reference: "INV-002" });
  const otherTenant = await createInvoiceConversionAttempt({ ...base, tenantId: "tenant-b" });
  assert.notEqual(first.idempotencyKey, changed.idempotencyKey);
  assert.notEqual(first.requestHash, changed.requestHash);
  assert.notEqual(first.idempotencyKey, otherTenant.idempotencyKey);
});

test("attempt body matches the server-side invoice request hash field contract", async () => {
  const attempt = await createInvoiceConversionAttempt(base);
  assert.deepEqual(Object.keys(attempt.body), [
    "enquiryId", "quoteId", "reference", "description", "amountMinor", "dueAt", "idempotencyKey"
  ]);
  assert.equal(attempt.body.enquiryId, "enquiry-a");
  assert.equal(attempt.body.quoteId, "quote-a");
  assert.equal(attempt.body.reference, "INV-001");
  assert.equal(attempt.body.description, "Office cleaning");
  assert.equal(attempt.body.amountMinor, 12000);
});

test("rejects invalid conversion data before generating an attempt", async () => {
  await assert.rejects(createInvoiceConversionAttempt({ ...base, amountMinor: 0 }), /positive integer/);
  await assert.rejects(createInvoiceConversionAttempt({ ...base, dueAt: "tomorrow" }), /ISO date-time/);
  await assert.rejects(createInvoiceConversionAttempt({ ...base, quoteId: " " }), /quoteId/);
  await assert.rejects(createInvoiceConversionAttempt({ ...base, cryptoProvider: null }), /Web Crypto/);
});
