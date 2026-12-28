import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRetentionReview } from "./retention-review.mjs";

const record = (overrides = {}) => ({
  tenantId: "tenant-a",
  recordId: "opaque-record-001",
  recordClass: "enquiry_contact",
  purpose: "contractor_enquiry_follow_up",
  createdAt: "2026-01-01T00:00:00.000Z",
  purposeEndedAt: "2026-06-01T00:00:00.000Z",
  restricted: false,
  legalHold: null,
  ...overrides
});

const policy = (overrides = {}) => ({
  policyId: "retention-policy-001",
  version: 3,
  status: "approved",
  recordClass: "enquiry_contact",
  purpose: "contractor_enquiry_follow_up",
  anchor: "purpose_ended_at",
  retentionMs: 30 * 24 * 60 * 60 * 1000,
  candidateAction: "erase_candidate",
  approvedBy: "privacy-reviewer-1",
  approvedAt: "2026-06-01T00:00:00.000Z",
  approvalEvidenceRef: "governance://decisions/retention-001",
  ...overrides
});

test("returns review_required only after an explicitly approved scoped policy is due", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy(),
    evaluatedAt: "2026-07-02T00:00:00.000Z"
  });
  assert.equal(result.status, "review_required");
  assert.equal(result.reason, "approved_retention_period_elapsed");
  assert.equal(result.candidateAction, "erase_candidate");
  assert.equal(result.destructiveActionAuthorised, false);
  assert.equal(result.dueAt, "2026-07-01T00:00:00.000Z");
  assert.equal(result.policyVersion, 3);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.approval));
});

test("does not invent a retention duration when the policy is unapproved", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy({ status: "proposed" }),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "policy_not_approved");
});

test("does not allow a policy that is approved after the evaluation time", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy({ approvedAt: "2027-01-01T00:00:00.000Z" }),
    evaluatedAt: "2026-12-31T23:59:59.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "policy_approval_not_yet_effective");
});

test("rejects a policy scoped to a different record class or purpose", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy({ purpose: "marketing" }),
    evaluatedAt: "2026-08-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "policy_scope_mismatch");
});

test("an active legal hold always blocks retention review", () => {
  const result = evaluateRetentionReview({
    record: record({ legalHold: { status: "active", holdId: "hold-1" } }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "active_legal_hold");
});

test("an unknown legal-hold state fails closed", () => {
  const result = evaluateRetentionReview({
    record: record({ legalHold: { status: "pending_release" } }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "legal_hold_state_unverified");
});

test("a released legal hold requires attributable, effective release evidence", () => {
  const missingEvidence = evaluateRetentionReview({
    record: record({ legalHold: { status: "released" } }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(missingEvidence.status, "blocked");
  assert.equal(missingEvidence.reason, "legal_hold_state_unverified");

  const futureRelease = evaluateRetentionReview({
    record: record({ legalHold: {
      status: "released",
      holdId: "hold-1",
      releasedBy: "legal-reviewer-1",
      releasedAt: "2031-01-01T00:00:00.000Z",
      releaseEvidenceRef: "governance://holds/hold-1/release"
    } }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(futureRelease.status, "blocked");
  assert.equal(futureRelease.reason, "legal_hold_release_not_yet_effective");

  const validRelease = evaluateRetentionReview({
    record: record({ legalHold: {
      status: "released",
      holdId: "hold-1",
      releasedBy: "legal-reviewer-1",
      releasedAt: "2026-06-15T00:00:00.000Z",
      releaseEvidenceRef: "governance://holds/hold-1/release"
    } }),
    policy: policy(),
    evaluatedAt: "2026-07-02T00:00:00.000Z"
  });
  assert.equal(validRelease.status, "review_required");
});

test("a restricted or unverified restriction state blocks review", () => {
  const result = evaluateRetentionReview({
    record: record({ restricted: true }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "record_restricted_or_restriction_unverified");
});

test("purpose-ended policies require an explicit purpose end timestamp", () => {
  const result = evaluateRetentionReview({
    record: record({ purposeEndedAt: null }),
    policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00.000Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "purpose_end_not_recorded");
});

test("does not mark a record due before the approved duration elapses", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy(),
    evaluatedAt: "2026-06-30T23:59:59.999Z"
  });
  assert.equal(result.status, "not_due");
  assert.equal(result.reason, "retention_period_not_elapsed");
});

test("supports a policy explicitly anchored to creation time", () => {
  const result = evaluateRetentionReview({
    record: record(),
    policy: policy({ anchor: "created_at", retentionMs: 24 * 60 * 60 * 1000, approvedAt: "2026-01-01T00:00:00.000Z" }),
    evaluatedAt: "2026-01-03T00:00:00.000Z"
  });
  assert.equal(result.status, "review_required");
  assert.equal(result.dueAt, "2026-01-02T00:00:00.000Z");
});

test("rejects invalid policy durations and candidate actions", () => {
  assert.throws(() => evaluateRetentionReview({
    record: record(), policy: policy({ retentionMs: 0 }),
    evaluatedAt: "2026-08-01T00:00:00.000Z"
  }), { code: "RETENTION_POLICY_INVALID" });
  assert.throws(() => evaluateRetentionReview({
    record: record(), policy: policy({ candidateAction: "delete_everything" }),
    evaluatedAt: "2026-08-01T00:00:00.000Z"
  }), { code: "RETENTION_POLICY_INVALID" });
});

test("rejects invalid timestamps rather than relying on host locale parsing", () => {
  assert.throws(() => evaluateRetentionReview({
    record: record({ createdAt: "tomorrow" }), policy: policy(),
    evaluatedAt: "2026-08-01T00:00:00.000Z"
  }), { code: "RETENTION_INPUT_INVALID" });
});

test("does not expose record content in the review result", () => {
  const result = evaluateRetentionReview({
    record: record({ contactName: "PRIVATE CUSTOMER", email: "private@example.test" }),
    policy: policy({ candidateAction: "manual_review" }),
    evaluatedAt: "2026-08-01T00:00:00.000Z"
  });
  assert.equal("contactName" in result, false);
  assert.equal("email" in result, false);
  assert.equal(result.candidateAction, "manual_review");
});
test("accepts a valid explicit offset that crosses the UTC calendar boundary", () => {
  const result = evaluateRetentionReview({
    record: record({
      createdAt: "2026-01-01T00:30:00+02:00",
      purposeEndedAt: "2026-06-01T00:30:00+02:00"
    }),
    policy: policy({ retentionMs: 60 * 60 * 1000 }),
    evaluatedAt: "2026-06-01T00:00:00Z"
  });
  assert.equal(result.status, "review_required");
  assert.equal(result.dueAt, "2026-05-31T23:30:00.000Z");
});
test("rejects out-of-range clock and UTC-offset components", () => {
  assert.throws(() => evaluateRetentionReview({
    record: record({ createdAt: "2026-01-01T24:00:00Z" }), policy: policy(),
    evaluatedAt: "2026-08-01T00:00:00Z"
  }), { code: "RETENTION_INPUT_INVALID" });
  assert.throws(() => evaluateRetentionReview({
    record: record({ createdAt: "2026-01-01T12:00:00+14:01" }), policy: policy(),
    evaluatedAt: "2026-08-01T00:00:00Z"
  }), { code: "RETENTION_INPUT_INVALID" });
});
test("missing legal-hold evidence fails closed instead of implying no hold", () => {
  const input = record();
  delete input.legalHold;
  const result = evaluateRetentionReview({
    record: input, policy: policy(),
    evaluatedAt: "2030-01-01T00:00:00Z"
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.reason, "legal_hold_state_unverified");
});

test("rejects a calculated review date outside the supported date range", () => {
  assert.throws(() => evaluateRetentionReview({
    record: record({ purposeEndedAt: "2026-06-01T00:00:00Z" }),
    policy: policy({ retentionMs: Number.MAX_SAFE_INTEGER }),
    evaluatedAt: "2030-01-01T00:00:00Z"
  }), { code: "RETENTION_POLICY_INVALID" });
});
