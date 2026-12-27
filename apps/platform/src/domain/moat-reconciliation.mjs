import { DomainError } from "./enquiries.mjs";
import { validateEvidenceVerification, validateMetricObservation } from "./moat-verification.mjs";

function fail(code, message) { throw new DomainError(code, message); }
function requiredText(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) fail("METRIC_RECONCILIATION_POLICY_INVALID", field + " is required.");
  return value.trim();
}

/**
 * Reconciles independently sourced observations under an explicit, versioned policy.
 * It reports agreement/completeness; it does not average sources or establish causality.
 */
export function reconcileMetricObservations({ observations, policy, evidenceVerifications = [] }) {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) fail("METRIC_RECONCILIATION_POLICY_REQUIRED", "An explicit reconciliation policy is required.");
  const policyVersion = requiredText(policy.version, "policy.version", 80);
  const asOf = requiredText(policy.asOf, "policy.asOf", 80);
  const asOfMs = Date.parse(asOf);
  if (!Number.isFinite(asOfMs) || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(asOf)) fail("METRIC_RECONCILIATION_POLICY_INVALID", "policy.asOf must include an explicit timezone.");
  const maxAgeSeconds = policy.maxAgeSeconds;
  const absoluteTolerance = policy.absoluteTolerance;
  const relativeTolerance = policy.relativeTolerance;
  if (!Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 0 ||
      typeof absoluteTolerance !== "number" || !Number.isFinite(absoluteTolerance) || absoluteTolerance < 0 ||
      typeof relativeTolerance !== "number" || !Number.isFinite(relativeTolerance) || relativeTolerance < 0) {
    fail("METRIC_RECONCILIATION_POLICY_INVALID", "Freshness and numeric tolerances must be explicit non-negative values.");
  }
  if (!Array.isArray(policy.expectedSourceSystems) || policy.expectedSourceSystems.length < 1 || policy.expectedSourceSystems.length > 30) {
    fail("METRIC_RECONCILIATION_POLICY_INVALID", "At least one expected source system is required.");
  }
  const expected = policy.expectedSourceSystems.map((item, index) => requiredText(item, "policy.expectedSourceSystems[" + index + "]", 120)).sort();
  if (new Set(expected).size !== expected.length) fail("METRIC_RECONCILIATION_POLICY_INVALID", "Expected source systems must be unique.");
  if (!Array.isArray(observations) || observations.length < 1 || observations.length > 30) fail("METRIC_OBSERVATIONS_INVALID", "Provide 1 to 30 source observations.");

  const validated = observations.map(item => validateMetricObservation(item));
  if (!Array.isArray(evidenceVerifications) || evidenceVerifications.length > 3000) fail("METRIC_EVIDENCE_VERIFICATIONS_INVALID", "Evidence verifications must be an array of at most 3000 results.");
  const verificationResults = evidenceVerifications.map(item => validateEvidenceVerification(item));
  if (new Set(verificationResults.map(item => item.evidenceRef)).size !== verificationResults.length) fail("METRIC_EVIDENCE_VERIFICATION_DUPLICATE", "Each evidence reference may have only one verification result.");
  const verificationByRef = new Map(verificationResults.map(item => [item.evidenceRef, item]));
  const unverifiedEvidenceRefs = [];
  for (const observation of validated) {
    for (const evidence of observation.evidence) {
      const verification = verificationByRef.get(evidence.ref);
      if (!verification || verification.outcome !== "verified") {
        unverifiedEvidenceRefs.push(evidence.ref);
        continue;
      }
      if (verification.expectedIntegrity.algorithm !== evidence.integrity.algorithm || verification.expectedIntegrity.digest !== evidence.integrity.digest) {
        fail("METRIC_EVIDENCE_VERIFICATION_REFERENCE_MISMATCH", "The verification result does not match the governed evidence integrity reference.");
      }
    }
  }
  const uniqueUnverifiedEvidenceRefs = [...new Set(unverifiedEvidenceRefs)].sort();
  if (new Set(validated.map(item => item.observationId)).size !== validated.length) fail("METRIC_OBSERVATION_DUPLICATE", "Observation IDs must be unique.");
  const first = validated[0];
  for (const item of validated) {
    if (item.metricId !== first.metricId || item.calculationVersion !== first.calculationVersion ||
        item.periodStart !== first.periodStart || item.periodEnd !== first.periodEnd || item.unit !== first.unit) {
      fail("METRIC_OBSERVATION_SCOPE_MISMATCH", "Observations must describe the same metric, calculation version, period and unit.");
    }
  }

  const bySource = new Map();
  for (const item of validated) {
    const sourceSystems = [...new Set(item.evidence.map(ref => ref.sourceSystem))];
    if (sourceSystems.length !== 1) fail("METRIC_OBSERVATION_SOURCE_AMBIGUOUS", "Each observation must identify exactly one source system.");
    const sourceSystem = sourceSystems[0];
    if (!expected.includes(sourceSystem)) fail("METRIC_OBSERVATION_SOURCE_UNEXPECTED", "An observation came from a source outside the reconciliation policy.");
    if (bySource.has(sourceSystem)) fail("METRIC_OBSERVATION_SOURCE_DUPLICATE", "Only one observation per source system is allowed in a reconciliation set.");
    bySource.set(sourceSystem, item);
  }

  const missingSourceSystems = expected.filter(source => !bySource.has(source));
  const staleSourceSystems = [];
  for (const [source, item] of bySource) {
    const ageMs = asOfMs - Date.parse(item.measuredAt);
    if (ageMs < 0 || ageMs > maxAgeSeconds * 1000) staleSourceSystems.push(source);
  }
  staleSourceSystems.sort();

  const values = [...bySource.entries()].map(([sourceSystem, item]) => ({ sourceSystem, value: item.value })).sort((a,b) => a.sourceSystem < b.sourceSystem ? -1 : a.sourceSystem > b.sourceSystem ? 1 : 0);
  const minValue = Math.min(...values.map(item => item.value));
  const maxValue = Math.max(...values.map(item => item.value));
  const spread = maxValue - minValue;
  const scale = Math.max(Math.abs(minValue), Math.abs(maxValue));
  const withinTolerance = spread <= absoluteTolerance || (scale > 0 && spread / scale <= relativeTolerance);
  const sourceConflict = values.length > 1 && !withinTolerance;
  const upstreamConflict = validated.some(item => item.reconciliationState === "conflict");
  const upstreamIncomplete = validated.some(item => item.reconciliationState !== "reconciled");
  const state = sourceConflict || upstreamConflict ? "conflict" :
    (missingSourceSystems.length > 0 || staleSourceSystems.length > 0 || upstreamIncomplete || uniqueUnverifiedEvidenceRefs.length > 0 ? "partial" : "reconciled");

  return Object.freeze({
    metricId: first.metricId,
    calculationVersion: first.calculationVersion,
    periodStart: first.periodStart,
    periodEnd: first.periodEnd,
    unit: first.unit,
    policyVersion,
    asOf: new Date(asOfMs).toISOString(),
    state,
    sourceCount: values.length,
    expectedSourceCount: expected.length,
    missingSourceSystems: Object.freeze(missingSourceSystems),
    staleSourceSystems: Object.freeze(staleSourceSystems),
    unverifiedEvidenceRefs: Object.freeze(uniqueUnverifiedEvidenceRefs),
    sourceValues: Object.freeze(values.map(item => Object.freeze(item))),
    minimumValue: minValue,
    maximumValue: maxValue,
    spread,
    toleranceSatisfied: withinTolerance,
    limitations: "Source observations are compared under the declared policy. A reconciled result requires a supplied verified evidence envelope for every governed evidence reference, but this function does not itself retrieve or hash source bytes, establish legal rights, enforce retention, prove population completeness, establish causal attribution or validate the correctness of upstream calculations."
  });
}
