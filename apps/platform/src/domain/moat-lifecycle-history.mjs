import { createHash } from "node:crypto";
import { DomainError } from "./enquiries.mjs";
import {
  validateMetricLifecyclePolicyProposal,
  validateMetricLifecyclePolicyReview
} from "./moat-lifecycle-policy.mjs";

const EVENT_KEYS = [
  "eventId", "sequence", "eventType", "tenantId", "policyId", "proposalId",
  "proposalDigest", "actorUserId", "occurredAt", "rationale", "decision",
  "reviewDigest", "previousEventDigest", "eventDigest"
];

function fail(code, message) {
  throw new DomainError(code, message, 400);
}

function text(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function timestamp(value, field) {
  const match = typeof value === "string"
    ? value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/)
    : null;
  if (!match) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", field + " must be a valid ISO 8601 timestamp with millisecond-or-coarser precision.");
  }
  const [, year, month, day, hour, minute, second, offset] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1 ||
      calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 ||
      Number(second) > 59 || (offset !== "Z" &&
        (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) ||
      !Number.isFinite(Date.parse(value))) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", field + " contains an invalid calendar date, clock time or UTC offset.");
  }
  return new Date(value).toISOString();
}

function exactKeys(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", "Every history event must be an object.");
  }
  const actual = Object.keys(value).sort();
  const expected = [...EVENT_KEYS].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", "History events must contain exactly the governed fields.");
  }
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function eventPayload(event) {
  return {
    eventId: event.eventId,
    sequence: event.sequence,
    eventType: event.eventType,
    tenantId: event.tenantId,
    policyId: event.policyId,
    proposalId: event.proposalId,
    proposalDigest: event.proposalDigest,
    actorUserId: event.actorUserId,
    occurredAt: timestamp(event.occurredAt, "occurredAt"),
    rationale: event.rationale,
    decision: event.decision,
    reviewDigest: event.reviewDigest,
    previousEventDigest: event.previousEventDigest
  };
}

/** Calculate the hash for a history event before setting its eventDigest. */
export function calculateMetricLifecycleHistoryEventDigest(event) {
  exactKeys(event);
  return sha256(JSON.stringify(eventPayload(event)));
}

/**
 * Validates a hash-chained, append-only decision history for one proposal.
 * This verifies structure and consistency only. It does not authenticate
 * actors, prove their authority, persist events, or make a policy executable.
 *
 * Supported history: proposal_submitted -> review_decided -> policy_revoked.
 * Supersession is intentionally excluded until replacement-policy lineage
 * can be verified as one linked history rather than a caller-supplied pointer.
 */
export function validateMetricLifecyclePolicyHistory({ proposal: rawProposal, review: rawReview = null, events } = {}) {
  if (!rawProposal || typeof rawProposal !== "object" || Array.isArray(rawProposal)) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", "A lifecycle policy proposal is required.");
  }
  // Revalidate the canonical proposal fields while excluding derived fields
  // (status and proposalDigest) added by the proposal validator itself.
  const proposal = validateMetricLifecyclePolicyProposal({
    proposalId: rawProposal.proposalId,
    policyId: rawProposal.policyId,
    version: rawProposal.version,
    tenantId: rawProposal.tenantId,
    metricId: rawProposal.metricId,
    calculationVersion: rawProposal.calculationVersion,
    sourceSystem: rawProposal.sourceSystem,
    contractId: rawProposal.contractId,
    contractVersion: rawProposal.contractVersion,
    proposerUserId: rawProposal.proposerUserId,
    proposedAt: rawProposal.proposedAt,
    rationale: rawProposal.rationale,
    deletionRules: rawProposal.deletionRules,
    deletionRationales: rawProposal.deletionRationales,
    mergeRule: rawProposal.mergeRule
  });
  if (!Array.isArray(events) || events.length < 1 || events.length > 3) {
    fail("MOAT_LIFECYCLE_HISTORY_INVALID", "A policy history must contain one to three ordered events.");
  }
  if (events.length > 1 && !rawReview) {
    fail("MOAT_LIFECYCLE_HISTORY_REVIEW_REQUIRED", "A review record is required to validate the review history event.");
  }

  let review = null;
  if (rawReview) {
    review = validateMetricLifecyclePolicyReview({
      proposal,
      proposalDigest: rawReview.proposalDigest,
      reviewerUserId: rawReview.reviewerUserId,
      decision: rawReview.decision,
      rationale: rawReview.rationale,
      evidence: rawReview.evidence,
      decidedAt: rawReview.decidedAt
    });
  }

  let previousDigest = null;
  let previousTime = -Infinity;
  let status = "pending_review";
  const seenEventIds = new Set();
  const verifiedEvents = [];

  for (let index = 0; index < events.length; index += 1) {
    const raw = events[index];
    exactKeys(raw);
    const event = {
      eventId: text(raw.eventId, "eventId", 128),
      sequence: raw.sequence,
      eventType: text(raw.eventType, "eventType", 40),
      tenantId: text(raw.tenantId, "tenantId", 128),
      policyId: text(raw.policyId, "policyId", 128),
      proposalId: text(raw.proposalId, "proposalId", 128),
      proposalDigest: text(raw.proposalDigest, "proposalDigest", 64),
      actorUserId: text(raw.actorUserId, "actorUserId", 128),
      occurredAt: timestamp(raw.occurredAt, "occurredAt"),
      rationale: text(raw.rationale, "rationale", 2000),
      decision: raw.decision,
      reviewDigest: raw.reviewDigest,
      previousEventDigest: raw.previousEventDigest,
      eventDigest: text(raw.eventDigest, "eventDigest", 64)
    };

    if (!Number.isSafeInteger(event.sequence) || event.sequence !== index + 1 ||
        seenEventIds.has(event.eventId)) {
      fail("MOAT_LIFECYCLE_HISTORY_SEQUENCE_INVALID", "History sequence numbers must be contiguous and event IDs unique.");
    }
    seenEventIds.add(event.eventId);
    if (event.tenantId !== proposal.tenantId || event.policyId !== proposal.policyId ||
        event.proposalId !== proposal.proposalId || event.proposalDigest !== proposal.proposalDigest) {
      fail("MOAT_LIFECYCLE_HISTORY_SCOPE_MISMATCH", "Every history event must remain bound to the exact proposal scope and digest.");
    }
    if (event.previousEventDigest !== previousDigest) {
      fail("MOAT_LIFECYCLE_HISTORY_CHAIN_INVALID", "The history event does not link to the preceding event digest.");
    }
    const eventTime = Date.parse(event.occurredAt);
    if (eventTime < previousTime) {
      fail("MOAT_LIFECYCLE_HISTORY_TIME_INVALID", "History event times must be monotonic.");
    }

    if (index === 0) {
      if (event.eventType !== "proposal_submitted" || event.actorUserId !== proposal.proposerUserId ||
          event.occurredAt !== proposal.proposedAt || event.decision !== null || event.reviewDigest !== null) {
        fail("MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID", "The first event must record submission by the proposal author at the proposal timestamp.");
      }
    } else if (index === 1) {
      if (event.eventType !== "review_decided" || !review ||
          event.actorUserId !== review.reviewerUserId || event.occurredAt !== review.decidedAt ||
          event.decision !== review.decision || event.reviewDigest !== sha256(JSON.stringify(review)) ||
          event.actorUserId === proposal.proposerUserId) {
        fail("MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID", "The second event must bind the independently reviewed decision record.");
      }
      status = review.status;
    } else {
      if (event.eventType !== "policy_revoked" || status !== "approved" ||
          event.decision !== null || event.reviewDigest !== null ||
          event.actorUserId === proposal.proposerUserId || event.actorUserId === review.reviewerUserId) {
        fail("MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID", "Revocation requires an approved policy and a distinct revocation actor.");
      }
      status = "revoked";
    }

    const calculatedDigest = calculateMetricLifecycleHistoryEventDigest(event);
    if (event.eventDigest !== calculatedDigest) {
      fail("MOAT_LIFECYCLE_HISTORY_DIGEST_MISMATCH", "A history event digest does not match its canonical contents.");
    }
    previousDigest = event.eventDigest;
    previousTime = eventTime;
    verifiedEvents.push(Object.freeze(event));
  }

  if (events.length === 1 && rawReview) {
    fail("MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID", "A review record cannot exist without its corresponding review history event.");
  }
  if (events.length === 2 && status === "pending_review") {
    fail("MOAT_LIFECYCLE_HISTORY_TRANSITION_INVALID", "A review history event must resolve the proposal.");
  }
  return Object.freeze({
    tenantId: proposal.tenantId,
    policyId: proposal.policyId,
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    status,
    eventCount: verifiedEvents.length,
    headDigest: previousDigest,
    events: Object.freeze(verifiedEvents)
  });
}
