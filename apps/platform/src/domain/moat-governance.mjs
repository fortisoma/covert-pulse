import { DomainError } from "./enquiries.mjs";
import { validateGovernedEvidenceReferences } from "./moat-measurements.mjs";
import { MOAT_LIFECYCLE_STAGES } from "./moat-assessments.mjs";

const EVENT_TYPES = Object.freeze([
  "moat.assessment_created",
  "moat.no_opportunity_proposed",
  "moat.assessment_updated",
  "moat.lifecycle_advanced",
  "moat.maturity_proposed",
  "moat.review_decided"
]);

function requiredText(value, field, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function isoDateTime(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) ||
      Number.isNaN(Date.parse(value))) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with an explicit timezone.");
  }
  return new Date(value).toISOString();
}

function integer(value, field, min = 1) {
  if (!Number.isInteger(value) || value < min) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an integer greater than or equal to " + min + ".");
  }
  return value;
}

function metadataObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("VALIDATION_ERROR", "event.metadata must be an object.");
  }
  return value;
}

export function validateMoatEvent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", "A moat event is required.");
  }
  const eventType = requiredText(input.eventType, "eventType", 100);
  if (!EVENT_TYPES.includes(eventType)) {
    throw new DomainError("MOAT_EVENT_TYPE_INVALID", "The moat event type is not recognised.");
  }
  const metadata = metadataObject(input.metadata);
  const common = {
    id: requiredText(input.id, "event.id", 128),
    tenantId: requiredText(input.tenantId, "event.tenantId", 128),
    assessmentId: requiredText(input.assessmentId, "event.assessmentId", 128),
    actorUserId: requiredText(input.actorUserId, "event.actorUserId", 128),
    eventType,
    occurredAt: isoDateTime(input.occurredAt, "event.occurredAt")
  };
  let cleanMetadata;
  if (eventType === "moat.assessment_created") {
    cleanMetadata = {
      version: integer(metadata.version, "metadata.version"),
      lifecycleStage: requiredText(metadata.lifecycleStage, "metadata.lifecycleStage", 80),
      maturityLevel: integer(metadata.maturityLevel, "metadata.maturityLevel", 0)
    };
    if (cleanMetadata.maturityLevel > 8 || !MOAT_LIFECYCLE_STAGES.includes(cleanMetadata.lifecycleStage)) {
      throw new DomainError("MOAT_EVENT_TRANSITION_INVALID", "Assessment creation must use a known lifecycle stage and maturity level 0 to 8.");
    }
  } else if (eventType === "moat.no_opportunity_proposed") {
    cleanMetadata = {
      scopeType: requiredText(metadata.scopeType, "metadata.scopeType", 80),
      scopeId: requiredText(metadata.scopeId, "metadata.scopeId", 128),
      version: integer(metadata.version, "metadata.version")
    };
  } else if (eventType === "moat.assessment_updated") {
    cleanMetadata = {
      fromVersion: integer(metadata.fromVersion, "metadata.fromVersion"),
      toVersion: integer(metadata.toVersion, "metadata.toVersion")
    };
    if (cleanMetadata.toVersion !== cleanMetadata.fromVersion + 1) {
      throw new DomainError("MOAT_EVENT_TRANSITION_INVALID", "Assessment update events must advance exactly one version.");
    }
  } else if (eventType === "moat.lifecycle_advanced") {
    cleanMetadata = {
      from: requiredText(metadata.from, "metadata.from", 80),
      to: requiredText(metadata.to, "metadata.to", 80),
      rationale: requiredText(metadata.rationale, "metadata.rationale", 2000),
      evidence: validateGovernedEvidenceReferences(metadata.evidence ?? [], "event.metadata.evidence"),
      maturityLevelUnchanged: integer(metadata.maturityLevelUnchanged, "metadata.maturityLevelUnchanged", 0)
    };
    const fromIndex = MOAT_LIFECYCLE_STAGES.indexOf(cleanMetadata.from);
    if (fromIndex < 0 || MOAT_LIFECYCLE_STAGES[fromIndex + 1] !== cleanMetadata.to) {
      throw new DomainError("MOAT_EVENT_TRANSITION_INVALID", "Lifecycle events must advance exactly one known stage.");
    }
  } else if (eventType === "moat.maturity_proposed") {
    cleanMetadata = {
      proposalId: requiredText(metadata.proposalId, "metadata.proposalId", 128),
      fromLevel: integer(metadata.fromLevel, "metadata.fromLevel", 0),
      proposedLevel: integer(metadata.proposedLevel, "metadata.proposedLevel", 1),
      status: requiredText(metadata.status, "metadata.status", 40)
    };
    if (cleanMetadata.fromLevel > 7 || cleanMetadata.proposedLevel > 8 || cleanMetadata.proposedLevel !== cleanMetadata.fromLevel + 1 || cleanMetadata.status !== "pending_review") {
      throw new DomainError("MOAT_EVENT_TRANSITION_INVALID", "Maturity proposal events must describe a one-level pending proposal.");
    }
  } else {
    cleanMetadata = {
      subjectType: requiredText(metadata.subjectType, "metadata.subjectType", 40),
      subjectId: requiredText(metadata.subjectId, "metadata.subjectId", 128),
      decision: requiredText(metadata.decision, "metadata.decision", 20),
      proposerUserId: requiredText(metadata.proposerUserId, "metadata.proposerUserId", 128),
      reviewerUserId: requiredText(metadata.reviewerUserId, "metadata.reviewerUserId", 128),
      rationale: requiredText(metadata.rationale, "metadata.rationale", 2000),
      evidence: validateGovernedEvidenceReferences(metadata.evidence ?? [], "event.metadata.evidence")
    };
    if (!["maturity", "no_opportunity"].includes(cleanMetadata.subjectType) ||
        !["approve", "reject"].includes(cleanMetadata.decision) ||
        cleanMetadata.proposerUserId === cleanMetadata.reviewerUserId ||
        common.actorUserId !== cleanMetadata.reviewerUserId) {
      throw new DomainError("MOAT_REVIEW_INVALID", "Review events require a supported subject, decision and independent reviewer.");
    }
  }
  return Object.freeze({ ...common, metadata: Object.freeze(cleanMetadata) });
}

export function validateIndependentReviewDecision(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", "A review decision is required.");
  }
  const subjectType = requiredText(input.subjectType, "subjectType", 40);
  const decision = requiredText(input.decision, "decision", 20);
  if (!["maturity", "no_opportunity"].includes(subjectType)) {
    throw new DomainError("MOAT_REVIEW_SUBJECT_INVALID", "The review subject type is not recognised.");
  }
  if (!["approve", "reject"].includes(decision)) {
    throw new DomainError("MOAT_REVIEW_DECISION_INVALID", "A review decision must be approve or reject.");
  }
  const proposerUserId = requiredText(input.proposerUserId, "proposerUserId", 128);
  const reviewerUserId = requiredText(input.reviewerUserId, "reviewerUserId", 128);
  if (proposerUserId === reviewerUserId) {
    throw new DomainError("MOAT_SELF_REVIEW_REJECTED", "The proposer cannot review their own proposal.");
  }
  const evidence = validateGovernedEvidenceReferences(input.evidence ?? [], "review.evidence");
  if (subjectType === "maturity" && decision === "approve" && evidence.length === 0) {
    throw new DomainError("MOAT_REVIEW_EVIDENCE_REQUIRED", "Approving a maturity proposal requires reviewed evidence references.");
  }
  return Object.freeze({
    subjectType,
    subjectId: requiredText(input.subjectId, "subjectId", 128),
    decision,
    proposerUserId,
    reviewerUserId,
    rationale: requiredText(input.rationale, "rationale", 2000),
    evidence,
    decidedAt: isoDateTime(input.decidedAt, "decidedAt")
  });
}

export const MOAT_EVENT_TYPES = EVENT_TYPES;
