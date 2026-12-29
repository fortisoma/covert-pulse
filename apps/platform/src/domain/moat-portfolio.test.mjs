import test from "node:test";
import assert from "node:assert/strict";
import { createMoatPortfolioService } from "./moat-portfolio.mjs";
import { MOAT_REPLICATION_TESTS } from "./moat-assessments.mjs";

function fixture() {
  const records = new Map();
  const events = [];
  const proposals = [];
  const repository = {
    async withTenantTransaction(principal, work) {
      const tenantId = principal.tenantId;
      const tx = {
        async insertMoatAssessment(record) {
          assert.equal(record.tenantId, tenantId);
          if (records.has(record.id)) throw new Error("duplicate");
          records.set(record.id, structuredClone(record));
        },
        async getMoatAssessment(id) {
          const row = records.get(id);
          return row?.tenantId === tenantId ? structuredClone(row) : null;
        },
        async listMoatAssessments({ limit }) {
          return [...records.values()].filter(row => row.tenantId === tenantId)
            .slice(0, limit).map(row => structuredClone(row));
        },
        async updateMoatAssessment(id, expectedVersion, patch) {
          const row = records.get(id);
          if (!row || row.tenantId !== tenantId || row.version !== expectedVersion) return null;
          const updated = { ...row, ...structuredClone(patch) };
          records.set(id, updated);
          return structuredClone(updated);
        },
        async appendMoatEvent(event) {
          assert.equal(event.tenantId, tenantId);
          events.push(structuredClone(event));
        },
        async appendMaturityProposal(proposal) {
          assert.equal(proposal.tenantId, tenantId);
          proposals.push(structuredClone(proposal));
        },
        async getMaturityProposal(id) {
          const proposal = proposals.find(item => item.id === id);
          return proposal?.tenantId === tenantId ? structuredClone(proposal) : null;
        },
        async resolveMaturityProposal(id, expectedStatus, patch) {
          const index = proposals.findIndex(item => item.id === id && item.tenantId === tenantId);
          if (index < 0 || proposals[index].status !== expectedStatus) return null;
          proposals[index] = { ...proposals[index], ...structuredClone(patch) };
          return structuredClone(proposals[index]);
        }
      };
      return work(tx);
    }
  };
  let id = 0;
  const service = createMoatPortfolioService({
    repository,
    clock: () => new Date("2026-12-27T12:00:00.000Z"),
    idFactory: () => "moat-" + (++id)
  });
  return { service, records, events, proposals };
}

const ownerA = { userId: "user-a", tenantId: "tenant-a", role: "tenant_owner", actorType: "human" };
const managerA = { userId: "manager-a", tenantId: "tenant-a", role: "manager", actorType: "human" };
const readerA = { userId: "reader-a", tenantId: "tenant-a", role: "read_only", actorType: "human" };
const ownerB = { userId: "user-b", tenantId: "tenant-b", role: "tenant_owner", actorType: "human" };
const reviewerA = { userId: "reviewer-a", tenantId: "tenant-a", role: "administrator", actorType: "human" };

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


function replicationTests() {
  return Object.fromEntries(MOAT_REPLICATION_TESTS.map(key => [key, {
    status: "unknown",
    researchQuestion: "Can a competitor or substitute reproduce this dimension?",
    subject: "Competitors and substitutes not yet researched.",
    assessment: "Not yet assessed; research required.",
    uncertainty: "Unknown",
    evidence: [],
    nextAction: "Complete competitor and substitute research.",
    reviewerUserId: null
  }]));
}

function reviewEvidence() {
  return [{
    ref: "evidence://tenant-a/review/001",
    evidenceType: "pilot_metric",
    capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "tenant-crm",
    sourceOwner: "tenant-a",
    rightsBasis: "tenant_provided",
    permittedPurpose: "Review moat maturity evidence.",
    retentionClass: "source_controlled",
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    limitation: "Pilot sample."
  }];
}

function draft(overrides = {}) {
  return {
    scopeType: "platform_capability",
    scopeId: "enquiry-workflow",
    title: "Enquiry-to-outcome reliability",
    proposedAdvantage: "More reliable handling of contractor enquiries.",
    customerValue: "Fewer enquiries lost through missed next actions.",
    mechanism: "Tenant-scoped workflow and follow-up ownership.",
    domainIds: ["D10_EXECUTION_OPERATIONS", "D12_PRODUCT_SERVICE"],
    assets: ["Workflow history"],
    dependencies: ["Verified contractor workspace"],
    replicationTests: replicationTests(),
    evidencePlan: {
      required: ["Pilot response-time baseline", "Customer-confirmed outcome sample"],
      gaps: ["No verified pilot cohort yet."],
      collectorUserId: "user-a",
      targetReviewAt: "2027-01-15T12:00:00Z"
    },
    metricDefinitions: metricDefinitions(),
    economicHypothesis: "Improved conversion may increase collected revenue.",
    investment: "Engineering and pilot time.",
    risks: ["Insufficient baseline data"],
    verificationMethod: "Compare reconciled pilot data with baseline.",
    evidence: [],
    maturityRationale: "Initial hypothesis; not yet validated.",
    nextAction: "Validate with contractor discovery.",
    reviewAt: "2027-01-15T12:00:00Z",
    ...overrides
  };
}

test("rejects principals without an explicit human actor type and machine actors", async () => {
  const { service } = fixture();
  const { actorType, ...untyped } = ownerA;
  await assert.rejects(service.list(untyped), { code: "AUTHENTICATION_REQUIRED" });
  await assert.rejects(service.create({ ...ownerA, actorType: "agent" }, draft()), { code: "MOAT_HUMAN_ACTOR_REQUIRED" });
  await assert.rejects(service.reviewMaturityProposal({ ...reviewerA, actorType: "service" }, {
    proposalId: "proposal-1", decisionId: "review-1",
    decision: "approve", rationale: "Machine review."
  }), { code: "MOAT_HUMAN_ACTOR_REQUIRED" });
});

test("creates an assessment in the authenticated tenant with server-owned identity and initial state", async () => {
  const { service, events } = fixture();
  const created = await service.create(ownerA, draft({ ownerUserId: "attacker", tenantId: "tenant-b", maturityLevel: 8 }));
  assert.equal(created.tenantId, "tenant-a");
  assert.equal(created.ownerUserId, "user-a");
  assert.equal(created.maturityLevel, 0);
  assert.equal(created.lifecycleStage, "identify");
  assert.equal(created.version, 1);
  assert.equal(events[0].eventType, "moat.assessment_created");
});

test("tenant B cannot retrieve or list tenant A assessments", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  await assert.rejects(service.get(ownerB, created.id), { code: "NOT_FOUND" });
  assert.deepEqual(await service.list(ownerB), []);
});

test("read-only members can read but cannot create or change portfolio records", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  assert.equal((await service.get(readerA, created.id)).id, created.id);
  await assert.rejects(service.create(readerA, draft()), { code: "FORBIDDEN" });
  await assert.rejects(service.advanceLifecycle(readerA, {
    assessmentId: created.id, expectedVersion: 1, rationale: "Advance"
  }), { code: "FORBIDDEN" });
});

test("updates use optimistic concurrency and append a version event", async () => {
  const { service, events } = fixture();
  const created = await service.create(ownerA, draft());
  const updated = await service.update(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    changes: { title: "Improved enquiry-to-outcome reliability" }
  });
  assert.equal(updated.version, 2);
  assert.equal(events.at(-1).eventType, "moat.assessment_updated");
  await assert.rejects(service.update(ownerA, {
    assessmentId: created.id, expectedVersion: 1, changes: { title: "Stale edit" }
  }), { code: "VERSION_CONFLICT" });
});

test("lifecycle advances exactly one stage and never changes maturity", async () => {
  const { service, events } = fixture();
  const created = await service.create(ownerA, draft());
  const advanced = await service.advanceLifecycle(ownerA, {
    assessmentId: created.id, expectedVersion: 1, rationale: "Discovery confirmed a real problem."
  });
  assert.equal(advanced.lifecycleStage, "validate");
  assert.equal(advanced.maturityLevel, 0);
  assert.equal(events.at(-1).metadata.maturityLevelUnchanged, 0);
});

test("lifecycle rejects unvalidated evidence references", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  await assert.rejects(service.advanceLifecycle(ownerA, {
    assessmentId: created.id, expectedVersion: 1, rationale: "Advance.",
    evidence: [{ ref: "evidence://bad", evidenceType: "pilot", capturedAt: "last week" }]
  }), { code: "EVIDENCE_INTEGRITY_REQUIRED" });
});

test("lifecycle rejects stale versions", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  await service.advanceLifecycle(ownerA, {
    assessmentId: created.id, expectedVersion: 1, rationale: "Advance."
  });
  await assert.rejects(service.advanceLifecycle(ownerA, {
    assessmentId: created.id, expectedVersion: 1, rationale: "Stale advance."
  }), { code: "VERSION_CONFLICT" });
});

test("manager cannot submit a maturity proposal reserved for reviewers", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  await assert.rejects(service.proposeMaturity(managerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Initial evidence." }
  }), { code: "FORBIDDEN" });
});

test("maturity proposal is recorded as pending and does not promote the assessment", async () => {
  const { service, proposals, records, events } = fixture();
  const created = await service.create(ownerA, draft());
  const proposal = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery interviews support formal identification." }
  });
  assert.equal(proposal.status, "pending_review");
  assert.equal(proposal.proposedBy, ownerA.userId);
  assert.equal(proposals.length, 1);
  assert.equal(records.get(created.id).maturityLevel, 0);
  assert.equal(events.at(-1).eventType, "moat.maturity_proposed");
});

test("independent reviewer can approve a maturity proposal and promote exactly one level", async () => {
  const { service, proposals, records, events } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence supports identification." }
  });
  assert.equal(pending.assessmentVersion, 1);
  const result = await service.reviewMaturityProposal(reviewerA, {
    decisionId: "maturity-review-1",
    proposalId: pending.id,
    decision: "approve",
    rationale: "Independent review confirms the evidence supports this level.",
    evidence: reviewEvidence()
  });
  assert.equal(result.proposal.status, "approved");
  assert.equal(result.proposal.reviewedBy, reviewerA.userId);
  assert.equal(result.assessment.maturityLevel, 1);
  assert.equal(result.assessment.version, 2);
  assert.equal(events.at(-1).eventType, "moat.review_decided");
  assert.equal(proposals[0].status, "approved");
  assert.equal(records.get(created.id).maturityLevel, 1);
});

test("maturity proposal creator cannot approve their own proposal", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence." }
  });
  await assert.rejects(service.reviewMaturityProposal(ownerA, {
    decisionId: "maturity-review-2",
    proposalId: pending.id, decision: "approve",
    rationale: "Self approval.", evidence: reviewEvidence()
  }), { code: "MOAT_SELF_REVIEW_REJECTED" });
});

test("stale maturity proposals cannot promote a changed assessment", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence." }
  });
  await service.update(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    changes: { title: "Updated after proposal" }
  });
  await assert.rejects(service.reviewMaturityProposal(reviewerA, {
    decisionId: "maturity-review-3",
    proposalId: pending.id, decision: "approve",
    rationale: "Review stale proposal.", evidence: reviewEvidence()
  }), { code: "MATURITY_PROPOSAL_STALE" });
});

test("independent reviewer can reject a maturity proposal without changing maturity", async () => {
  const { service, records } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence." }
  });
  const result = await service.reviewMaturityProposal(reviewerA, {
    decisionId: "maturity-review-4",
    proposalId: pending.id, decision: "reject",
    rationale: "The evidence does not yet support the proposed level."
  });
  assert.equal(result.proposal.status, "rejected");
  assert.equal(result.assessment.maturityLevel, 0);
  assert.equal(records.get(created.id).version, 1);
});

test("a repeated maturity review with the same decision ID returns the original decision", async () => {
  const { service, events } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence." }
  });
  const request = {
    proposalId: pending.id, decisionId: "stable-review-001",
    decision: "approve", rationale: "Independent approval.",
    evidence: reviewEvidence()
  };
  const first = await service.reviewMaturityProposal(reviewerA, request);
  const retry = await service.reviewMaturityProposal(reviewerA, request);
  assert.equal(retry.proposal.reviewDecisionId, "stable-review-001");
  assert.equal(retry.assessment.version, first.assessment.version);
  assert.equal(events.filter(event => event.eventType === "moat.review_decided").length, 1);
  await assert.rejects(service.reviewMaturityProposal(reviewerA, {
    ...request, rationale: "Altered request."
  }), { code: "IDEMPOTENCY_KEY_REUSE" });
});

test("a maturity proposal can be reviewed only once", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, draft());
  const pending = await service.proposeMaturity(ownerA, {
    assessmentId: created.id, expectedVersion: 1,
    proposal: { proposedLevel: 1, evidence: [], rationale: "Discovery evidence." }
  });
  await service.reviewMaturityProposal(reviewerA, {
    decisionId: "maturity-review-5",
    proposalId: pending.id, decision: "reject", rationale: "Not yet demonstrated."
  });
  await assert.rejects(service.reviewMaturityProposal(reviewerA, {
    decisionId: "maturity-review-6",
    proposalId: pending.id, decision: "approve",
    rationale: "Try to change the outcome.", evidence: reviewEvidence()
  }), { code: "REVIEW_ALREADY_DECIDED" });
});

test("no-opportunity rationale requires an independent reviewer", async () => {
  const { service, events } = fixture();
  const record = await service.createNoMoatRationale(ownerA, {
    scopeType: "platform_capability", scopeId: "health-endpoint",
    rationale: "No credible moat opportunity.", reviewAt: "2027-01-15T12:00:00Z"
  });
  await assert.rejects(service.reviewNoMoatRationale(ownerA, {
    reviewDecisionId: "no-moat-review-self",
    decisionId: record.id, decision: "approve", rationale: "Self review."
  }), { code: "MOAT_SELF_REVIEW_REJECTED" });
  const reviewed = await service.reviewNoMoatRationale(reviewerA, {
    reviewDecisionId: "no-moat-review-approved",
    decisionId: record.id, decision: "approve",
    rationale: "The rationale is appropriately scoped and supported."
  });
  assert.equal(reviewed.status, "approved");
  assert.equal(reviewed.reviewedBy, reviewerA.userId);
  assert.equal(events.at(-1).eventType, "moat.review_decided");
});

test("a repeated no-opportunity review with the same decision ID returns the original decision", async () => {
  const { service, events } = fixture();
  const record = await service.createNoMoatRationale(ownerA, {
    scopeType: "platform_capability", scopeId: "health-endpoint",
    rationale: "No credible moat opportunity.", reviewAt: "2027-01-15T12:00:00Z"
  });
  const request = {
    decisionId: record.id, reviewDecisionId: "stable-no-moat-review-001",
    decision: "approve", rationale: "Independent review confirms scope."
  };
  const first = await service.reviewNoMoatRationale(reviewerA, request);
  const retry = await service.reviewNoMoatRationale(reviewerA, request);
  assert.equal(retry.reviewDecisionId, first.reviewDecisionId);
  assert.equal(events.filter(event => event.eventType === "moat.review_decided").length, 1);
  await assert.rejects(service.reviewNoMoatRationale(reviewerA, {
    ...request, rationale: "Altered request."
  }), { code: "IDEMPOTENCY_KEY_REUSE" });
});

test("records explicit no-opportunity rationale without pretending a moat exists", async () => {
  const { service, events } = fixture();
  const record = await service.createNoMoatRationale(ownerA, {
    scopeType: "platform_capability",
    scopeId: "health-endpoint",
    rationale: "No credible customer-value or defensibility mechanism applies to this utility endpoint.",
    reviewAt: "2027-01-15T12:00:00Z"
  });
  assert.equal(record.disposition, "no_credible_moat_opportunity");
  assert.equal(record.recordedBy, ownerA.userId);
  assert.equal(record.status, "pending_review");
  assert.equal(record.reviewAt, "2027-01-15T12:00:00.000Z");
  assert.equal(events[0].eventType, "moat.no_opportunity_proposed");
});

test("no-opportunity decisions cannot be edited in place", async () => {
  const { service } = fixture();
  const record = await service.createNoMoatRationale(ownerA, {
    scopeType: "platform_capability", scopeId: "health-endpoint",
    rationale: "No moat opportunity.", reviewAt: "2027-01-15T12:00:00Z"
  });
  await assert.rejects(service.update(ownerA, {
    assessmentId: record.id, expectedVersion: 1, changes: { rationale: "Changed" }
  }), { code: "IMMUTABLE_DISPOSITION" });
});

test("rejects malformed no-opportunity review timestamps", async () => {
  const { service } = fixture();
  await assert.rejects(service.createNoMoatRationale(ownerA, {
    scopeType: "platform_capability", scopeId: "health-endpoint",
    rationale: "No opportunity.", reviewAt: "tomorrow"
  }), { code: "VALIDATION_ERROR" });
});
