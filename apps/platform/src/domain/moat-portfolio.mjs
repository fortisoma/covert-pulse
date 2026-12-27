/**
 * Tenant-scoped Deep Moat Portfolio domain service.
 *
 * This service is persistence-adapter agnostic. The repository must enforce
 * tenant scope in its database transaction and append events/audit records
 * atomically. It is not an authentication boundary: callers must supply a
 * principal created by the trusted server-side session/membership boundary.
 *
 * Maturity proposals begin as pending decisions. An independent reviewer
 * may approve or reject them; approval promotes maturity by exactly one level.
 * The repository must make the assessment update, proposal resolution and
 * append-only event write atomic within the same tenant transaction.
 */
import { DomainError } from "./enquiries.mjs";
import {
  MOAT_LIFECYCLE_STAGES,
  validateMoatAssessment,
  validateMaturityPromotion
} from "./moat-assessments.mjs";
import { validateGovernedEvidenceReferences } from "./moat-measurements.mjs";
import { validateIndependentReviewDecision, validateMoatEvent } from "./moat-governance.mjs";

const READ_ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member", "read_only"]);
const WRITE_ROLES = new Set(["tenant_owner", "administrator", "manager"]);
const REVIEW_ROLES = new Set(["tenant_owner", "administrator"]);

function requirePrincipal(principal, roles) {
  if (!principal || typeof principal.userId !== "string" ||
      typeof principal.tenantId !== "string" || typeof principal.role !== "string" ||
      typeof principal.actorType !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal with an explicit actor type is required.", 401);
  }
  if (principal.actorType !== "human") {
    throw new DomainError("MOAT_HUMAN_ACTOR_REQUIRED", "Deep Moat Portfolio actions are restricted to explicitly identified human actors.", 403);
  }
  if (!roles.has(principal.role)) {
    throw new DomainError("FORBIDDEN", "Your role cannot perform this action.", 403);
  }
}

function requiredText(value, field, max = 240) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function expectedVersion(value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new DomainError("VERSION_REQUIRED", "expectedVersion must be a positive integer.");
  }
}

function snapshot(value) {
  return Object.freeze(structuredClone(value));
}

function assertRepository(repository) {
  if (typeof repository?.withTenantTransaction !== "function") {
    throw new TypeError("Repository must implement withTenantTransaction().");
  }
}

function assertTransaction(tx) {
  const methods = [
    "insertMoatAssessment", "getMoatAssessment", "listMoatAssessments",
    "updateMoatAssessment", "appendMoatEvent", "appendMaturityProposal", "getMaturityProposal", "resolveMaturityProposal"
  ];
  for (const method of methods) {
    if (typeof tx?.[method] !== "function") {
      throw new TypeError("Moat transaction must implement " + method + "().");
    }
  }
}

export function createMoatPortfolioService({ repository, clock = () => new Date(), idFactory }) {
  assertRepository(repository);
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required.");
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");

  async function transaction(principal, work) {
    return repository.withTenantTransaction(principal, async tx => {
      assertTransaction(tx);
      return work(tx);
    });
  }

  function timestamp() {
    const value = clock();
    if (!(value instanceof Date) || Number.isNaN(value.valueOf())) {
      throw new TypeError("clock must return a valid Date.");
    }
    return value.toISOString();
  }

  async function appendEvent(tx, principal, assessmentId, eventType, occurredAt, metadata, eventId = idFactory()) {
    const event = validateMoatEvent({
      id: eventId,
      tenantId: principal.tenantId,
      assessmentId,
      actorUserId: principal.userId,
      eventType,
      occurredAt,
      metadata: structuredClone(metadata)
    });
    await tx.appendMoatEvent(event);
  }

  return Object.freeze({
    async create(principal, input) {
      requirePrincipal(principal, WRITE_ROLES);
      const now = timestamp();
      const record = validateMoatAssessment({
        ...input,
        id: idFactory(),
        tenantId: principal.tenantId,
        ownerUserId: principal.userId,
        maturityLevel: 0,
        lifecycleStage: "identify"
      });
      return transaction(principal, async tx => {
        await tx.insertMoatAssessment({ ...record, version: 1, createdAt: now, updatedAt: now });
        await appendEvent(tx, principal, record.id, "moat.assessment_created", now, {
          version: 1, lifecycleStage: "identify", maturityLevel: 0
        });
        return snapshot({ ...record, version: 1, createdAt: now, updatedAt: now });
      });
    },

    async createNoMoatRationale(principal, input) {
      requirePrincipal(principal, WRITE_ROLES);
      const now = timestamp();
      const record = {
        id: idFactory(),
        tenantId: principal.tenantId,
        scopeType: requiredText(input?.scopeType, "scopeType", 80),
        scopeId: requiredText(input?.scopeId, "scopeId", 128),
        rationale: requiredText(input?.rationale, "rationale", 4000),
        recordedBy: principal.userId,
        reviewAt: requiredText(input?.reviewAt, "reviewAt", 40),
        createdAt: now,
        version: 1,
        disposition: "no_credible_moat_opportunity",
        status: "pending_review"
      };
      const parsedReviewAt = new Date(record.reviewAt);
      if (Number.isNaN(parsedReviewAt.valueOf()) || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(record.reviewAt)) {
        throw new DomainError("VALIDATION_ERROR", "reviewAt must be an ISO date-time with an explicit timezone.");
      }
      record.reviewAt = parsedReviewAt.toISOString();
      Object.freeze(record);
      return transaction(principal, async tx => {
        await tx.insertMoatAssessment(record);
        await appendEvent(tx, principal, record.id, "moat.no_opportunity_proposed", now, {
          scopeType: record.scopeType, scopeId: record.scopeId, version: 1
        });
        return snapshot(record);
      });
    },

    async list(principal, { limit = 50 } = {}) {
      requirePrincipal(principal, READ_ROLES);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 100.");
      }
      return transaction(principal, async tx => (await tx.listMoatAssessments({ limit })).map(snapshot));
    },

    async get(principal, assessmentId) {
      requirePrincipal(principal, READ_ROLES);
      const id = requiredText(assessmentId, "assessmentId", 128);
      return transaction(principal, async tx => {
        const record = await tx.getMoatAssessment(id);
        if (!record) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
        return snapshot(record);
      });
    },

    async update(principal, { assessmentId, expectedVersion: version, changes }) {
      requirePrincipal(principal, WRITE_ROLES);
      const id = requiredText(assessmentId, "assessmentId", 128);
      expectedVersion(version);
      if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
        throw new DomainError("VALIDATION_ERROR", "A changes object is required.");
      }
      return transaction(principal, async tx => {
        const current = await tx.getMoatAssessment(id);
        if (!current) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
        if (current.version !== version) {
          throw new DomainError("VERSION_CONFLICT", "This assessment changed elsewhere. Refresh before retrying.", 409);
        }
        if (current.disposition) {
          throw new DomainError("IMMUTABLE_DISPOSITION", "A no-opportunity decision is immutable; create a superseding decision instead.", 409);
        }
        const now = timestamp();
        const candidate = validateMoatAssessment({
          ...current,
          ...changes,
          id: current.id,
          tenantId: principal.tenantId,
          ownerUserId: current.ownerUserId,
          lifecycleStage: current.lifecycleStage,
          maturityLevel: current.maturityLevel
        });
        const updated = await tx.updateMoatAssessment(id, version, {
          ...candidate, version: version + 1, updatedAt: now
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This assessment changed elsewhere. Refresh before retrying.", 409);
        await appendEvent(tx, principal, id, "moat.assessment_updated", now, {
          fromVersion: version, toVersion: version + 1
        });
        return snapshot(updated);
      });
    },

    async advanceLifecycle(principal, { assessmentId, expectedVersion: version, rationale, evidence = [] }) {
      requirePrincipal(principal, WRITE_ROLES);
      const id = requiredText(assessmentId, "assessmentId", 128);
      expectedVersion(version);
      const cleanRationale = requiredText(rationale, "rationale", 2000);
      const cleanEvidence = validateGovernedEvidenceReferences(evidence, "lifecycleEvidence");
      return transaction(principal, async tx => {
        const current = await tx.getMoatAssessment(id);
        if (!current) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
        if (current.version !== version) {
          throw new DomainError("VERSION_CONFLICT", "This assessment changed elsewhere. Refresh before retrying.", 409);
        }
        const index = MOAT_LIFECYCLE_STAGES.indexOf(current.lifecycleStage);
        if (index < 0 || index >= MOAT_LIFECYCLE_STAGES.length - 1) {
          throw new DomainError("LIFECYCLE_COMPLETE", "The lifecycle has no further stage.", 409);
        }
        const nextStage = MOAT_LIFECYCLE_STAGES[index + 1];
        const now = timestamp();
        const updated = await tx.updateMoatAssessment(id, version, {
          ...current,
          lifecycleStage: nextStage,
          version: version + 1,
          updatedAt: now
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This assessment changed elsewhere. Refresh before retrying.", 409);
        await appendEvent(tx, principal, id, "moat.lifecycle_advanced", now, {
          from: current.lifecycleStage, to: nextStage, rationale: cleanRationale,
          evidence: cleanEvidence, maturityLevelUnchanged: current.maturityLevel
        });
        return snapshot(updated);
      });
    },

    async reviewMaturityProposal(principal, { proposalId, decisionId, decision, rationale, evidence = [] }) {
      requirePrincipal(principal, REVIEW_ROLES);
      const id = requiredText(proposalId, "proposalId", 128);
      const stableDecisionId = requiredText(decisionId, "decisionId", 128);
      return transaction(principal, async tx => {
        const pending = await tx.getMaturityProposal(id);
        if (!pending) throw new DomainError("NOT_FOUND", "Maturity proposal not found.", 404);
        const now = timestamp();
        const reviewed = validateIndependentReviewDecision({
          subjectType: "maturity",
          subjectId: id,
          decision,
          proposerUserId: pending.proposedBy,
          reviewerUserId: principal.userId,
          rationale,
          evidence,
          decidedAt: pending.reviewedAt ?? now
        });
        if (pending.status !== "pending_review") {
          if (pending.reviewDecisionId !== stableDecisionId) {
            throw new DomainError("REVIEW_ALREADY_DECIDED", "This maturity proposal has already been decided.", 409);
          }
          const sameDecision = pending.reviewedBy === principal.userId &&
            pending.reviewDecision === reviewed.decision &&
            pending.reviewRationale === reviewed.rationale &&
            JSON.stringify(pending.reviewEvidence ?? []) === JSON.stringify(reviewed.evidence);
          if (!sameDecision) throw new DomainError("IDEMPOTENCY_KEY_REUSE", "The decision identifier was reused with different decision content.", 409);
          const existingAssessment = await tx.getMoatAssessment(pending.assessmentId);
          if (!existingAssessment) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
          return snapshot({ proposal: pending, assessment: existingAssessment });
        }
        const assessment = await tx.getMoatAssessment(pending.assessmentId);
        if (!assessment) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
        if (reviewed.decision === "approve" &&
            (assessment.version !== pending.assessmentVersion || assessment.maturityLevel !== pending.fromLevel)) {
          throw new DomainError("MATURITY_PROPOSAL_STALE", "The assessment changed after this proposal was submitted; create a new proposal.", 409);
        }
        let updatedAssessment = assessment;
        if (reviewed.decision === "approve") {
          updatedAssessment = await tx.updateMoatAssessment(assessment.id, assessment.version, {
            ...assessment,
            maturityLevel: pending.proposedLevel,
            maturityRationale: pending.rationale,
            version: assessment.version + 1,
            updatedAt: now
          });
          if (!updatedAssessment) throw new DomainError("VERSION_CONFLICT", "The assessment changed while the review was being recorded.", 409);
        }
        const resolved = await tx.resolveMaturityProposal(id, "pending_review", {
          status: reviewed.decision === "approve" ? "approved" : "rejected",
          reviewedBy: principal.userId,
          reviewedAt: now,
          reviewDecisionId: stableDecisionId,
          reviewDecision: reviewed.decision,
          reviewRationale: reviewed.rationale,
          reviewEvidence: reviewed.evidence
        });
        if (!resolved) throw new DomainError("REVIEW_ALREADY_DECIDED", "This maturity proposal is no longer pending review.", 409);
        await appendEvent(tx, principal, pending.assessmentId, "moat.review_decided", now, {
          subjectType: "maturity",
          subjectId: id,
          decision: reviewed.decision,
          proposerUserId: pending.proposedBy,
          reviewerUserId: principal.userId,
          rationale: reviewed.rationale,
          evidence: reviewed.evidence
        }, stableDecisionId);
        return snapshot({ proposal: resolved, assessment: updatedAssessment });
      });
    },

    async reviewNoMoatRationale(principal, { decisionId, reviewDecisionId, decision, rationale, evidence = [] }) {
      requirePrincipal(principal, REVIEW_ROLES);
      const id = requiredText(decisionId, "decisionId", 128);
      const stableDecisionId = requiredText(reviewDecisionId, "reviewDecisionId", 128);
      return transaction(principal, async tx => {
        const record = await tx.getMoatAssessment(id);
        if (!record || record.disposition !== "no_credible_moat_opportunity") {
          throw new DomainError("NOT_FOUND", "No-opportunity rationale not found.", 404);
        }
        const now = timestamp();
        const reviewed = validateIndependentReviewDecision({
          subjectType: "no_opportunity",
          subjectId: id,
          decision,
          proposerUserId: record.recordedBy,
          reviewerUserId: principal.userId,
          rationale,
          evidence,
          decidedAt: record.reviewedAt ?? now
        });
        if (record.status !== "pending_review") {
          if (record.reviewDecisionId !== stableDecisionId) {
            throw new DomainError("REVIEW_ALREADY_DECIDED", "This no-opportunity rationale has already been decided.", 409);
          }
          const sameDecision = record.reviewedBy === principal.userId &&
            record.reviewDecision === reviewed.decision &&
            record.reviewRationale === reviewed.rationale &&
            JSON.stringify(record.reviewEvidence ?? []) === JSON.stringify(reviewed.evidence);
          if (!sameDecision) throw new DomainError("IDEMPOTENCY_KEY_REUSE", "The decision identifier was reused with different decision content.", 409);
          return snapshot(record);
        }
        const updated = await tx.updateMoatAssessment(id, record.version, {
          ...record,
          status: reviewed.decision === "approve" ? "approved" : "rejected",
          reviewedBy: principal.userId,
          reviewedAt: now,
          reviewDecisionId: stableDecisionId,
          reviewDecision: reviewed.decision,
          reviewRationale: reviewed.rationale,
          reviewEvidence: reviewed.evidence,
          version: record.version + 1,
          updatedAt: now
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "The no-opportunity rationale changed while the review was being recorded.", 409);
        await appendEvent(tx, principal, id, "moat.review_decided", now, {
          subjectType: "no_opportunity",
          subjectId: id,
          decision: reviewed.decision,
          proposerUserId: record.recordedBy,
          reviewerUserId: principal.userId,
          rationale: reviewed.rationale,
          evidence: reviewed.evidence
        }, stableDecisionId);
        return snapshot(updated);
      });
    },

    async proposeMaturity(principal, { assessmentId, expectedVersion: version, proposal }) {
      requirePrincipal(principal, REVIEW_ROLES);
      const id = requiredText(assessmentId, "assessmentId", 128);
      expectedVersion(version);
      return transaction(principal, async tx => {
        const current = await tx.getMoatAssessment(id);
        if (!current) throw new DomainError("NOT_FOUND", "Moat assessment not found.", 404);
        if (current.version !== version) {
          throw new DomainError("VERSION_CONFLICT", "This assessment changed elsewhere. Refresh before retrying.", 409);
        }
        if (current.disposition) {
          throw new DomainError("INVALID_DISPOSITION", "A no-opportunity decision cannot receive a maturity proposal.");
        }
        const decision = validateMaturityPromotion({
          ...proposal,
          currentLevel: current.maturityLevel,
        });
        const now = timestamp();
        const pending = Object.freeze({
          id: idFactory(),
          tenantId: principal.tenantId,
          assessmentId: id,
          fromLevel: current.maturityLevel,
          assessmentVersion: current.version,
          proposedLevel: decision.proposedLevel,
          proposedBy: principal.userId,
          rationale: decision.rationale,
          evidence: decision.evidence,
          customerEvidenceConfirmed: decision.customerEvidenceConfirmed,
          economicEvidenceConfirmed: decision.economicEvidenceConfirmed,
          replicationEvidenceConfirmed: decision.replicationEvidenceConfirmed,
          compoundingEvidenceConfirmed: decision.compoundingEvidenceConfirmed,
          status: "pending_review",
          createdAt: now
        });
        await tx.appendMaturityProposal(pending);
        await appendEvent(tx, principal, id, "moat.maturity_proposed", now, {
          proposalId: pending.id, fromLevel: pending.fromLevel,
          proposedLevel: pending.proposedLevel, status: pending.status
        });
        return snapshot(pending);
      });
    }
  });
}
