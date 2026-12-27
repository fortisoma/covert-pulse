import test from "node:test";
import assert from "node:assert/strict";
import { validateEvidenceVerification, validateMetricObservation } from "./moat-verification.mjs";
const evidence = {ref:"evidence://tenant-a/response-events",evidenceType:"source_export",capturedAt:"2026-12-27T08:00:00Z",sourceSystem:"tenant-crm",sourceOwner:"tenant-a",rightsBasis:"tenant_provided",permittedPurpose:"Measure response performance.",retentionClass:"source_controlled",integrity:{algorithm:"sha256",digest:"a".repeat(64)}};
test("accepts a fully affirmative evidence verification envelope",()=>{const result=validateEvidenceVerification({evidenceRef:evidence.ref,verifierId:"adapter",checkedAt:"2026-12-27T08:10:00Z",outcome:"verified",sourceAvailable:true,digestMatched:true,rightsConfirmed:true,purposeAuthorised:true,retentionEnforceable:true,expectedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)},observedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)}});assert.equal(result.outcome,"verified");assert.ok(Object.isFrozen(result));});
test("rejects verified evidence when any required control is false",()=>assert.throws(()=>validateEvidenceVerification({evidenceRef:evidence.ref,verifierId:"adapter",checkedAt:"2026-12-27T08:10:00Z",outcome:"verified",sourceAvailable:true,digestMatched:true,rightsConfirmed:true,purposeAuthorised:false,retentionEnforceable:true,expectedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)},observedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)}}),{code:"EVIDENCE_VERIFICATION_INCOMPLETE"}));
test("requires reasons for non-verified outcomes",()=>assert.throws(()=>validateEvidenceVerification({evidenceRef:evidence.ref,verifierId:"adapter",checkedAt:"2026-12-27T08:10:00Z",outcome:"unavailable"}),{code:"EVIDENCE_VERIFICATION_REASON_REQUIRED"}));
function observation(overrides={}){return {observationId:"obs-001",metricId:"response-rate",calculationVersion:"1.0.0",periodStart:"2026-12-01T00:00:00Z",periodEnd:"2026-12-27T00:00:00Z",measuredAt:"2026-12-27T08:15:00Z",unit:"percentage",numeratorValue:80,denominatorValue:100,value:80,reconciliationState:"reconciled",evidence:[evidence],limitations:"Pilot cohort only.",...overrides};}
test("accepts a reconciled percentage observation with governed evidence",()=>assert.equal(validateMetricObservation(observation()).value,80));
test("rejects zero denominators and inconsistent percentage arithmetic",()=>{assert.throws(()=>validateMetricObservation(observation({denominatorValue:0})),{code:"METRIC_DENOMINATOR_INVALID"});assert.throws(()=>validateMetricObservation(observation({value:81})),{code:"METRIC_VALUE_MISMATCH"});});
test("requires an explanation for partial or conflicting reconciliation",()=>assert.throws(()=>validateMetricObservation(observation({reconciliationState:"conflict"})),{code:"METRIC_RECONCILIATION_RATIONALE_REQUIRED"}));
test("requires source evidence and a valid measurement period",()=>{assert.throws(()=>validateMetricObservation(observation({evidence:[]})),{code:"METRIC_EVIDENCE_REQUIRED"});assert.throws(()=>validateMetricObservation(observation({periodEnd:"2026-11-30T00:00:00Z"})),{code:"METRIC_PERIOD_INVALID"});});
test("rejects an unsupported metric observation unit",()=>assert.throws(()=>validateMetricObservation(observation({unit:"imaginary_unit"})),{code:"METRIC_UNIT_INVALID"}));

test("rejects observed source digests that differ from the governed reference",()=>assert.throws(()=>validateEvidenceVerification({
  evidenceRef:evidence.ref,verifierId:"adapter",checkedAt:"2026-12-27T08:10:00Z",outcome:"verified",
  sourceAvailable:true,digestMatched:true,rightsConfirmed:true,purposeAuthorised:true,retentionEnforceable:true,
  expectedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)},
  observedIntegrity:{algorithm:"sha256",digest:"b".repeat(64)}
}),{code:"EVIDENCE_VERIFICATION_INTEGRITY_MISMATCH"}));
