/**
 * Deep Moat Engineering domain contract.
 *
 * This module validates assessment and maturity-decision payloads only.
 * It does not persist records, authorise reviewers, establish evidence truth,
 * or make the platform operational. Callers must supply an authenticated
 * tenant-scoped repository and a separately approved review authority.
 */
import { DomainError } from "./enquiries.mjs";
import { validateGovernedEvidenceReferences, validateMetricDefinitions } from "./moat-measurements.mjs";

export const MOAT_DOMAINS = Object.freeze([
  "D01_STRATEGIC_POSITIONING", "D02_ARCHITECTURE", "D03_INTELLIGENCE",
  "D04_KNOWLEDGE", "D05_DATA", "D06_TECHNOLOGY", "D07_INTELLECTUAL_PROPERTY",
  "D08_CAPABILITY", "D09_JUDGEMENT_DECISION", "D10_EXECUTION_OPERATIONS",
  "D11_INNOVATION", "D12_PRODUCT_SERVICE", "D13_CUSTOMER_RELATIONSHIPS",
  "D14_INSTITUTIONAL_RELIANCE", "D15_BRAND_REPUTATION", "D16_DISTRIBUTION_ACCESS",
  "D17_NETWORK_ECOSYSTEM", "D18_ECONOMICS", "D19_LEARNING_FEEDBACK",
  "D20_ADAPTABILITY_RESILIENCE"
]);

export const MOAT_LIFECYCLE_STAGES = Object.freeze([
  "identify", "validate", "design", "engineer", "implement",
  "measure", "strengthen", "protect", "integrate", "compound"
]);

export const MOAT_MATURITY_LEVELS = Object.freeze([
  "unidentified", "identified", "designed", "prototype", "implemented",
  "operationally_validated", "commercially_validated", "defensible", "compounding"
]);

export const MOAT_REPLICATION_TESTS = Object.freeze([
  "feature", "component", "capability", "integration", "knowledge",
  "economics", "system", "time_to_replication", "substitution", "durability"
]);

const MAX_TEXT = 4000;

function requiredText(value, field, max = 240) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function textList(value, field, { min = 0, max = 20, itemMax = 240 } = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain " + min + " to " + max + " items.");
  }
  const items = value.map((item, index) => requiredText(item, field + "[" + index + "]", itemMax));
  if (new Set(items).size !== items.length) {
    throw new DomainError("VALIDATION_ERROR", field + " must not contain duplicates.");
  }
  return Object.freeze(items);
}

export function validateEvidenceReferences(value, field = "evidence") {
  if (!Array.isArray(value) || value.length > 100) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an array of at most 100 references.");
  }
  const refs = value.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new DomainError("VALIDATION_ERROR", field + "[" + index + "] must be an evidence reference.");
    }
    return Object.freeze({
      ref: requiredText(item.ref, field + "[" + index + "].ref", 500),
      evidenceType: requiredText(item.evidenceType, field + "[" + index + "].evidenceType", 80),
      capturedAt: validDateTime(item.capturedAt, field + "[" + index + "].capturedAt"),
      limitation: item.limitation == null ? null : requiredText(item.limitation, field + "[" + index + "].limitation", 500)
    });
  });
  if (new Set(refs.map(item => item.ref)).size !== refs.length) {
    throw new DomainError("VALIDATION_ERROR", field + " references must be unique.");
  }
  return Object.freeze(refs);
}

function replicationTests(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("VALIDATION_ERROR", "replicationTests must contain all ten replication tests.");
  }
  const result = {};
  for (const test of MOAT_REPLICATION_TESTS) {
    const entry = value[test];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new DomainError("VALIDATION_ERROR", "replicationTests." + test + " is required.");
    }
    const field = "replicationTests." + test;
    const status = requiredText(entry.status, field + ".status", 40);
    if (!["known", "unknown", "not_applicable"].includes(status)) {
      throw new DomainError("REPLICATION_STATUS_INVALID", field + ".status must be known, unknown or not_applicable.");
    }
    const researchQuestion = requiredText(entry.researchQuestion, field + ".researchQuestion", 1000);
    const subject = entry.subject == null ? null : requiredText(entry.subject, field + ".subject", 500);
    const assessment = requiredText(entry.assessment, field + ".assessment", 1000);
    const uncertainty = entry.uncertainty == null ? null : requiredText(entry.uncertainty, field + ".uncertainty", 1000);
    const evidence = validateGovernedEvidenceReferences(entry.evidence ?? [], field + ".evidence");
    const nextAction = requiredText(entry.nextAction, field + ".nextAction", 1000);
    const reviewerUserId = entry.reviewerUserId == null ? null : requiredText(entry.reviewerUserId, field + ".reviewerUserId", 128);
    if (status === "unknown" && !uncertainty) {
      throw new DomainError("REPLICATION_UNCERTAINTY_REQUIRED", field + ".uncertainty is required when status is unknown.");
    }
    if (status === "not_applicable" && !uncertainty) {
      throw new DomainError("REPLICATION_RATIONALE_REQUIRED", field + ".uncertainty must explain why the test is not applicable.");
    }
    result[test] = Object.freeze({ status, researchQuestion, subject, assessment, uncertainty, evidence, nextAction, reviewerUserId });
  }
  return Object.freeze(result);
}

function validDateTime(value, field) {
  const date = new Date(value);
  if (typeof value !== "string" || !value.trim() || Number.isNaN(date.valueOf()) || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value)) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with an explicit timezone.");
  }
  return date.toISOString();
}

/**
 * Validate and normalise an assessment draft.
 * The caller remains responsible for tenant ownership, identity, persistence,
 * approval and verification of every referenced evidence source.
 */
export function validateMoatAssessment(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", "An assessment object is required.");
  }
  const domains = textList(input.domainIds, "domainIds", { min: 1, max: 20, itemMax: 80 });
  if (domains.some(domain => !MOAT_DOMAINS.includes(domain))) {
    throw new DomainError("INVALID_MOAT_DOMAIN", "One or more moat domains are not recognised.");
  }
  const maturityLevel = input.maturityLevel;
  if (!Number.isInteger(maturityLevel) || maturityLevel < 0 || maturityLevel > 8) {
    throw new DomainError("INVALID_MATURITY_LEVEL", "maturityLevel must be an integer from 0 to 8.");
  }
  if (!MOAT_LIFECYCLE_STAGES.includes(input.lifecycleStage)) {
    throw new DomainError("INVALID_LIFECYCLE_STAGE", "lifecycleStage is not recognised.");
  }
  const evidence = validateGovernedEvidenceReferences(input.evidence ?? []);
  if (maturityLevel >= 3 && evidence.length === 0) {
    throw new DomainError("MATURITY_EVIDENCE_REQUIRED", "Prototype maturity and above require evidence references.");
  }
  const replication = replicationTests(input.replicationTests);
  const evidencePlan = input.evidencePlan;
  if (!evidencePlan || typeof evidencePlan !== "object" || Array.isArray(evidencePlan)) {
    throw new DomainError("EVIDENCE_PLAN_REQUIRED", "evidencePlan must define required evidence, gaps, an accountable collector and a target review time.");
  }
  const cleanEvidencePlan = Object.freeze({
    required: textList(evidencePlan.required, "evidencePlan.required", { min: 1, max: 30, itemMax: 500 }),
    gaps: textList(evidencePlan.gaps ?? [], "evidencePlan.gaps", { max: 30, itemMax: 500 }),
    collectorUserId: requiredText(evidencePlan.collectorUserId, "evidencePlan.collectorUserId", 128),
    targetReviewAt: validDateTime(evidencePlan.targetReviewAt, "evidencePlan.targetReviewAt")
  });
  const metricDefinitions = validateMetricDefinitions(input.metricDefinitions);
  return Object.freeze({
    id: requiredText(input.id, "id", 128),
    tenantId: input.tenantId == null ? null : requiredText(input.tenantId, "tenantId", 128),
    scopeType: requiredText(input.scopeType, "scopeType", 80),
    scopeId: requiredText(input.scopeId, "scopeId", 128),
    title: requiredText(input.title, "title", 200),
    ownerUserId: requiredText(input.ownerUserId, "ownerUserId", 128),
    proposedAdvantage: requiredText(input.proposedAdvantage, "proposedAdvantage", MAX_TEXT),
    customerValue: requiredText(input.customerValue, "customerValue", MAX_TEXT),
    mechanism: requiredText(input.mechanism, "mechanism", MAX_TEXT),
    domainIds: domains,
    assets: textList(input.assets ?? [], "assets", { max: 50 }),
    dependencies: textList(input.dependencies ?? [], "dependencies", { max: 50 }),
    replicationTests: replication,
    evidencePlan: cleanEvidencePlan,
    metricDefinitions,
    economicHypothesis: requiredText(input.economicHypothesis, "economicHypothesis", MAX_TEXT),
    investment: requiredText(input.investment, "investment", 1000),
    risks: textList(input.risks ?? [], "risks", { max: 50 }),
    verificationMethod: requiredText(input.verificationMethod, "verificationMethod", MAX_TEXT),
    evidence,
    lifecycleStage: input.lifecycleStage,
    maturityLevel,
    maturityRationale: requiredText(input.maturityRationale, "maturityRationale", MAX_TEXT),
    nextAction: requiredText(input.nextAction, "nextAction", 1000),
    reviewAt: validDateTime(input.reviewAt, "reviewAt")
  });
}

/**
 * Validate a one-level maturity proposal. Approval and evidence authenticity
 * must be checked by a separate authorised review workflow.
 */
export function validateMaturityPromotion(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", "A maturity decision is required.");
  }
  const { currentLevel, proposedLevel } = input;
  if (!Number.isInteger(currentLevel) || currentLevel < 0 || currentLevel > 8 ||
      !Number.isInteger(proposedLevel) || proposedLevel < 0 || proposedLevel > 8) {
    throw new DomainError("INVALID_MATURITY_LEVEL", "Maturity levels must be integers from 0 to 8.");
  }
  if (proposedLevel !== currentLevel + 1) {
    throw new DomainError("MATURITY_STEP_REQUIRED", "Maturity must advance one level at a time.");
  }
  const evidence = validateGovernedEvidenceReferences(input.evidence ?? []);
  if (proposedLevel >= 3 && evidence.length === 0) {
    throw new DomainError("MATURITY_EVIDENCE_REQUIRED", "This maturity level requires evidence references.");
  }
  if (proposedLevel >= 6 && !input.customerEvidenceConfirmed) {
    throw new DomainError("CUSTOMER_EVIDENCE_REQUIRED", "Commercial validation requires confirmed customer-value evidence.");
  }
  if (proposedLevel >= 6 && !input.economicEvidenceConfirmed) {
    throw new DomainError("ECONOMIC_EVIDENCE_REQUIRED", "Commercial validation requires confirmed economic-contribution evidence.");
  }
  if (proposedLevel >= 7 && !input.replicationEvidenceConfirmed) {
    throw new DomainError("REPLICATION_EVIDENCE_REQUIRED", "Defensible maturity requires reviewed replication or substitution evidence.");
  }
  if (proposedLevel >= 8 && !input.compoundingEvidenceConfirmed) {
    throw new DomainError("COMPOUNDING_EVIDENCE_REQUIRED", "Compounding maturity requires evidence of improvement through use.");
  }
  return Object.freeze({
    currentLevel,
    proposedLevel,
    evidence,
    rationale: requiredText(input.rationale, "rationale", MAX_TEXT),
    customerEvidenceConfirmed: input.customerEvidenceConfirmed === true,
    economicEvidenceConfirmed: input.economicEvidenceConfirmed === true,
    replicationEvidenceConfirmed: input.replicationEvidenceConfirmed === true,
    compoundingEvidenceConfirmed: input.compoundingEvidenceConfirmed === true
  });
}
