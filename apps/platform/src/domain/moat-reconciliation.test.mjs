import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMetricObservations } from "./moat-reconciliation.mjs";

function observation({id, source, value, state = "reconciled", rationale = null, measuredAt = "2026-12-27T08:00:00Z"} = {}) {
  return {
    observationId: id, metricId: "lead-response", calculationVersion: "1.0.0",
    periodStart: "2026-12-01T00:00:00Z", periodEnd: "2026-12-27T00:00:00Z",
    measuredAt, unit: "percentage", numeratorValue: value, denominatorValue: 100, value,
    reconciliationState: state, reconciliationRationale: rationale,
    evidence: [{
      ref: "evidence://" + source + "/response-events", evidenceType: "source_export",
      capturedAt: "2026-12-27T08:00:00Z", sourceSystem: source, sourceOwner: "tenant-owned",
      rightsBasis: "tenant_provided", permittedPurpose: "Measure response performance.",
      retentionClass: "source_controlled", integrity: {algorithm:"sha256",digest:"a".repeat(64)}
    }],
    limitations: "Pilot cohort only."
  };
}
function verification(source, outcome = "verified") {
  const base = {evidenceRef:"evidence://" + source + "/response-events",verifierId:"trusted-adapter",checkedAt:"2026-12-27T08:30:00Z",outcome};
  if (outcome !== "verified") return {...base,reason:"Source evidence is not currently verifiable."};
  return {...base,sourceAvailable:true,digestMatched:true,rightsConfirmed:true,purposeAuthorised:true,retentionEnforceable:true,
    expectedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)},observedIntegrity:{algorithm:"sha256",digest:"a".repeat(64)}};
}
const verifiedBoth = [verification("crm"),verification("telephony")];
const policy = {version:"reconcile-1.0.0",asOf:"2026-12-27T09:00:00Z",maxAgeSeconds:7200,absoluteTolerance:1,relativeTolerance:0.01,expectedSourceSystems:["crm","telephony"]};

test("reconciles complete, fresh, verified source observations within declared tolerance", () => {
  const result = reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"obs-2",source:"telephony",value:80.5}),observation({id:"obs-1",source:"crm",value:80})
  ]});
  assert.equal(result.state,"reconciled");
  assert.equal(result.sourceCount,2);
  assert.equal(result.toleranceSatisfied,true);
  assert.deepEqual(result.sourceValues.map(item=>item.sourceSystem),["crm","telephony"]);
  assert.deepEqual(result.unverifiedEvidenceRefs,[]);
  assert.ok(Object.isFrozen(result));
});

test("marks missing and stale sources partial", () => {
  const missing=reconcileMetricObservations({policy,evidenceVerifications:[verification("crm")],observations:[observation({id:"obs-1",source:"crm",value:80})]});
  assert.equal(missing.state,"partial");
  assert.deepEqual(missing.missingSourceSystems,["telephony"]);
  const stale=reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"obs-1",source:"crm",value:80,measuredAt:"2026-12-27T01:00:00Z"}),
    observation({id:"obs-2",source:"telephony",value:80})
  ]});
  assert.equal(stale.state,"partial");
  assert.deepEqual(stale.staleSourceSystems,["crm"]);
});

test("marks divergent independent values as conflict under explicit tolerance", () => {
  const result=reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"obs-1",source:"crm",value:70}),observation({id:"obs-2",source:"telephony",value:85})
  ]});
  assert.equal(result.state,"conflict");
  assert.equal(result.toleranceSatisfied,false);
  assert.equal(result.spread,15);
});

test("rejects duplicate observation IDs and duplicate source submissions", () => {
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"same",source:"crm",value:80}),observation({id:"same",source:"telephony",value:80})
  ]}),{code:"METRIC_OBSERVATION_DUPLICATE"});
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:[verification("crm")],observations:[
    observation({id:"one",source:"crm",value:80}),observation({id:"two",source:"crm",value:80})
  ]}),{code:"METRIC_OBSERVATION_SOURCE_DUPLICATE"});
});

test("rejects mismatched scope, unexpected sources and ambiguous source evidence", () => {
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"one",source:"crm",value:80}),{...observation({id:"two",source:"telephony",value:80}),periodEnd:"2026-12-26T00:00:00Z"}
  ]}),{code:"METRIC_OBSERVATION_SCOPE_MISMATCH"});
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:[verification("unknown")],observations:[
    observation({id:"one",source:"unknown",value:80})
  ]}),{code:"METRIC_OBSERVATION_SOURCE_UNEXPECTED"});
  const ambiguous=observation({id:"one",source:"crm",value:80});
  ambiguous.evidence.push({...ambiguous.evidence[0],ref:"evidence://telephony/second",sourceSystem:"telephony"});
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[ambiguous]}),{code:"METRIC_OBSERVATION_SOURCE_AMBIGUOUS"});
});

test("requires explicit policy and preserves upstream incomplete states", () => {
  assert.throws(()=>reconcileMetricObservations({policy:{...policy,absoluteTolerance:undefined},observations:[observation({id:"one",source:"crm",value:80})]}),{code:"METRIC_RECONCILIATION_POLICY_INVALID"});
  const result=reconcileMetricObservations({policy,evidenceVerifications:verifiedBoth,observations:[
    observation({id:"one",source:"crm",value:80,state:"partial",rationale:"One source has an incomplete population."}),
    observation({id:"two",source:"telephony",value:80})
  ]});
  assert.equal(result.state,"partial");
});

test("does not report reconciliation when governed evidence is missing or unavailable", () => {
  const missing=reconcileMetricObservations({policy,observations:[
    observation({id:"one",source:"crm",value:80}),observation({id:"two",source:"telephony",value:80})
  ]});
  assert.equal(missing.state,"partial");
  assert.equal(missing.unverifiedEvidenceRefs.length,2);
  const unavailable=reconcileMetricObservations({policy,evidenceVerifications:[verification("crm"),verification("telephony","unavailable")],observations:[
    observation({id:"one",source:"crm",value:80}),observation({id:"two",source:"telephony",value:80})
  ]});
  assert.equal(unavailable.state,"partial");
  assert.deepEqual(unavailable.unverifiedEvidenceRefs,["evidence://telephony/response-events"]);
});

test("rejects a verification envelope bound to a different evidence digest", () => {
  const wrong=verification("crm");
  wrong.expectedIntegrity={algorithm:"sha256",digest:"b".repeat(64)};
  wrong.observedIntegrity={algorithm:"sha256",digest:"b".repeat(64)};
  assert.throws(()=>reconcileMetricObservations({policy,evidenceVerifications:[wrong],observations:[
    observation({id:"one",source:"crm",value:80})
  ]}),{code:"METRIC_EVIDENCE_VERIFICATION_REFERENCE_MISMATCH"});
});
