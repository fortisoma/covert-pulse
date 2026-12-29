import test from "node:test";
import assert from "node:assert/strict";
import { createRetentionGovernanceService } from "./retention-governance.mjs";

const proposer = { userId: "operator-1", tenantId: "tenant-a", role: "manager", actorType: "human" };
const reviewer = { userId: "reviewer-1", tenantId: "tenant-a", role: "administrator", actorType: "human" };
const evaluation = {
  status: "review_required",
  destructiveActionAuthorised: false,
  tenantId: "tenant-a",
  recordId: "opaque-record-001",
  policyId: "policy-1",
  policyVersion: 2,
  candidateAction: "erase_candidate",
  dueAt: "2026-07-01T00:00:00.000Z",
  approval: { approvalEvidenceRef: "governance://policy-approval/1" }
};

function fixture(options = {}) {
  const state = { reviews: new Map(), decisions: new Map(), events: [] };
  let sequence = 0;
  const repository = {
    async withTenantTransaction(principal, work) {
      const before = {
        reviews: structuredClone([...state.reviews.entries()]),
        decisions: structuredClone([...state.decisions.entries()]),
        events: structuredClone(state.events)
      };
      const tx = {
        async insertRetentionReview(candidate) {
          const key = principal.tenantId + ":" + candidate.reviewId;
          if (state.reviews.has(key)) throw new Error("duplicate review");
          state.reviews.set(key, structuredClone(candidate));
        },
        async getRetentionReviewForUpdate(id) {
          const value = state.reviews.get(principal.tenantId + ":" + id);
          return value ? structuredClone(value) : null;
        },
        async resolveRetentionReview(id, version, changes) {
          const key = principal.tenantId + ":" + id;
          const current = state.reviews.get(key);
          if (!current || current.version !== version) return false;
          state.reviews.set(key, { ...current, ...structuredClone(changes) });
          state.decisions.set(principal.tenantId + ":" + changes.decision.decisionId, structuredClone(changes.decision));
          return true;
        },
        async findRetentionDecisionById(id) {
          const value = state.decisions.get(principal.tenantId + ":" + id);
          return value ? structuredClone(value) : null;
        },
        async appendRetentionEvent(event) {
          if (options.failAppendEvent) throw new Error("simulated event-store failure");
          state.events.push(structuredClone(event));
        }
      };
      try {
        return await work(tx);
      } catch (error) {
        state.reviews = new Map(before.reviews);
        state.decisions = new Map(before.decisions);
        state.events = before.events;
        throw error;
      }
    }
  };
  const service = createRetentionGovernanceService({
    repository,
    clock: () => new Date("2026-07-02T12:00:00.000Z"),
    idFactory: () => "generated-" + (++sequence),
    verifyCurrentReview: async ({ tx }) => Boolean(tx) && options.currentReviewValid !== false,
    verifyEvaluation: async ({ principal, evaluation: result, input, tx }) => {
      if (!tx) throw new Error("evaluation verification must use the active tenant transaction");
      if (!result) return false;
      return {
        verified: true,
        evaluation: structuredClone(result),
        record: {
          tenantId: principal.tenantId,
          recordId: result.recordId,
          recordClass: options.recordClass ?? "enquiry_contact",
          purpose: "contractor_enquiry_follow_up",
          version: 4
        },
        policy: { policyId: result.policyId, version: result.policyVersion, digest: options.policyDigest === undefined ? "a".repeat(64) : options.policyDigest, status: "approved", recordClass: options.recordClass ?? "enquiry_contact", purpose: "contractor_enquiry_follow_up", approvalEvidenceRef: result.approval?.approvalEvidenceRef },
        recordClassApproved: options.recordClassApproved ?? true,
        legalHoldVerified: options.legalHoldVerified ?? true,
        restrictionVerified: options.restrictionVerified ?? true,
        evaluationId: "evaluation-1",
        evaluatorVersion: "retention-evaluator/1",
        evaluatedAt: "2026-07-02T12:00:00.000Z",
        holdEvidenceRef: options.holdEvidenceRef === undefined ? "governance://holds/check/1" : options.holdEvidenceRef,
        restrictionEvidenceRef: options.restrictionEvidenceRef === undefined ? "governance://restrictions/check/1" : options.restrictionEvidenceRef
      };
    }
  });
  return { service, state };
}

function candidateInput(overrides = {}) {
  return {
    evaluation,
    recordClass: "enquiry_contact",
    purpose: "contractor_enquiry_follow_up",
    sourceRecordVersion: 4,
    policyDigest: "a".repeat(64),
    evaluationId: "evaluation-1",
    evaluatorVersion: "retention-evaluator/1",
    evaluatedAt: "2026-07-02T12:00:00.000Z",
    holdEvidenceRef: "governance://holds/check/1",
    restrictionEvidenceRef: "governance://restrictions/check/1",
    legalHoldVerified: true,
    restrictionVerified: true,
    ...overrides
  };
}

async function createPending(service) {
  return service.createReview(proposer, candidateInput());
}

test("creates only an opaque pending review from an eligible non-destructive evaluation", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  assert.equal(review.status, "pending_review");
  assert.equal(review.tenantId, "tenant-a");
  assert.equal(review.recordRef, "opaque-record-001");
  assert.equal("destructiveActionAuthorised" in review, false);
  assert.equal("delete" in review, false);
  assert.equal(state.events[0].eventType, "retention.review_created");
  assert.equal(state.events.length, 1);
});



test("transaction failure rolls back candidate and event together", async () => {
  const { service, state } = fixture({ failAppendEvent: true });
  await assert.rejects(createPending(service), /simulated event-store failure/);
  assert.equal(state.reviews.size, 0);
  assert.equal(state.events.length, 0);
});

test("decision event failure rolls back the terminal decision and decision index", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  const failing = createRetentionGovernanceService({
    repository: {
      withTenantTransaction: async (principal, work) => {
        const before = {
          reviews: structuredClone([...state.reviews.entries()]),
          decisions: structuredClone([...state.decisions.entries()]),
          events: structuredClone(state.events)
        };
        const tx = {
          async insertRetentionReview() {},
          async getRetentionReviewForUpdate(id) {
            const value = state.reviews.get(principal.tenantId + ":" + id);
            return value ? structuredClone(value) : null;
          },
          async resolveRetentionReview(id, version, changes) {
            const key = principal.tenantId + ":" + id;
            const current = state.reviews.get(key);
            if (!current || current.version !== version) return false;
            state.reviews.set(key, { ...current, ...structuredClone(changes) });
            state.decisions.set(principal.tenantId + ":" + changes.decision.decisionId, structuredClone(changes.decision));
            return true;
          },
          async findRetentionDecisionById(id) {
            const value = state.decisions.get(principal.tenantId + ":" + id);
            return value ? structuredClone(value) : null;
          },
          async appendRetentionEvent() { throw new Error("simulated event-store failure"); }
        };
        try { return await work(tx); }
        catch (error) {
          state.reviews = new Map(before.reviews);
          state.decisions = new Map(before.decisions);
          state.events = before.events;
          throw error;
        }
      }
    },
    clock: () => new Date("2026-07-02T12:00:00.000Z"),
    idFactory: () => "failure-id",
    verifyEvaluation: async () => true,
    verifyCurrentReview: async () => true
  });
  await assert.rejects(failing.decide(reviewer, {
    reviewId: review.reviewId, decisionId: "decision-rollback", decision: "approve",
    expectedVersion: 1, rationale: "Reviewed.", evidenceRefs: ["governance://evidence/rollback"]
  }), /simulated event-store failure/);
  assert.equal(state.reviews.get("tenant-a:" + review.reviewId).status, "pending_review");
  assert.equal(state.decisions.has("tenant-a:decision-rollback"), false);
  assert.equal(state.events.length, 1);
});

test("requires an adapter-supplied verifier and rejects unverified evaluator output", async () => {
  const tx = {
    insertRetentionReview: async () => {},
    getRetentionReviewForUpdate: async () => null,
    resolveRetentionReview: async () => false,
    findRetentionDecisionById: async () => null,
    appendRetentionEvent: async () => {}
  };
  const repository = { withTenantTransaction: async (_principal, work) => work(tx) };
  assert.throws(() => createRetentionGovernanceService({
    repository, idFactory: () => "id"
  }), /verifyEvaluation is required/);
  let verified = false;
  const service = createRetentionGovernanceService({
    repository,
    idFactory: () => "id",
    verifyEvaluation: async () => { verified = true; return false; },
    verifyCurrentReview: async () => true
  });
  await assert.rejects(service.createReview(proposer, candidateInput()),
    { code: "RETENTION_EVALUATION_UNVERIFIED" });
  assert.equal(verified, true);
});

test("rejects blocked, not-due, or destructive-authorised evaluator results", async () => {
  const { service } = fixture();
  for (const status of ["blocked", "not_due"]) {
    await assert.rejects(service.createReview(proposer, candidateInput({
      evaluation: { ...evaluation, status }
    })), { code: "RETENTION_EVALUATION_NOT_ELIGIBLE" });
  }
  await assert.rejects(service.createReview(proposer, candidateInput({
    evaluation: { ...evaluation, destructiveActionAuthorised: true }
  })), { code: "RETENTION_EVALUATION_NOT_ELIGIBLE" });
});

test("requires verified hold and restriction evidence and a policy digest", async () => {
  const missingHold = fixture({ holdEvidenceRef: null }).service;
  const badDigest = fixture({ policyDigest: "not-a-digest" }).service;
  const unverifiedHold = fixture({ legalHoldVerified: false }).service;
  const unverifiedRestriction = fixture({ restrictionVerified: false }).service;
  await assert.rejects(unverifiedHold.createReview(proposer, candidateInput()),
    { code: "RETENTION_EVIDENCE_UNVERIFIED" });
  await assert.rejects(unverifiedRestriction.createReview(proposer, candidateInput()),
    { code: "RETENTION_EVIDENCE_UNVERIFIED" });
  await assert.rejects(missingHold.createReview(proposer, candidateInput()),
    { code: "VALIDATION_ERROR" });
  await assert.rejects(badDigest.createReview(proposer, candidateInput()),
    { code: "VALIDATION_ERROR" });
});


test("rejects unknown record classes unless the trusted taxonomy attests approval", async () => {
  const { service } = fixture();
  const reviewService = createRetentionGovernanceService({
    repository: {
      withTenantTransaction: async (_principal, work) => work({
        insertRetentionReview: async () => {},
        getRetentionReviewForUpdate: async () => null,
        resolveRetentionReview: async () => false,
        findRetentionDecisionById: async () => null,
        appendRetentionEvent: async () => {}
      })
    },
    idFactory: () => "unapproved-class",
    verifyCurrentReview: async () => true,
    verifyEvaluation: async ({ principal }) => ({
      verified: true,
      evaluation: structuredClone(evaluation),
      record: {
        tenantId: principal.tenantId, recordId: evaluation.recordId,
        recordClass: "unknown_record_class", purpose: "contractor_enquiry_follow_up", version: 4
      },
      policy: { policyId: evaluation.policyId, version: evaluation.policyVersion, digest: "a".repeat(64), status: "approved", recordClass: "unknown_record_class", purpose: "contractor_enquiry_follow_up", approvalEvidenceRef: evaluation.approval?.approvalEvidenceRef },
      recordClassApproved: false,
      legalHoldVerified: true,
      restrictionVerified: true,
      evaluationId: "evaluation-1",
      evaluatorVersion: "retention-evaluator/1",
      evaluatedAt: "2026-07-02T12:00:00.000Z",
      holdEvidenceRef: "governance://holds/check/1",
      restrictionEvidenceRef: "governance://restrictions/check/1"
    })
  });
  await assert.rejects(reviewService.createReview(proposer, candidateInput()),
    { code: "RETENTION_CLASS_UNAPPROVED" });
});

test("rejects protected immutable record classes", async () => {
  const { service } = fixture({ recordClass: "payment_ledger" });
  await assert.rejects(service.createReview(proposer, candidateInput()),
    { code: "RETENTION_CLASS_PROTECTED" });
});

test("requires a human tenant principal and blocks cross-tenant candidates", async () => {
  const { service } = fixture();
  await assert.rejects(service.createReview({ ...proposer, actorType: "agent" }, candidateInput()),
    { code: "AUTHENTICATION_REQUIRED" });
  await assert.rejects(service.createReview(proposer, candidateInput({
    evaluation: { ...evaluation, tenantId: "tenant-b" }
  })), { code: "TENANT_SCOPE_MISMATCH" });
});

test("independent reviewer approval permits only the next governed stage", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  const decision = await service.decide(reviewer, {
    reviewId: review.reviewId,
    decisionId: "decision-1",
    decision: "approve",
    expectedVersion: 1,
    rationale: "Evidence reviewed; candidate may proceed to separately authorised assessment.",
    evidenceRefs: ["governance://review/evidence/1"]
  });
  assert.equal(decision.status, "approved_for_next_stage");
  assert.equal(state.reviews.get("tenant-a:" + review.reviewId).status, "approved_for_next_stage");
  assert.equal(state.events.at(-1).eventType, "retention.review_decided");
  assert.equal("delete" in decision, false);
  assert.equal("destructiveActionAuthorised" in decision, false);
});

test("independent reviewer may reject without enabling a destructive action", async () => {
  const { service } = fixture();
  const review = await createPending(service);
  const decision = await service.decide(reviewer, {
    reviewId: review.reviewId,
    decisionId: "decision-reject",
    decision: "reject",
    expectedVersion: 1,
    rationale: "Insufficient evidence.",
    evidenceRefs: ["governance://review/evidence/2"]
  });
  assert.equal(decision.status, "rejected");
});

test("rejects self-review and reviewers without an authorised role", async () => {
  const { service } = fixture();
  const review = await createPending(service);
  await assert.rejects(service.decide(proposer, {
    reviewId: review.reviewId, decisionId: "self", decision: "approve",
    expectedVersion: 1, rationale: "self", evidenceRefs: ["evidence://1"]
  }), { code: "FORBIDDEN" });
  await assert.rejects(service.decide({ ...reviewer, userId: proposer.userId, role: "administrator" }, {
    reviewId: review.reviewId, decisionId: "self-2", decision: "approve",
    expectedVersion: 1, rationale: "self", evidenceRefs: ["evidence://1"]
  }), { code: "RETENTION_SELF_REVIEW_REJECTED" });
});

test("exact decision retry is idempotent and does not append a second event", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  const input = {
    reviewId: review.reviewId, decisionId: "decision-retry", decision: "approve",
    expectedVersion: 1, rationale: "Reviewed.", evidenceRefs: ["governance://evidence/3"]
  };
  const first = await service.decide(reviewer, input);
  const count = state.events.length;
  const second = await service.decide(reviewer, input);
  assert.deepEqual(second, first);
  assert.equal(state.events.length, count);
});

test("decision identifiers are isolated by tenant and do not disclose another tenant's decision", async () => {
  const { service, state } = fixture();
  const reviewA = await createPending(service);
  await service.decide(reviewer, {
    reviewId: reviewA.reviewId, decisionId: "tenant-local-decision",
    decision: "approve", expectedVersion: 1, rationale: "Tenant A review.",
    evidenceRefs: ["governance://evidence/tenant-a"]
  });

  const proposerB = { ...proposer, tenantId: "tenant-b" };
  const reviewerB = { ...reviewer, tenantId: "tenant-b" };
  const reviewB = await service.createReview(proposerB, candidateInput({
    evaluation: { ...evaluation, tenantId: "tenant-b" }
  }));
  const decisionB = await service.decide(reviewerB, {
    reviewId: reviewB.reviewId, decisionId: "tenant-local-decision",
    decision: "reject", expectedVersion: 1, rationale: "Tenant B review.",
    evidenceRefs: ["governance://evidence/tenant-b"]
  });

  assert.equal(decisionB.tenantId, "tenant-b");
  assert.equal(decisionB.reviewId, reviewB.reviewId);
  assert.equal(decisionB.status, "rejected");
  assert.equal(state.decisions.size, 2);
});

test("decision ID reuse with altered content is rejected", async () => {
  const { service } = fixture();
  const review = await createPending(service);
  const input = {
    reviewId: review.reviewId, decisionId: "decision-reuse", decision: "approve",
    expectedVersion: 1, rationale: "Reviewed.", evidenceRefs: ["governance://evidence/4"]
  };
  await service.decide(reviewer, input);
  await assert.rejects(service.decide(reviewer, { ...input, rationale: "Altered." }),
    { code: "IDEMPOTENCY_KEY_REUSE" });
});

test("decision retry binds the original expected review version", async () => {
  const { service } = fixture();
  const review = await createPending(service);
  const input = {
    reviewId: review.reviewId, decisionId: "decision-version-reuse", decision: "approve",
    expectedVersion: 1, rationale: "Reviewed.", evidenceRefs: ["governance://evidence/version"]
  };
  await service.decide(reviewer, input);
  await assert.rejects(service.decide(reviewer, { ...input, expectedVersion: 2 }),
    { code: "IDEMPOTENCY_KEY_REUSE" });
});

test("decision retry rejects a stored outcome inconsistent with its decision", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  const input = {
    reviewId: review.reviewId, decisionId: "decision-outcome-reuse", decision: "approve",
    expectedVersion: 1, rationale: "Reviewed.", evidenceRefs: ["governance://evidence/outcome"]
  };
  await service.decide(reviewer, input);
  const stored = state.decisions.get("tenant-a:decision-outcome-reuse");
  state.decisions.set("tenant-a:decision-outcome-reuse", { ...stored, status: "rejected" });
  await assert.rejects(service.decide(reviewer, input),
    { code: "IDEMPOTENCY_KEY_REUSE" });
});


test("rejects a decision when the authoritative source, policy or hold snapshot has changed", async () => {
  const { service, state } = fixture();
  const review = await createPending(service);
  const staleService = createRetentionGovernanceService({
    repository: {
      withTenantTransaction: async (principal, work) => {
        const tx = {
          insertRetentionReview: async () => {},
          getRetentionReviewForUpdate: async id => {
            const value = state.reviews.get(principal.tenantId + ":" + id);
            return value ? structuredClone(value) : null;
          },
          resolveRetentionReview: async () => { throw new Error("must not resolve stale review"); },
          findRetentionDecisionById: async id => state.decisions.get(principal.tenantId + ":" + id) ?? null,
          appendRetentionEvent: async () => { throw new Error("must not append stale event"); }
        };
        return work(tx);
      }
    },
    idFactory: () => "stale-id",
    verifyEvaluation: async () => true,
    verifyCurrentReview: async () => false
  });
  await assert.rejects(staleService.decide(reviewer, {
    reviewId: review.reviewId, decisionId: "decision-stale-source", decision: "approve",
    expectedVersion: 1, rationale: "Attempted after source changed.", evidenceRefs: ["governance://evidence/stale"]
  }), { code: "RETENTION_REVIEW_STALE" });
  assert.equal(state.reviews.get("tenant-a:" + review.reviewId).status, "pending_review");
});

test("stale versions and new decisions after terminal resolution fail closed", async () => {
  const { service } = fixture();
  const review = await createPending(service);
  const input = {
    reviewId: review.reviewId, decisionId: "decision-terminal", decision: "reject",
    expectedVersion: 1, rationale: "Rejected.", evidenceRefs: ["governance://evidence/5"]
  };
  await service.decide(reviewer, input);
  await assert.rejects(service.decide(reviewer, {
    ...input, decisionId: "decision-stale", expectedVersion: 1
  }), { code: "RETENTION_REVIEW_ALREADY_DECIDED" });
});
