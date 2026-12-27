import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  calculateMetricLifecycleHistoryEventDigest,
  validateMetricLifecyclePolicyHistory
} from "./moat-lifecycle-history.mjs";
import { validateMetricLifecyclePolicyProposal, validateMetricLifecyclePolicyReview } from "./moat-lifecycle-policy.mjs";

function rawProposal() {
  return {
    proposalId: "proposal-history-1", policyId: "policy-history-v1", version: 1,
    tenantId: "tenant-1", metricId: "lead-created", calculationVersion: "count-v1",
    sourceSystem: "fixture-crm", contractId: "crm-events", contractVersion: "2.0.0",
    proposerUserId: "owner-1", proposedAt: "2026-12-27T12:00:00Z",
    rationale: "Test policy history.",
    deletionRules: {
      customer_requested_removal: "block_measurement", privacy_erasure: "privacy_review_required",
      duplicate_cleanup: "exclude_record", invalid_record: "exclude_record",
      retention_expiry: "block_measurement", source_correction: "block_measurement",
      unknown: "block_measurement"
    },
    deletionRationales: {
      customer_requested_removal: "Block pending classification.",
      privacy_erasure: "Separate privacy authority required.",
      duplicate_cleanup: "Duplicate cleanup is metric-specific.",
      invalid_record: "Invalid records require source semantics.",
      retention_expiry: "Retention requires review.",
      source_correction: "Correction requires restatement review.",
      unknown: "Unknown reasons block measurement."
    },
    mergeRule: {
      unitOfAnalysis: "source_record", treatment: "preserve_source_records",
      unresolvedTargetAction: "block_measurement", rationale: "Preserve source record grain."
    }
  };
}

function evidence() {
  return [{
    ref: "evidence://tenant-1/crm/contract",
    evidenceType: "source_documentation", capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "fixture-crm", sourceOwner: "tenant-1", rightsBasis: "tenant_provided",
    permittedPurpose: "Review metric lifecycle policy semantics.", retentionClass: "source_controlled",
    integrity: { algorithm: "sha256", digest: "a".repeat(64) },
    limitation: "Synthetic fixture only."
  }];
}

function makeEvent(fields) {
  const event = {
    eventId: fields.eventId, sequence: fields.sequence, eventType: fields.eventType,
    tenantId: fields.tenantId, policyId: fields.policyId, proposalId: fields.proposalId,
    proposalDigest: fields.proposalDigest, actorUserId: fields.actorUserId,
    occurredAt: fields.occurredAt, rationale: fields.rationale,
    decision: fields.decision ?? null, reviewDigest: fields.reviewDigest ?? null,
    previousEventDigest: fields.previousEventDigest ?? null, eventDigest: ""
  };
  event.eventDigest = calculateMetricLifecycleHistoryEventDigest(event);
  return event;
}

function historyFixture(decision = "approve", revoke = false) {
  const proposal = validateMetricLifecyclePolicyProposal(rawProposal());
  const review = validateMetricLifecyclePolicyReview({
    proposal, proposalDigest: proposal.proposalDigest, reviewerUserId: "reviewer-2",
    decision, rationale: "Independent source-semantics review.",
    evidence: decision === "approve" ? evidence() : [],
    decidedAt: "2026-12-27T13:00:00Z"
  });
  const submitted = makeEvent({
    eventId: "event-1", sequence: 1, eventType: "proposal_submitted",
    tenantId: proposal.tenantId, policyId: proposal.policyId, proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest, actorUserId: proposal.proposerUserId,
    occurredAt: proposal.proposedAt, rationale: "Proposal submitted."
  });
  const reviewed = makeEvent({
    eventId: "event-2", sequence: 2, eventType: "review_decided",
    tenantId: proposal.tenantId, policyId: proposal.policyId, proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest, actorUserId: review.reviewerUserId,
    occurredAt: review.decidedAt, rationale: "Review decision recorded.",
    decision: review.decision, reviewDigest: (awaitlessDigest(review)), previousEventDigest: submitted.eventDigest
  });
  const events = [submitted, reviewed];
  if (revoke) {
    events.push(makeEvent({
      eventId: "event-3", sequence: 3, eventType: "policy_revoked",
      tenantId: proposal.tenantId, policyId: proposal.policyId, proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest, actorUserId: "security-3",
      occurredAt: "2026-12-27T14:00:00Z", rationale: "Revoked after source-contract change.",
      previousEventDigest: reviewed.eventDigest
    }));
  }
  return { proposal, review, events };
}

function awaitlessDigest(review) {
  return createHash("sha256").update(JSON.stringify(review), "utf8").digest("hex");
}

test("validates a pending proposal submission as a one-event hash chain", () => {
  const proposal = validateMetricLifecyclePolicyProposal(rawProposal());
  const events = [makeEvent({
    eventId: "event-1", sequence: 1, eventType: "proposal_submitted",
    tenantId: proposal.tenantId, policyId: proposal.policyId, proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest, actorUserId: proposal.proposerUserId,
    occurredAt: proposal.proposedAt, rationale: "Proposal submitted."
  })];
  const result = validateMetricLifecyclePolicyHistory({ proposal: rawProposal(), events });
  assert.equal(result.status, "pending_review");
  assert.equal(result.eventCount, 1);
});

test("validates approval and a separately authorised revocation event", () => {
  const fixture = historyFixture("approve", true);
  const result = validateMetricLifecyclePolicyHistory(fixture);
  assert.equal(result.status, "revoked");
  assert.equal(result.eventCount, 3);
  assert.equal(result.headDigest, fixture.events[2].eventDigest);
});

test("validates a rejection without making the policy active", () => {
  const fixture = historyFixture("reject", false);
  const result = validateMetricLifecyclePolicyHistory(fixture);
  assert.equal(result.status, "rejected");
});

test("rejects altered event content and broken hash links", () => {
  const fixture = historyFixture("approve", false);
  const altered = fixture.events.map(event => ({ ...event }));
  altered[1].rationale = "Changed after signing.";
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: altered }), {
    code: "MOAT_LIFECYCLE_HISTORY_DIGEST_MISMATCH"
  });
  const brokenLink = fixture.events.map(event => ({ ...event }));
  brokenLink[1].previousEventDigest = "f".repeat(64);
  brokenLink[1].eventDigest = calculateMetricLifecycleHistoryEventDigest(brokenLink[1]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: brokenLink }), {
    code: "MOAT_LIFECYCLE_HISTORY_CHAIN_INVALID"
  });
});

test("rejects revocation after rejection and a revoker who is the reviewer", () => {
  const rejected = historyFixture("reject", true);
  assert.throws(() => validateMetricLifecyclePolicyHistory(rejected), {
    code: "MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID"
  });
  const approved = historyFixture("approve", true);
  const events = approved.events.map(event => ({ ...event }));
  events[2].actorUserId = "reviewer-2";
  events[2].eventDigest = calculateMetricLifecycleHistoryEventDigest(events[2]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...approved, events }), {
    code: "MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID"
  });
});

test("rejects impossible calendar timestamps and sub-millisecond history precision", () => {
  const fixture = historyFixture("approve", false);
  const impossible = fixture.events.map(event => ({ ...event }));
  impossible[0].occurredAt = "2026-02-31T12:00:00.000Z";
  impossible[0].eventDigest = calculateMetricLifecycleHistoryEventDigest(impossible[0]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: impossible }), {
    code: "MOAT_LIFECYCLE_HISTORY_INVALID"
  });
  const overPrecise = fixture.events.map(event => ({ ...event }));
  overPrecise[0].occurredAt = "2026-12-27T12:00:00.0001Z";
  overPrecise[0].eventDigest = calculateMetricLifecycleHistoryEventDigest(overPrecise[0]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: overPrecise }), {
    code: "MOAT_LIFECYCLE_HISTORY_INVALID"
  });
});

test("rejects gaps, duplicate event identifiers and unlinked review records", () => {
  const fixture = historyFixture("approve", false);
  const gap = fixture.events.map(event => ({ ...event }));
  gap[1].sequence = 3;
  gap[1].eventDigest = calculateMetricLifecycleHistoryEventDigest(gap[1]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: gap }), {
    code: "MOAT_LIFECYCLE_HISTORY_SEQUENCE_INVALID"
  });
  assert.throws(() => validateMetricLifecyclePolicyHistory({
    proposal: rawProposal(), review: fixture.review, events: [fixture.events[0]]
  }), { code: "MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID" });
  const duplicateIds = fixture.events.map(event => ({ ...event }));
  duplicateIds[1].eventId = duplicateIds[0].eventId;
  duplicateIds[1].eventDigest = calculateMetricLifecycleHistoryEventDigest(duplicateIds[1]);
  assert.throws(() => validateMetricLifecyclePolicyHistory({ ...fixture, events: duplicateIds }), {
    code: "MOAT_LIFECYCLE_HISTORY_SEQUENCE_INVALID"
  });
});
