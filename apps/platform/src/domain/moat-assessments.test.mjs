import test from "node:test";
import assert from "node:assert/strict";
import {
  MOAT_DOMAINS,
  MOAT_LIFECYCLE_STAGES,
  MOAT_REPLICATION_TESTS,
  validateMoatAssessment,
  validateMaturityPromotion
} from "./moat-assessments.mjs";

function replicationTests() {
  return Object.fromEntries(MOAT_REPLICATION_TESTS.map(test => [test, {
    status: "unknown",
    researchQuestion: "Can a competitor or substitute reproduce this dimension?",
    subject: "Relevant competitors and substitutes not yet researched.",
    assessment: "Not yet assessed; evidence gathering required.",
    uncertainty: "Competitor research not complete.",
    evidence: [],
    nextAction: "Complete competitor and substitute research.",
    reviewerUserId: null
  }]));
}

function evidence(ref = "evidence://pilot/001") {
  return [{
    ref, evidenceType: "pilot_metric", capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "contractor-crm-export", sourceOwner: "tenant-1",
    rightsBasis: "tenant_provided", permittedPurpose: "Validate tenant enquiry performance.",
    retentionClass: "source_controlled", retentionUntil: null,
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    limitation: "Small pilot cohort."
  }];
}

function metricDefinitions() {
  return [{
    metricId: "lead-response-within-target",
    name: "Leads responded to within target",
    intent: "Measure timely first meaningful response.",
    numerator: "Eligible enquiries with qualifying first response within target.",
    denominator: "Eligible enquiries received in the measurement window.",
    population: "New inbound enquiries for the tenant.",
    window: { type: "rolling", length: 30, unit: "days" },
    exclusions: ["Test enquiries", "Duplicate spam"],
    source: "Tenant enquiry and activity records",
    calculationVersion: "1.0.0",
    unit: "percentage",
    direction: "increase",
    limitations: "Depends on complete activity capture."
  }];
}

function assessment(overrides = {}) {
  return {
    id: "assessment-1",
    tenantId: "tenant-1",
    scopeType: "platform_capability",
    scopeId: "enquiry-workflow",
    title: "Enquiry-to-outcome reliability",
    ownerUserId: "user-1",
    proposedAdvantage: "More reliable handling of contractor enquiries.",
    customerValue: "Fewer enquiries lost through missed next actions.",
    mechanism: "Tenant-scoped workflow, follow-up ownership and outcome measurement.",
    domainIds: ["D10_EXECUTION_OPERATIONS", "D12_PRODUCT_SERVICE"],
    assets: ["Workflow history"],
    dependencies: ["Authenticated tenant workspace"],
    replicationTests: replicationTests(),
    evidencePlan: {
      required: ["Pilot response-time baseline", "Customer-confirmed outcome sample"],
      gaps: ["No verified pilot cohort yet."],
      collectorUserId: "user-1",
      targetReviewAt: "2027-01-15T12:00:00Z"
    },
    metricDefinitions: metricDefinitions(),
    economicHypothesis: "Improved conversion may increase collected revenue.",
    investment: "Engineering and pilot delivery time.",
    risks: ["Insufficient baseline data"],
    verificationMethod: "Compare reconciled pilot cohort with documented baseline.",
    evidence: [],
    lifecycleStage: "design",
    maturityLevel: 2,
    maturityRationale: "Mechanism specified; no deployment evidence yet.",
    nextAction: "Validate with contractor discovery.",
    reviewAt: "2027-01-15T12:00:00Z",
    ...overrides
  };
}

test("exposes all twenty moat domains and ten replication tests", () => {
  assert.equal(MOAT_DOMAINS.length, 20);
  assert.equal(MOAT_REPLICATION_TESTS.length, 10);
  assert.equal(MOAT_LIFECYCLE_STAGES.length, 10);
});

test("normalises a valid assessment without conflating lifecycle and maturity", () => {
  const result = validateMoatAssessment(assessment());
  assert.equal(result.lifecycleStage, "design");
  assert.equal(result.maturityLevel, 2);
  assert.equal(result.replicationTests.substitution.status, "unknown");
  assert.equal(result.replicationTests.substitution.uncertainty, "Competitor research not complete.");
  assert.equal(result.evidencePlan.collectorUserId, "user-1");
  assert.ok(Object.isFrozen(result));
});

test("rejects an unknown moat domain", () => {
  assert.throws(() => validateMoatAssessment(assessment({ domainIds: ["D99_MAGIC"] })), { code: "INVALID_MOAT_DOMAIN" });
});

test("requires all ten replication tests, including explicit unknowns", () => {
  const tests = replicationTests();
  delete tests.substitution;
  assert.throws(() => validateMoatAssessment(assessment({ replicationTests: tests })), { code: "VALIDATION_ERROR" });
});

test("rejects evidence references without an explicit valid timestamp", () => {
  assert.throws(() => validateMoatAssessment(assessment({
    maturityLevel: 3,
    evidence: [{ ...evidence()[0], ref: "evidence://bad-time", capturedAt: "yesterday" }]
  })), { code: "VALIDATION_ERROR" });
});

test("does not permit prototype maturity without evidence", () => {
  assert.throws(() => validateMoatAssessment(assessment({ maturityLevel: 3 })), { code: "MATURITY_EVIDENCE_REQUIRED" });
});

test("requires one-level-at-a-time maturity progression", () => {
  assert.throws(() => validateMaturityPromotion({
    currentLevel: 2, proposedLevel: 4, evidence: evidence(), rationale: "Prototype deployed."
  }), { code: "MATURITY_STEP_REQUIRED" });
});

test("allows a proposal without pretending its proposer is the independent reviewer", () => {
  const result = validateMaturityPromotion({
    currentLevel: 4, proposedLevel: 5, evidence: evidence(), rationale: "Works in pilot."
  });
  assert.equal(result.proposedLevel, 5);
  assert.equal("reviewerUserId" in result, false);
});

test("requires both customer and economic evidence for commercial validation", () => {
  assert.throws(() => validateMaturityPromotion({
    currentLevel: 5, proposedLevel: 6, evidence: evidence(),
    rationale: "Commercial case.", customerEvidenceConfirmed: true
  }), { code: "ECONOMIC_EVIDENCE_REQUIRED" });
});

test("requires replication evidence before defensible maturity", () => {
  assert.throws(() => validateMaturityPromotion({
    currentLevel: 6, proposedLevel: 7, evidence: evidence(), reviewerUserId: "reviewer-1",
    rationale: "Commercial case.", customerEvidenceConfirmed: true,
    economicEvidenceConfirmed: true
  }), { code: "REPLICATION_EVIDENCE_REQUIRED" });
});

test("requires compounding evidence before level eight", () => {
  assert.throws(() => validateMaturityPromotion({
    currentLevel: 7, proposedLevel: 8, evidence: evidence(), reviewerUserId: "reviewer-1",
    rationale: "Evidence compounds.", customerEvidenceConfirmed: true,
    economicEvidenceConfirmed: true, replicationEvidenceConfirmed: true
  }), { code: "COMPOUNDING_EVIDENCE_REQUIRED" });
});

test("accepts a fully evidenced one-level maturity proposal while leaving approval external", () => {
  const result = validateMaturityPromotion({
    currentLevel: 7, proposedLevel: 8, evidence: evidence(), reviewerUserId: "reviewer-1",
    rationale: "Repeated cohorts show improved performance from accumulated operating knowledge.",
    customerEvidenceConfirmed: true, economicEvidenceConfirmed: true,
    replicationEvidenceConfirmed: true, compoundingEvidenceConfirmed: true
  });
  assert.equal(result.proposedLevel, 8);
  assert.ok(Object.isFrozen(result));
});

test("requires an explicit evidence plan and accountable collector", () => {
  assert.throws(() => validateMoatAssessment(assessment({ evidencePlan: undefined })), { code: "EVIDENCE_PLAN_REQUIRED" });
  assert.throws(() => validateMoatAssessment(assessment({
    evidencePlan: { required: ["Pilot baseline"], gaps: [], targetReviewAt: "2027-01-15T12:00:00Z" }
  })), { code: "VALIDATION_ERROR" });
});

test("requires explicit replication status and rationale for unknown or not-applicable tests", () => {
  const tests = replicationTests();
  tests.substitution.status = "unknown";
  tests.substitution.uncertainty = null;
  assert.throws(() => validateMoatAssessment(assessment({ replicationTests: tests })), { code: "REPLICATION_UNCERTAINTY_REQUIRED" });
  tests.substitution.status = "not_applicable";
  assert.throws(() => validateMoatAssessment(assessment({ replicationTests: tests })), { code: "REPLICATION_RATIONALE_REQUIRED" });
});

test("does not silently treat unknown replication as difficult to reproduce", () => {
  const result = validateMoatAssessment(assessment());
  assert.equal(result.replicationTests.substitution.status, "unknown");
  assert.equal(result.replicationTests.substitution.assessment, "Not yet assessed; evidence gathering required.");
});
