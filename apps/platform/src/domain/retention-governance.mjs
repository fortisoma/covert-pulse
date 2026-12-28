/**
 * Repository-agnostic retention governance service.
 *
 * This service creates human-review records from a previously evaluated,
 * non-destructive retention result. Approval means only that the candidate
 * may proceed to a separately authorised stage; it never grants deletion,
 * pseudonymisation, scheduling, or production execution authority.
 *
 * The repository must enforce tenant scope, atomic writes, uniqueness,
 * optimistic concurrency and append-only event semantics inside its
 * withTenantTransaction boundary. This module is not an authentication boundary.
 */
import { DomainError } from "./enquiries.mjs";

const REVIEW_ROLES = new Set(["tenant_owner", "administrator"]);
const ACTIONS = new Set(["erase_candidate", "pseudonymise_candidate", "manual_review"]);
const PROTECTED_CLASSES = new Set([
  "payment_ledger",
  "security_audit_event",
  "immutable_audit_event"
]);

function requiredText(value, field, max = 240) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new DomainError("VALIDATION_ERROR", field + " must be a positive safe integer.");
  }
  return value;
}

function timestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) ||
      Number.isNaN(Date.parse(value))) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with an explicit timezone.");
  }
  return new Date(value).toISOString();
}

function requirePrincipal(principal, roles = REVIEW_ROLES) {
  if (!principal || typeof principal.userId !== "string" ||
      typeof principal.tenantId !== "string" || typeof principal.role !== "string" ||
      principal.actorType !== "human") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified human tenant principal is required.", 401);
  }
  if (!roles.has(principal.role)) {
    throw new DomainError("FORBIDDEN", "Your role cannot perform this retention-governance action.", 403);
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
  for (const method of [
    "insertRetentionReview",
    "getRetentionReviewForUpdate",
    "resolveRetentionReview",
    "findRetentionDecisionById",
    "appendRetentionEvent"
  ]) {
    if (typeof tx?.[method] !== "function") {
      throw new TypeError("Retention transaction must implement " + method + "().");
    }
  }
}

function canonicalDecision(value) {
  return JSON.stringify({
    decisionId: value.decisionId,
    reviewId: value.reviewId,
    tenantId: value.tenantId,
    decision: value.decision,
    reviewerUserId: value.reviewerUserId,
    rationale: value.rationale,
    evidenceRefs: value.evidenceRefs,
    expectedVersion: value.expectedVersion,
    status: value.status,
    decidedAt: value.decidedAt
  });
}

export function createRetentionGovernanceService({ repository, clock = () => new Date(), idFactory, verifyEvaluation, verifyCurrentReview }) {
  assertRepository(repository);
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required.");
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");
  if (typeof verifyEvaluation !== "function") {
    throw new TypeError("verifyEvaluation is required; request-supplied evaluator output is not trusted.");
  }
  if (typeof verifyCurrentReview !== "function") {
    throw new TypeError("verifyCurrentReview is required; review snapshots must be revalidated before decisions.");
  }

  function now() {
    const value = clock();
    if (!(value instanceof Date) || Number.isNaN(value.valueOf())) {
      throw new TypeError("clock must return a valid Date.");
    }
    return value.toISOString();
  }

  async function transaction(principal, work) {
    return repository.withTenantTransaction(principal, async tx => {
      assertTransaction(tx);
      return work(tx);
    });
  }

  async function appendEvent(tx, principal, review, eventType, occurredAt, decisionId = null) {
    await tx.appendRetentionEvent({
      eventId: idFactory(),
      tenantId: principal.tenantId,
      reviewId: review.reviewId,
      actorUserId: principal.userId,
      eventType,
      occurredAt,
      metadata: Object.freeze({
        reviewVersion: review.version,
        status: review.status,
        ...(decisionId ? { decisionId } : {})
      })
    });
  }

  return Object.freeze({
    async createReview(principal, input) {
      requirePrincipal(principal, new Set(["tenant_owner", "administrator", "manager"]));
      // Verification and persistence share one tenant transaction. The adapter must
      // read/lock authoritative source, policy, taxonomy, hold and restriction state
      // through this transaction to prevent a check-then-write race.
      return transaction(principal, async tx => {
        const attestation = await verifyEvaluation({
          principal, evaluation: input?.evaluation, input, tx
        });
        if (!attestation || attestation.verified !== true || !attestation.evaluation ||
            !attestation.record || !attestation.policy) {
          throw new DomainError("RETENTION_EVALUATION_UNVERIFIED", "The server could not verify the evaluator result against authoritative state.", 403);
        }
        const evaluation = attestation.evaluation;
        if (evaluation.status !== "review_required" || evaluation.destructiveActionAuthorised !== false) {
          throw new DomainError("RETENTION_EVALUATION_NOT_ELIGIBLE", "Only a non-destructive review_required evaluation may enter the review queue.");
        }
        const tenantId = requiredText(attestation.record.tenantId, "attestation.record.tenantId", 128);
        if (tenantId !== principal.tenantId || evaluation.tenantId !== tenantId ||
            evaluation.recordId !== attestation.record.recordId ||
            evaluation.policyId !== attestation.policy.policyId ||
            evaluation.policyVersion !== attestation.policy.version ||
            attestation.policy.status !== "approved" ||
            attestation.policy.recordClass !== attestation.record.recordClass ||
            attestation.policy.purpose !== attestation.record.purpose ||
            attestation.policy.approvalEvidenceRef !== evaluation.approval?.approvalEvidenceRef) {
          throw new DomainError("TENANT_SCOPE_MISMATCH", "The verified evaluation, record and policy do not share the authenticated tenant and version.", 403);
        }
        const recordClass = requiredText(attestation.record.recordClass, "attestation.record.recordClass", 100);
        if (attestation.recordClassApproved !== true) {
          throw new DomainError("RETENTION_CLASS_UNAPPROVED", "The record class is not in the approved retention taxonomy.", 403);
        }
        if (PROTECTED_CLASSES.has(recordClass)) {
          throw new DomainError("RETENTION_CLASS_PROTECTED", "This immutable record class is excluded from retention processing.", 403);
        }
        const candidateAction = requiredText(evaluation.candidateAction, "evaluation.candidateAction", 40);
        if (!ACTIONS.has(candidateAction)) {
          throw new DomainError("RETENTION_ACTION_INVALID", "The candidate action is not recognised.");
        }
        if (attestation.legalHoldVerified !== true || attestation.restrictionVerified !== true) {
          throw new DomainError("RETENTION_EVIDENCE_UNVERIFIED", "Current legal-hold and restriction states must be explicitly verified before review creation.");
        }
        const candidate = {
          reviewId: requiredText(idFactory(), "reviewId", 128),
          tenantId,
          recordRef: requiredText(attestation.record.recordId, "attestation.record.recordId", 128),
          recordClass,
          purpose: requiredText(attestation.record.purpose, "attestation.record.purpose", 160),
          sourceRecordVersion: positiveInteger(attestation.record.version, "attestation.record.version"),
          policyId: requiredText(attestation.policy.policyId, "attestation.policy.policyId", 128),
          policyVersion: positiveInteger(attestation.policy.version, "attestation.policy.version"),
          policyDigest: requiredText(attestation.policy.digest, "attestation.policy.digest", 128),
          evaluationId: requiredText(attestation.evaluationId, "attestation.evaluationId", 128),
          evaluatorVersion: requiredText(attestation.evaluatorVersion, "attestation.evaluatorVersion", 80),
          evaluatedAt: timestamp(attestation.evaluatedAt, "attestation.evaluatedAt"),
          dueAt: timestamp(evaluation.dueAt, "evaluation.dueAt"),
          candidateAction,
          approvalEvidenceRef: requiredText(evaluation.approval?.approvalEvidenceRef, "evaluation.approval.approvalEvidenceRef", 256),
          holdEvidenceRef: requiredText(attestation.holdEvidenceRef, "attestation.holdEvidenceRef", 256),
          restrictionEvidenceRef: requiredText(attestation.restrictionEvidenceRef, "attestation.restrictionEvidenceRef", 256),
          proposedBy: requiredText(principal.userId, "principal.userId", 128),
          status: "pending_review",
          version: 1,
          createdAt: now()
        };
        if (!/^(?:sha256:)?[a-f0-9]{64}$/i.test(candidate.policyDigest)) {
          throw new DomainError("VALIDATION_ERROR", "policyDigest must be a SHA-256 digest.");
        }
        await tx.insertRetentionReview(candidate);
        await appendEvent(tx, principal, candidate, "retention.review_created", candidate.createdAt);
        return snapshot(candidate);
      });
    },

    async decide(principal, input) {
      requirePrincipal(principal);
      const reviewId = requiredText(input?.reviewId, "reviewId", 128);
      const decisionId = requiredText(input?.decisionId, "decisionId", 128);
      const decision = requiredText(input?.decision, "decision", 20);
      if (!["approve", "reject"].includes(decision)) {
        throw new DomainError("RETENTION_DECISION_INVALID", "A retention review decision must be approve or reject.");
      }
      const rationale = requiredText(input.rationale, "rationale", 2000);
      if (!Array.isArray(input.evidenceRefs) || input.evidenceRefs.length === 0 || input.evidenceRefs.length > 20) {
        throw new DomainError("RETENTION_EVIDENCE_REQUIRED", "A review decision requires one to twenty evidence references.");
      }
      const evidenceRefs = Object.freeze(input.evidenceRefs.map((ref, index) =>
        requiredText(ref, "evidenceRefs[" + index + "]", 256)));
      const expectedVersion = positiveInteger(input.expectedVersion, "expectedVersion");
      const decidedAt = now();

      return transaction(principal, async tx => {
        const prior = await tx.findRetentionDecisionById(decisionId);
        if (prior) {
          const retry = {
            decisionId, reviewId, tenantId: principal.tenantId, decision,
            reviewerUserId: principal.userId, rationale, evidenceRefs, expectedVersion,
            status: decision === "approve" ? "approved_for_next_stage" : "rejected",
            decidedAt: prior.decidedAt
          };
          if (canonicalDecision(prior) !== canonicalDecision(retry)) {
            throw new DomainError("IDEMPOTENCY_KEY_REUSE", "This decision ID was already used for different decision content.", 409);
          }
          return snapshot(prior);
        }

        const current = await tx.getRetentionReviewForUpdate(reviewId);
        if (!current) throw new DomainError("NOT_FOUND", "Retention review not found.", 404);
        if (current.tenantId !== principal.tenantId) {
          throw new DomainError("NOT_FOUND", "Retention review not found.", 404);
        }
        if (current.proposedBy === principal.userId) {
          throw new DomainError("RETENTION_SELF_REVIEW_REJECTED", "The proposer cannot review their own retention candidate.", 403);
        }
        if (current.status !== "pending_review") {
          throw new DomainError("RETENTION_REVIEW_ALREADY_DECIDED", "This retention review is already in a terminal state.", 409);
        }
        // Re-read source record, policy, taxonomy, hold and restriction state
        // inside the tenant transaction immediately before accepting a decision.
        if (await verifyCurrentReview({ principal, review: current, tx }) !== true) {
          throw new DomainError("RETENTION_REVIEW_STALE", "The source record, policy, taxonomy, legal-hold or restriction state changed; reevaluation is required.", 409);
        }
        if (current.version !== expectedVersion) {
          throw new DomainError("VERSION_CONFLICT", "The retention review changed. Refresh before retrying.", 409);
        }
        const result = {
          decisionId,
          reviewId,
          tenantId: principal.tenantId,
          decision,
          reviewerUserId: principal.userId,
          rationale,
          evidenceRefs,
          expectedVersion,
          decidedAt,
          status: decision === "approve" ? "approved_for_next_stage" : "rejected"
        };
        const resolved = await tx.resolveRetentionReview(reviewId, expectedVersion, {
          status: result.status,
          version: expectedVersion + 1,
          updatedAt: decidedAt,
          decision: result
        });
        if (!resolved) {
          throw new DomainError("VERSION_CONFLICT", "The retention review changed. Refresh before retrying.", 409);
        }
        await appendEvent(tx, principal, { ...current, version: expectedVersion + 1, status: result.status },
          "retention.review_decided", decidedAt, decisionId);
        return snapshot(result);
      });
    }
  });
}
