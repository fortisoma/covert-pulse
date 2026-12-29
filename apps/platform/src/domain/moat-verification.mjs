import { DomainError } from "./enquiries.mjs";
import { METRIC_UNITS, validateGovernedEvidenceReferences } from "./moat-measurements.mjs";

const VERIFICATION_OUTCOMES = Object.freeze(["verified", "rejected", "unavailable", "revoked"]);
const RECONCILIATION_STATES = Object.freeze(["reconciled", "partial", "unreconciled", "conflict"]);

function text(value, field, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  return value.trim();
}
function timestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with an explicit timezone.");
  return new Date(value).toISOString();
}
function finiteNonNegative(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new DomainError("MEASUREMENT_VALUE_INVALID", field + " must be a finite non-negative number.");
  return value;
}

/** Validates a trusted-adapter result envelope; it does not fetch or hash source bytes. */
export function validateEvidenceVerification(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new DomainError("VALIDATION_ERROR", "An evidence verification result is required.");
  const outcome = text(input.outcome, "outcome", 30);
  if (!VERIFICATION_OUTCOMES.includes(outcome)) throw new DomainError("EVIDENCE_VERIFICATION_OUTCOME_INVALID", "The evidence verification outcome is not recognised.");
  const common = {
    evidenceRef: text(input.evidenceRef, "evidenceRef"),
    verifierId: text(input.verifierId, "verifierId", 128),
    checkedAt: timestamp(input.checkedAt, "checkedAt"),
    outcome,
    reason: input.reason == null ? null : text(input.reason, "reason", 2000)
  };
  if (outcome === "verified") {
    if (input.sourceAvailable !== true || input.digestMatched !== true || input.rightsConfirmed !== true || input.purposeAuthorised !== true || input.retentionEnforceable !== true) {
      throw new DomainError("EVIDENCE_VERIFICATION_INCOMPLETE", "Verified evidence requires affirmative source, integrity, rights, purpose and retention checks.");
    }
    const algorithm = text(input.observedIntegrity?.algorithm, "observedIntegrity.algorithm", 16).toLowerCase();
    const digest = text(input.observedIntegrity?.digest, "observedIntegrity.digest", 256).toLowerCase();
    const expectedAlgorithm = text(input.expectedIntegrity?.algorithm, "expectedIntegrity.algorithm", 16).toLowerCase();
    const expectedDigest = text(input.expectedIntegrity?.digest, "expectedIntegrity.digest", 256).toLowerCase();
    const lengths = {sha256:64,sha384:96,sha512:128};
    for (const [name, value] of [["observed", digest], ["expected", expectedDigest]]) {
      const selectedAlgorithm = name === "observed" ? algorithm : expectedAlgorithm;
      if (!lengths[selectedAlgorithm] || !new RegExp("^[a-f0-9]{" + lengths[selectedAlgorithm] + "}$").test(value)) {
        throw new DomainError("EVIDENCE_VERIFICATION_INTEGRITY_INVALID", "Expected and observed integrity must contain supported digests.");
      }
    }
    if (algorithm !== expectedAlgorithm || digest !== expectedDigest) {
      throw new DomainError("EVIDENCE_VERIFICATION_INTEGRITY_MISMATCH", "Observed source integrity does not match the governed evidence reference.");
    }
    return Object.freeze({...common, expectedIntegrity:Object.freeze({algorithm:expectedAlgorithm,digest:expectedDigest}), observedIntegrity:Object.freeze({algorithm,digest}), sourceAvailable:true, digestMatched:true, rightsConfirmed:true, purposeAuthorised:true, retentionEnforceable:true});
  }
  if (!common.reason) throw new DomainError("EVIDENCE_VERIFICATION_REASON_REQUIRED", "Non-verified evidence outcomes require a reason.");
  return Object.freeze({...common, sourceAvailable:input.sourceAvailable === true});
}

/** Validates a measurement envelope; calculation and source reconciliation belong to a trusted adapter. */
export function validateMetricObservation(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new DomainError("VALIDATION_ERROR", "A metric observation is required.");
  const unit = text(input.unit, "unit", 40);
  if (!METRIC_UNITS.includes(unit)) throw new DomainError("METRIC_UNIT_INVALID", "The observation unit is not recognised.");
  const numerator = finiteNonNegative(input.numeratorValue, "numeratorValue");
  const denominator = input.denominatorValue == null ? null : finiteNonNegative(input.denominatorValue, "denominatorValue");
  const value = finiteNonNegative(input.value, "value");
  if (unit === "percentage") {
    if (denominator === null || denominator === 0) throw new DomainError("METRIC_DENOMINATOR_INVALID", "Percentage observations require a denominator greater than zero.");
    if (Math.abs(value - numerator / denominator * 100) > 0.000001) throw new DomainError("METRIC_VALUE_MISMATCH", "The recorded percentage does not match its numerator and denominator.");
  }
  const state = text(input.reconciliationState, "reconciliationState", 30);
  if (!RECONCILIATION_STATES.includes(state)) throw new DomainError("METRIC_RECONCILIATION_STATE_INVALID", "The reconciliation state is not recognised.");
  const evidence = validateGovernedEvidenceReferences(input.evidence ?? [], "observation.evidence");
  if (evidence.length === 0) throw new DomainError("METRIC_EVIDENCE_REQUIRED", "A metric observation requires governed source evidence.");
  const rationale = input.reconciliationRationale == null ? null : text(input.reconciliationRationale, "reconciliationRationale", 2000);
  if (state !== "reconciled" && !rationale) throw new DomainError("METRIC_RECONCILIATION_RATIONALE_REQUIRED", "An incomplete or conflicting reconciliation requires an explanation.");
  if (state === "reconciled" && rationale) throw new DomainError("METRIC_RECONCILIATION_INVALID", "A reconciled observation must not carry an unresolved reconciliation rationale.");
  const periodStart = timestamp(input.periodStart, "periodStart");
  const periodEnd = timestamp(input.periodEnd, "periodEnd");
  if (Date.parse(periodEnd) <= Date.parse(periodStart)) throw new DomainError("METRIC_PERIOD_INVALID", "periodEnd must be later than periodStart.");
  return Object.freeze({
    observationId:text(input.observationId,"observationId",128), metricId:text(input.metricId,"metricId",100),
    calculationVersion:text(input.calculationVersion,"calculationVersion",80), periodStart, periodEnd,
    measuredAt:timestamp(input.measuredAt,"measuredAt"), unit, numeratorValue:numerator,
    denominatorValue:denominator, value, reconciliationState:state, reconciliationRationale:rationale,
    evidence, limitations:text(input.limitations,"limitations",4000)
  });
}
export const EVIDENCE_VERIFICATION_OUTCOMES = VERIFICATION_OUTCOMES;
export const METRIC_RECONCILIATION_STATES = RECONCILIATION_STATES;
