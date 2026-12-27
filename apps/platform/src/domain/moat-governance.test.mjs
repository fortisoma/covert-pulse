import test from "node:test";
import assert from "node:assert/strict";
import {
  MOAT_EVENT_TYPES,
  validateIndependentReviewDecision,
  validateMoatEvent
} from "./moat-governance.mjs";

function event(overrides = {}) {
  return {
    id: "event-1",
    tenantId: "tenant-1",
    assessmentId: "assessment-1",
    actorUserId: "user-1",
    eventType: "moat.assessment_updated",
    occurredAt: "2026-12-27T12:00:00Z",
    metadata: { fromVersion: 1, toVersion: 2 },
    ...overrides
  };
}

function evidence() {
  return [{
    ref: "evidence://tenant-1/review/1",
    evidenceType: "pilot_metric",
    capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "tenant-crm",
    sourceOwner: "tenant-1",
    rightsBasis: "tenant_provided",
    permittedPurpose: "Review a maturity proposal.",
    retentionClass: "source_controlled",
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    limitation: "Pilot sample."
  }];
}

test("publishes a finite event vocabulary", () => {
  assert.equal(MOAT_EVENT_TYPES.length, 6);
});

test("validates and normalises a version transition event", () => {
  const result = validateMoatEvent(event());
  assert.equal(result.metadata.toVersion, 2);
  assert.equal(result.occurredAt, "2026-12-27T12:00:00.000Z");
  assert.ok(Object.isFrozen(result.metadata));
});

test("rejects unknown event types and non-monotonic versions", () => {
  assert.throws(() => validateMoatEvent(event({ eventType: "moat.anything" })), {
    code: "MOAT_EVENT_TYPE_INVALID"
  });
  assert.throws(() => validateMoatEvent(event({
    metadata: { fromVersion: 3, toVersion: 3 }
  })), { code: "MOAT_EVENT_TRANSITION_INVALID" });
});

test("lifecycle events require governed evidence metadata", () => {
  assert.throws(() => validateMoatEvent(event({
    eventType: "moat.lifecycle_advanced",
    metadata: { from: "identify", to: "validate", rationale: "Evidence gathered.", evidence: [{ ref: "raw" }], maturityLevelUnchanged: 0 }
  })), { code: "EVIDENCE_INTEGRITY_REQUIRED" });
});

test("lifecycle events must advance one known stage and review actor must match reviewer", () => {
  assert.throws(() => validateMoatEvent(event({
    eventType: "moat.lifecycle_advanced",
    metadata: { from: "identify", to: "operate", rationale: "Skip stages.", evidence: [], maturityLevelUnchanged: 0 }
  })), { code: "MOAT_EVENT_TRANSITION_INVALID" });
  assert.throws(() => validateMoatEvent(event({
    eventType: "moat.review_decided",
    metadata: {
      subjectType: "maturity", subjectId: "proposal-1", decision: "reject",
      proposerUserId: "owner-1", reviewerUserId: "reviewer-2",
      rationale: "Reviewed.", evidence: []
    }
  })), { code: "MOAT_REVIEW_INVALID" });
});

test("validates a separate review decision with a distinct reviewer", () => {
  const result = validateIndependentReviewDecision({
    subjectType: "maturity",
    subjectId: "proposal-1",
    decision: "approve",
    proposerUserId: "owner-1",
    reviewerUserId: "admin-2",
    rationale: "Evidence is sufficient for the proposed level.",
    evidence: evidence(),
    decidedAt: "2026-12-27T12:00:00Z"
  });
  assert.equal(result.reviewerUserId, "admin-2");
  assert.equal(result.decision, "approve");
});

test("rejects self-review", () => {
  assert.throws(() => validateIndependentReviewDecision({
    subjectType: "maturity", subjectId: "proposal-1", decision: "approve",
    proposerUserId: "same-user", reviewerUserId: "same-user",
    rationale: "Self review.", evidence: evidence(), decidedAt: "2026-12-27T12:00:00Z"
  }), { code: "MOAT_SELF_REVIEW_REJECTED" });
});

test("maturity approval requires reviewed evidence", () => {
  assert.throws(() => validateIndependentReviewDecision({
    subjectType: "maturity", subjectId: "proposal-1", decision: "approve",
    proposerUserId: "owner-1", reviewerUserId: "admin-2",
    rationale: "Approve.", evidence: [], decidedAt: "2026-12-27T12:00:00Z"
  }), { code: "MOAT_REVIEW_EVIDENCE_REQUIRED" });
});

test("no-opportunity review can reject or approve with a recorded rationale", () => {
  const result = validateIndependentReviewDecision({
    subjectType: "no_opportunity", subjectId: "decision-1", decision: "reject",
    proposerUserId: "manager-1", reviewerUserId: "owner-1",
    rationale: "Scope is too broad; narrow the hypothesis.",
    evidence: [], decidedAt: "2026-12-27T12:00:00Z"
  });
  assert.equal(result.subjectType, "no_opportunity");
});
