import test from "node:test";
import assert from "node:assert/strict";
import { projectMeridianLeadCreatedPayload } from "./meridian-lead-created-projection.mjs";

const valid = () => ({
  leadRef: "lead_123",
  accountRef: "acct_123",
  contactRef: "contact_123",
  sourceRef: "website",
  serviceInterest: "lead_response",
  requestedNextStep: "callback",
  consentState: "granted",
  consentEvidenceRef: "consent_123"
});

test("projects only the canonical opaque-reference lead payload", () => {
  const result = projectMeridianLeadCreatedPayload(valid());
  assert.deepEqual(result, {
    leadRef: "lead_123",
    accountRef: "acct_123",
    contactRef: "contact_123",
    sourceRef: "website",
    serviceInterest: "lead_response",
    requestedNextStep: "callback",
    consentState: "granted",
    consentEvidenceRef: "consent_123"
  });
  assert.equal(Object.isFrozen(result), true);
});

test("does not accept raw contact details or arbitrary fields", () => {
  const input = { ...valid(), email: "person@example.test" };
  assert.throws(() => projectMeridianLeadCreatedPayload(input), error =>
    error.code === "MERIDIAN_LEAD_PROJECTION_INVALID");
});

test("does not execute accessor properties supplied by a caller", () => {
  let invoked = false;
  const input = valid();
  Object.defineProperty(input, "leadRef", {
    enumerable: true,
    get() { invoked = true; return "lead_123"; }
  });
  assert.throws(() => projectMeridianLeadCreatedPayload(input), error =>
    error.code === "MERIDIAN_LEAD_PROJECTION_INVALID");
  assert.equal(invoked, false);
});

test("requires consent evidence when consent is granted", () => {
  const input = { ...valid() };
  delete input.consentEvidenceRef;
  assert.throws(() => projectMeridianLeadCreatedPayload(input), error =>
    error.code === "MERIDIAN_LEAD_PROJECTION_INVALID");
});

test("allows non-granted consent states without inventing evidence", () => {
  const input = { ...valid(), consentState: "unknown" };
  delete input.consentEvidenceRef;
  const result = projectMeridianLeadCreatedPayload(input);
  assert.equal(result.consentState, "unknown");
  assert.equal(Object.hasOwn(result, "consentEvidenceRef"), false);
});

test("rejects uncontrolled event enum values and malformed references", () => {
  assert.throws(() => projectMeridianLeadCreatedPayload({
    ...valid(), serviceInterest: "free_text"
  }), error => error.code === "MERIDIAN_LEAD_PROJECTION_INVALID");
  assert.throws(() => projectMeridianLeadCreatedPayload({
    ...valid(), contactRef: " person@example.test "
  }), error => error.code === "MERIDIAN_LEAD_PROJECTION_INVALID");
});
