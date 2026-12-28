/**
 * COVERT PULSE retention review evaluator.
 *
 * This is a pure, non-destructive decision contract. It can identify records
 * that may be due for an authorised human review under an explicitly supplied
 * policy. It never deletes, pseudonymises, changes a legal hold, or authorises
 * a production data operation.
 *
 * A trusted server adapter must authenticate the policy source, tenant scope,
 * policy approval evidence and record snapshot before calling this function.
 * The caller must not treat this module's result as deletion authority.
 */
import { DomainError } from "./enquiries.mjs";

const ACTIONS = new Set(["erase_candidate", "pseudonymise_candidate", "manual_review"]);
const ANCHORS = new Set(["created_at", "purpose_ended_at"]);
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function object(value, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("RETENTION_INPUT_INVALID", field + " must be an object.");
  }
  return value;
}

function text(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("RETENTION_INPUT_INVALID", field + " must be a non-empty string of at most " + max + " characters.");
  }
  return value.trim();
}

function dateTime(value, field) {
  if (typeof value !== "string" || !ISO_DATE_TIME.test(value)) {
    throw new DomainError("RETENTION_INPUT_INVALID", field + " must be an ISO date-time with an explicit timezone.");
  }
  const match = ISO_DATE_TIME.exec(value);
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  const offsetHour = value.endsWith("Z") ? 0 : Number(value.slice(-5, -3));
  const offsetMinute = value.endsWith("Z") ? 0 : Number(value.slice(-2));
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(year, month - 1, day);
  calendarDate.setUTCHours(0, 0, 0, 0);
  if (!match || calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day ||
      hour > 23 || minute > 59 || second > 59 ||
      offsetHour > 14 || offsetMinute > 59 ||
      (offsetHour === 14 && offsetMinute !== 0)) {
    throw new DomainError("RETENTION_INPUT_INVALID", field + " must be a valid calendar date-time.");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) {
    throw new DomainError("RETENTION_INPUT_INVALID", field + " must be a valid calendar date-time.");
  }
  return parsed;
}

function blocked(reason, fields) {
  return Object.freeze({ status: "blocked", reason, ...fields });
}

/**
 * Evaluate whether a record should enter a human retention review queue.
 *
 * Required policy fields:
 * policyId, version, status, recordClass, purpose, anchor, retentionMs,
 * candidateAction, approvedBy, approvedAt, approvalEvidenceRef.
 *
 * Required record fields:
 * tenantId, recordId, recordClass, purpose, createdAt, purposeEndedAt,
 * restricted, legalHold.
 *
 * A missing purpose-ended timestamp, unapproved/mismatched policy, active
 * legal hold, or restriction always fails closed. No default duration exists.
 */
export function evaluateRetentionReview({ record: recordInput, policy: policyInput, evaluatedAt } = {}) {
  const record = object(recordInput, "record");
  const policy = object(policyInput, "policy");
  const tenantId = text(record.tenantId, "record.tenantId", 128);
  const recordId = text(record.recordId, "record.recordId", 128);
  const recordClass = text(record.recordClass, "record.recordClass", 100);
  const purpose = text(record.purpose, "record.purpose", 160);
  const createdAt = dateTime(record.createdAt, "record.createdAt");
  const reviewTime = dateTime(evaluatedAt, "evaluatedAt");

  const policyId = text(policy.policyId, "policy.policyId", 128);
  if (!Number.isSafeInteger(policy.version) || policy.version < 1) {
    throw new DomainError("RETENTION_POLICY_INVALID", "policy.version must be a positive safe integer.");
  }
  if (policy.status !== "approved") {
    return blocked("policy_not_approved", { tenantId, recordId, policyId, policyVersion: policy.version });
  }
  const approvedBy = text(policy.approvedBy, "policy.approvedBy", 128);
  const approvedAt = dateTime(policy.approvedAt, "policy.approvedAt");
  const approvalEvidenceRef = text(policy.approvalEvidenceRef, "policy.approvalEvidenceRef", 256);
  if (approvedAt > reviewTime) {
    return blocked("policy_approval_not_yet_effective", { tenantId, recordId, policyId, policyVersion: policy.version });
  }
  if (policy.recordClass !== recordClass || policy.purpose !== purpose) {
    return blocked("policy_scope_mismatch", { tenantId, recordId, policyId, policyVersion: policy.version });
  }
  if (!ANCHORS.has(policy.anchor)) {
    throw new DomainError("RETENTION_POLICY_INVALID", "policy.anchor is not recognised.");
  }
  if (!Number.isSafeInteger(policy.retentionMs) || policy.retentionMs < 1) {
    throw new DomainError("RETENTION_POLICY_INVALID", "policy.retentionMs must be a positive safe integer.");
  }
  if (!ACTIONS.has(policy.candidateAction)) {
    throw new DomainError("RETENTION_POLICY_INVALID", "policy.candidateAction is not recognised.");
  }

  const legalHold = record.legalHold;
  if (legalHold === undefined) {
    return blocked("legal_hold_state_unverified", { tenantId, recordId, policyId, policyVersion: policy.version });
  }
  if (legalHold !== null) {
    object(legalHold, "record.legalHold");
    if (legalHold.status === "active") {
      return blocked("active_legal_hold", { tenantId, recordId, policyId, policyVersion: policy.version });
    }
    if (legalHold.status !== "released") {
      return blocked("legal_hold_state_unverified", { tenantId, recordId, policyId, policyVersion: policy.version });
    }
    // A released status is not itself proof of an authorised release.
    // Require a traceable release decision and reject future-dated evidence.
    let releasedAt;
    try {
      text(legalHold.holdId, "record.legalHold.holdId", 128);
      text(legalHold.releasedBy, "record.legalHold.releasedBy", 128);
      releasedAt = dateTime(legalHold.releasedAt, "record.legalHold.releasedAt");
      text(legalHold.releaseEvidenceRef, "record.legalHold.releaseEvidenceRef", 256);
    } catch {
      return blocked("legal_hold_state_unverified", { tenantId, recordId, policyId, policyVersion: policy.version });
    }
    if (releasedAt > reviewTime) {
      return blocked("legal_hold_release_not_yet_effective", { tenantId, recordId, policyId, policyVersion: policy.version });
    }
  }
  if (record.restricted !== false) {
    return blocked("record_restricted_or_restriction_unverified", { tenantId, recordId, policyId, policyVersion: policy.version });
  }

  let anchor;
  if (policy.anchor === "created_at") {
    anchor = createdAt;
  } else {
    if (record.purposeEndedAt === null || record.purposeEndedAt === undefined) {
      return blocked("purpose_end_not_recorded", { tenantId, recordId, policyId, policyVersion: policy.version });
    }
    anchor = dateTime(record.purposeEndedAt, "record.purposeEndedAt");
  }

  const dueAtMs = anchor.valueOf() + policy.retentionMs;
  if (!Number.isSafeInteger(dueAtMs) || Math.abs(dueAtMs) > 8.64e15) {
    throw new DomainError("RETENTION_POLICY_INVALID", "The calculated review date is outside the supported range.");
  }
  const dueAt = new Date(dueAtMs).toISOString();
  const common = {
    tenantId, recordId, policyId, policyVersion: policy.version,
    approval: Object.freeze({ approvedBy, approvedAt: approvedAt.toISOString(), approvalEvidenceRef }),
    dueAt
  };
  if (reviewTime.valueOf() < dueAtMs) {
    return Object.freeze({ status: "not_due", reason: "retention_period_not_elapsed", ...common });
  }
  return Object.freeze({
    status: "review_required",
    reason: "approved_retention_period_elapsed",
    candidateAction: policy.candidateAction,
    destructiveActionAuthorised: false,
    ...common
  });
}
