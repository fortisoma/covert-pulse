import { createHash } from "node:crypto";
import { DomainError } from "./enquiries.mjs";
import { validateGovernedEvidenceReferences } from "./moat-measurements.mjs";

export const DELETION_REASON_CATEGORIES = Object.freeze([
  "customer_requested_removal",
  "privacy_erasure",
  "duplicate_cleanup",
  "invalid_record",
  "retention_expiry",
  "source_correction",
  "unknown"
]);

const DELETION_ACTIONS = new Set([
  "preserve_event",
  "exclude_record",
  "block_measurement",
  "privacy_review_required"
]);
const MERGE_GRAINS = new Set(["source_record", "canonical_entity", "business_event"]);
const MERGE_TREATMENTS = new Set([
  "preserve_source_records",
  "collapse_to_canonical",
  "block_measurement"
]);

function fail(code, message) {
  throw new DomainError(code, message, 400);
}

function requiredText(value, field, max = 160) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function positiveInteger(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", field + " must be a positive safe integer.");
  }
  return value;
}

function isoDateTime(value, field) {
  const match = typeof value === "string"
    ? value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/)
    : null;
  if (!match) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", field + " must be an ISO 8601 date-time with an explicit timezone.");
  }
  const [, year, month, day, hour, minute, second, offset] = match;
  const calendar = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1 ||
      calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 ||
      Number(second) > 59 || (offset !== "Z" &&
        (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59)) ||
      !Number.isFinite(Date.parse(value))) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", field + " contains an invalid calendar date, clock time or UTC offset.");
  }
  return new Date(value).toISOString();
}

function exactKeys(value, expected, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", field + " must be an object.");
  }
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail("MOAT_LIFECYCLE_POLICY_SCOPE_INVALID", field + " must contain exactly the governed keys.");
  }
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function digestProposal(proposal) {
  return createHash("sha256").update(JSON.stringify(proposal), "utf8").digest("hex");
}

/**
 * Validates a proposed metric-specific lifecycle policy. This is a proposal
 * contract only: it does not make the policy active or change population
 * evaluation. The caller must supply proposer identity from a verified,
 * server-side principal, never from browser input.
 */
export function validateMetricLifecyclePolicyProposal(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("MOAT_LIFECYCLE_POLICY_INPUT_INVALID", "A lifecycle policy proposal is required.");
  }
  exactKeys(input, [
    "proposalId", "policyId", "version", "tenantId", "metricId", "calculationVersion",
    "sourceSystem", "contractId", "contractVersion", "proposerUserId", "proposedAt",
    "rationale", "deletionRules", "deletionRationales", "mergeRule"
  ], "proposal");
  const deletionInput = input.deletionRules;
  const deletionRationaleInput = input.deletionRationales;
  exactKeys(deletionInput, DELETION_REASON_CATEGORIES, "deletionRules");
  exactKeys(deletionRationaleInput, DELETION_REASON_CATEGORIES, "deletionRationales");
  const deletionRules = {};
  const deletionRationales = {};
  for (const reason of DELETION_REASON_CATEGORIES) {
    const action = requiredText(deletionInput[reason], "deletionRules." + reason, 40);
    if (!DELETION_ACTIONS.has(action)) {
      fail("MOAT_LIFECYCLE_POLICY_ACTION_INVALID", "The deletion action for " + reason + " is not recognised.");
    }
    if (reason === "privacy_erasure" && action !== "privacy_review_required") {
      fail("MOAT_LIFECYCLE_POLICY_PRIVACY_OVERRIDE", "Privacy erasure must require a separate privacy-authority decision; it cannot be treated as an ordinary metric exclusion or preservation rule.");
    }
    if (reason === "unknown" && action !== "block_measurement") {
      fail("MOAT_LIFECYCLE_POLICY_UNKNOWN_REASON", "Unknown deletion reasons must block measurement until classified.");
    }
    if (reason === "customer_requested_removal" && action !== "block_measurement") {
      fail("MOAT_LIFECYCLE_POLICY_CUSTOMER_REQUEST_BLOCK", "Customer-requested removals must block measurement until classified against the applicable privacy and metric rules.");
    }
    if (reason !== "privacy_erasure" && action === "privacy_review_required") {
      fail("MOAT_LIFECYCLE_POLICY_ACTION_INVALID", "Privacy review is reserved for the privacy_erasure category.");
    }
    deletionRules[reason] = action;
    deletionRationales[reason] = requiredText(deletionRationaleInput[reason], "deletionRationales." + reason, 1000);
  }

  const mergeInput = input.mergeRule;
  exactKeys(mergeInput, ["unitOfAnalysis", "treatment", "unresolvedTargetAction", "rationale"], "mergeRule");
  const unitOfAnalysis = requiredText(mergeInput.unitOfAnalysis, "mergeRule.unitOfAnalysis", 40);
  const treatment = requiredText(mergeInput.treatment, "mergeRule.treatment", 40);
  const unresolvedTargetAction = requiredText(mergeInput.unresolvedTargetAction, "mergeRule.unresolvedTargetAction", 40);
  const mergeRationale = requiredText(mergeInput.rationale, "mergeRule.rationale", 1000);
  if (!MERGE_GRAINS.has(unitOfAnalysis) || !MERGE_TREATMENTS.has(treatment) ||
      unresolvedTargetAction !== "block_measurement") {
    fail("MOAT_LIFECYCLE_POLICY_MERGE_RULE_INVALID", "Merge grain, treatment or unresolved-target action is not supported.");
  }
  const compatibleTreatment = {
    source_record: "preserve_source_records",
    canonical_entity: "collapse_to_canonical",
    business_event: "block_measurement"
  };
  if (compatibleTreatment[unitOfAnalysis] !== treatment) {
    fail("MOAT_LIFECYCLE_POLICY_MERGE_GRAIN_MISMATCH", "The merge treatment does not match the declared unit of analysis; business-event grain remains blocked until an event-identity contract exists.");
  }

  const proposal = {
    proposalId: requiredText(input.proposalId, "proposalId", 128),
    policyId: requiredText(input.policyId, "policyId", 128),
    version: positiveInteger(input.version, "version"),
    tenantId: requiredText(input.tenantId, "tenantId", 128),
    metricId: requiredText(input.metricId, "metricId", 100),
    calculationVersion: requiredText(input.calculationVersion, "calculationVersion", 100),
    sourceSystem: requiredText(input.sourceSystem, "sourceSystem", 120),
    contractId: requiredText(input.contractId, "contractId", 128),
    contractVersion: requiredText(input.contractVersion, "contractVersion", 100),
    proposerUserId: requiredText(input.proposerUserId, "proposerUserId", 128),
    proposedAt: isoDateTime(input.proposedAt, "proposedAt"),
    rationale: requiredText(input.rationale, "rationale", 2000),
    deletionRules: Object.freeze(deletionRules),
    deletionRationales: Object.freeze(deletionRationales),
    mergeRule: Object.freeze({ unitOfAnalysis, treatment, unresolvedTargetAction, rationale: mergeRationale }),
    status: "pending_review"
  };
  const proposalDigest = digestProposal(proposal);
  return freezeDeep({ ...proposal, proposalDigest });
}

/**
 * Produces a review decision bound to the exact proposal digest. Approval
 * requires governed evidence and a reviewer distinct from the proposer.
 * This pure validator is not an authenticated reviewer-authority service or
 * durable decision store; callers must establish those controls separately.
 */
export function validateMetricLifecyclePolicyReview({ proposal, proposalDigest, reviewerUserId, decision, rationale, evidence = [], decidedAt } = {}) {
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) ||
      proposal.status !== "pending_review" || typeof proposal.proposalDigest !== "string") {
    fail("MOAT_LIFECYCLE_POLICY_PROPOSAL_INVALID", "A validated pending lifecycle policy proposal is required.");
  }
  const revalidated = validateMetricLifecyclePolicyProposal({
    proposalId: proposal.proposalId,
    policyId: proposal.policyId,
    version: proposal.version,
    tenantId: proposal.tenantId,
    metricId: proposal.metricId,
    calculationVersion: proposal.calculationVersion,
    sourceSystem: proposal.sourceSystem,
    contractId: proposal.contractId,
    contractVersion: proposal.contractVersion,
    proposerUserId: proposal.proposerUserId,
    proposedAt: proposal.proposedAt,
    rationale: proposal.rationale,
    deletionRules: proposal.deletionRules,
    deletionRationales: proposal.deletionRationales,
    mergeRule: proposal.mergeRule
  });
  if (proposalDigest !== proposal.proposalDigest || revalidated.proposalDigest !== proposal.proposalDigest) {
    fail("MOAT_LIFECYCLE_POLICY_DIGEST_MISMATCH", "The review must reference the unchanged, validated proposal digest.");
  }
  const reviewer = requiredText(reviewerUserId, "reviewerUserId", 128);
  if (reviewer === proposal.proposerUserId) {
    fail("MOAT_LIFECYCLE_POLICY_SELF_REVIEW", "The policy proposer cannot review their own proposal.");
  }
  if (!["approve", "reject"].includes(decision)) {
    fail("MOAT_LIFECYCLE_POLICY_DECISION_INVALID", "A policy review decision must be approve or reject.");
  }
  const reviewedEvidence = validateGovernedEvidenceReferences(evidence, "lifecyclePolicyReview.evidence");
  if (decision === "approve" && reviewedEvidence.length === 0) {
    fail("MOAT_LIFECYCLE_POLICY_EVIDENCE_REQUIRED", "Approving a lifecycle policy requires governed evidence for its source semantics and metric treatment.");
  }
  if (reviewedEvidence.some(item => item.sourceOwner !== proposal.tenantId || item.sourceSystem !== proposal.sourceSystem)) {
    fail("MOAT_LIFECYCLE_POLICY_EVIDENCE_SCOPE_MISMATCH", "Lifecycle policy review evidence must belong to the proposal tenant and source system.");
  }
  return freezeDeep({
    policyId: proposal.policyId,
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    tenantId: proposal.tenantId,
    metricId: proposal.metricId,
    calculationVersion: proposal.calculationVersion,
    decision,
    status: decision === "approve" ? "approved" : "rejected",
    proposerUserId: proposal.proposerUserId,
    reviewerUserId: reviewer,
    rationale: requiredText(rationale, "rationale", 2000),
    evidence: reviewedEvidence,
    decidedAt: isoDateTime(decidedAt, "decidedAt")
  });
}
