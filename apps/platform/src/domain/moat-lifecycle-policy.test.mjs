import test from "node:test";
import assert from "node:assert/strict";
import {
  DELETION_REASON_CATEGORIES,
  validateMetricLifecyclePolicyProposal,
  validateMetricLifecyclePolicyReview
} from "./moat-lifecycle-policy.mjs";

function proposal(overrides = {}) {
  return {
    proposalId: "proposal-lifecycle-1",
    policyId: "policy-lead-created-v1",
    version: 1,
    tenantId: "tenant-1",
    metricId: "lead-created",
    calculationVersion: "count-v1",
    sourceSystem: "fixture-crm",
    contractId: "crm-events",
    contractVersion: "2.0.0",
    proposerUserId: "owner-1",
    proposedAt: "2026-12-27T12:00:00Z",
    deletionRules: {
      customer_requested_removal: "block_measurement",
      privacy_erasure: "privacy_review_required",
      duplicate_cleanup: "exclude_record",
      invalid_record: "exclude_record",
      retention_expiry: "block_measurement",
      source_correction: "block_measurement",
      unknown: "block_measurement"
    },
    deletionRationales: {
      customer_requested_removal: "A customer-requested record removal is not automatically a privacy erasure instruction.",
      privacy_erasure: "Privacy authority must determine the applicable erasure requirement.",
      duplicate_cleanup: "Duplicate cleanup requires metric-specific historical treatment.",
      invalid_record: "Invalidation requires source-supported reason semantics.",
      retention_expiry: "Retention expiry may affect availability and must be reviewed.",
      source_correction: "Source corrections require a governed restatement decision.",
      unknown: "Unclassified reasons must not silently alter the metric population."
    },
    rationale: "Proposed treatment for one metric and source contract, pending independent review.",
    mergeRule: {
      unitOfAnalysis: "source_record",
      treatment: "preserve_source_records",
      unresolvedTargetAction: "block_measurement",
      rationale: "The metric counts source records and preserves original identities."
    },
    ...overrides
  };
}

function governedEvidence() {
  return [{
    ref: "evidence://tenant-1/source-contract/1",
    evidenceType: "source_documentation",
    capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "fixture-crm",
    sourceOwner: "tenant-1",
    rightsBasis: "tenant_provided",
    permittedPurpose: "Review metric lifecycle policy semantics.",
    retentionClass: "source_controlled",
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    limitation: "Synthetic fixture; not vendor verification."
  }];
}

test("publishes the finite normalised deletion-reason vocabulary", () => {
  assert.deepEqual(DELETION_REASON_CATEGORIES, [
    "customer_requested_removal", "privacy_erasure", "duplicate_cleanup", "invalid_record",
    "retention_expiry", "source_correction", "unknown"
  ]);
});

test("validates a tenant-, metric-, calculation- and source-bound proposal", () => {
  const result = validateMetricLifecyclePolicyProposal(proposal());
  assert.equal(result.status, "pending_review");
  assert.equal(result.metricId, "lead-created");
  assert.equal(result.calculationVersion, "count-v1");
  assert.equal(result.deletionRules.privacy_erasure, "privacy_review_required");
  assert.match(result.proposalDigest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.deletionRules));
});

test("requires an exact deletion-reason map and blocks unknown reasons", () => {
  const missing = proposal();
  delete missing.deletionRationales.source_correction;
  assert.throws(() => validateMetricLifecyclePolicyProposal(missing), {
    code: "MOAT_LIFECYCLE_POLICY_SCOPE_INVALID"
  });
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    deletionRules: { ...proposal().deletionRules, unknown: "preserve_event" }
  })), { code: "MOAT_LIFECYCLE_POLICY_UNKNOWN_REASON" });
});

test("unclassified customer-requested removals cannot silently preserve or exclude records", () => {
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    deletionRules: { ...proposal().deletionRules, customer_requested_removal: "preserve_event" }
  })), { code: "MOAT_LIFECYCLE_POLICY_CUSTOMER_REQUEST_BLOCK" });
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    deletionRules: { ...proposal().deletionRules, customer_requested_removal: "exclude_record" }
  })), { code: "MOAT_LIFECYCLE_POLICY_CUSTOMER_REQUEST_BLOCK" });
});

test("privacy erasure cannot be converted into ordinary metric treatment", () => {
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    deletionRules: { ...proposal().deletionRules, privacy_erasure: "exclude_record" }
  })), { code: "MOAT_LIFECYCLE_POLICY_PRIVACY_OVERRIDE" });
});

test("merge treatment must agree with the declared unit of analysis", () => {
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    mergeRule: {
      unitOfAnalysis: "canonical_entity",
      treatment: "preserve_source_records",
      unresolvedTargetAction: "block_measurement",
      rationale: "Intentional mismatch test."
    }
  })), { code: "MOAT_LIFECYCLE_POLICY_MERGE_GRAIN_MISMATCH" });
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    mergeRule: {
      unitOfAnalysis: "business_event",
      treatment: "collapse_to_canonical",
      unresolvedTargetAction: "block_measurement",
      rationale: "Intentional mismatch test."
    }
  })), { code: "MOAT_LIFECYCLE_POLICY_MERGE_GRAIN_MISMATCH" });
});

test("rejects impossible calendar dates and invalid clock times", () => {
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    proposedAt: "2026-02-31T12:00:00Z"
  })), { code: "MOAT_LIFECYCLE_POLICY_INPUT_INVALID" });
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    proposedAt: "2026-12-27T25:00:00Z"
  })), { code: "MOAT_LIFECYCLE_POLICY_INPUT_INVALID" });
});

test("rejects sub-millisecond timestamps instead of silently truncating audit time", () => {
  assert.throws(() => validateMetricLifecyclePolicyProposal(proposal({
    proposedAt: "2026-12-27T12:00:00.0001Z"
  })), { code: "MOAT_LIFECYCLE_POLICY_INPUT_INVALID" });
});

test("review requires an unchanged validated proposal digest", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: "f".repeat(64), reviewerUserId: "reviewer-2",
    decision: "reject", rationale: "Not enough source evidence.", decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_DIGEST_MISMATCH" });
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: { ...clean, deletionRules: { ...clean.deletionRules, duplicate_cleanup: "preserve_event" } },
    proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "reject", rationale: "Changed after proposal.", decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_DIGEST_MISMATCH" });
});

test("review revalidates proposal semantics rather than trusting a caller-supplied digest", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  const forged = {
    ...clean,
    deletionRules: { ...clean.deletionRules, unknown: "preserve_event" }
  };
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: forged, proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "reject", rationale: "Forged proposal.", decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_UNKNOWN_REASON" });
});

test("approval evidence must match the proposal tenant and source system", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  const wrongScope = governedEvidence().map(item => ({
    ...item, sourceOwner: "tenant-2", sourceSystem: "another-crm"
  }));
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "approve", rationale: "Wrong tenant evidence.", evidence: wrongScope,
    decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_EVIDENCE_SCOPE_MISMATCH" });
});

test("proposer cannot review the proposal", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: clean.proposalDigest, reviewerUserId: "owner-1",
    decision: "approve", rationale: "Self approval.", evidence: governedEvidence(),
    decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_SELF_REVIEW" });
});

test("approval requires governed evidence and returns a digest-bound approval record", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  assert.throws(() => validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "approve", rationale: "Approve without evidence.", evidence: [],
    decidedAt: "2026-12-27T13:00:00Z"
  }), { code: "MOAT_LIFECYCLE_POLICY_EVIDENCE_REQUIRED" });
  const approved = validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "approve", rationale: "Source semantics and metric grain reviewed.",
    evidence: governedEvidence(), decidedAt: "2026-12-27T13:00:00Z"
  });
  assert.equal(approved.status, "approved");
  assert.equal(approved.proposalDigest, clean.proposalDigest);
  assert.equal(approved.reviewerUserId, "reviewer-2");
  assert.ok(Object.isFrozen(approved));
});

test("rejection is recorded but cannot produce an active policy", () => {
  const clean = validateMetricLifecyclePolicyProposal(proposal());
  const rejected = validateMetricLifecyclePolicyReview({
    proposal: clean, proposalDigest: clean.proposalDigest, reviewerUserId: "reviewer-2",
    decision: "reject", rationale: "The provider does not expose sufficient lineage.",
    evidence: [], decidedAt: "2026-12-27T13:00:00Z"
  });
  assert.equal(rejected.status, "rejected");
  assert.equal(rejected.decision, "reject");
});
