import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";
import { createGovernedEvidenceVerifier } from "./governed-evidence-verifier.mjs";

const tenantId="11111111-1111-4111-8111-111111111111";
const userId="22222222-2222-4222-8222-222222222222";
const bytes=Buffer.from("tenant-owned source export: response events");
const digest=createHash("sha256").update(bytes).digest("hex");
const evidence={
  ref:"evidence://crm/exports/response-events-2026-12",
  evidenceType:"source_export",
  capturedAt:"2026-12-27T08:00:00Z",
  sourceSystem:"crm",
  sourceOwner:"tenant-owned",
  rightsBasis:"tenant_provided",
  permittedPurpose:"Measure lead response performance.",
  retentionClass:"source_controlled",
  integrity:{algorithm:"sha256",digest}
};
async function verifiedPrincipal() {
  const resolver=createTenantPrincipalResolver({
    sessionVerifier:{verify:async token=>({issuer:"https://identity.example",subject:"subject-1",expiresAt:Date.parse("2027-01-01T00:00:00Z")})},
    membershipDirectory:{resolveActiveMembership:async()=>({userId,tenantId,role:"tenant_owner"})},
    clock:()=>Date.parse("2026-12-27T08:00:00Z")
  });
  return resolver.resolve({sessionToken:"opaque-session",requestedTenantId:tenantId});
}
function governance(decision={}) {
  return {evaluateEvidence:async()=>({
    allowed:true,rightsConfirmed:true,purposeAuthorised:true,retentionEnforceable:true,
    policyVersion:"evidence-policy-1.0.0",decisionId:"gov-decision-001",...decision
  })};
}
const fixedClock=()=>new Date("2026-12-27T09:00:00Z");

test("hashes bytes fetched by the registered adapter and verifies tenant and governance controls",async()=>{
  const principal=await verifiedPrincipal();
  let received;
  const verifier=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async input=>{received=input;return {available:true,tenantId,bytes};}}},
    governancePolicy:governance(),
    verifierId:"cp-evidence-verifier",
    clock:fixedClock
  });
  const result=await verifier.verify({principal,evidence,purpose:evidence.permittedPurpose});
  assert.equal(result.outcome,"verified");
  assert.equal(result.digestMatched,true);
  assert.deepEqual(result.observedIntegrity,{algorithm:"sha256",digest});
  assert.equal(result.governancePolicyVersion,"evidence-policy-1.0.0");
  assert.equal(received.tenantId,tenantId);
  assert.equal(received.userId,userId);
  assert.equal(received.evidenceRef,evidence.ref);
});

test("rejects a caller-supplied principal that did not cross the session boundary",async()=>{
  const verifier=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>({available:true,tenantId,bytes})}},
    governancePolicy:governance(),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  await assert.rejects(()=>verifier.verify({principal:{tenantId,userId},evidence,purpose:evidence.permittedPurpose}),{code:"AUTHENTICATION_REQUIRED"});
});

test("rejects cross-tenant adapter results and mismatched evidence bytes",async()=>{
  const principal=await verifiedPrincipal();
  const crossTenant=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>({available:true,tenantId:"33333333-3333-4333-8333-333333333333",bytes})}},
    governancePolicy:governance(),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  await assert.rejects(()=>crossTenant.verify({principal,evidence,purpose:evidence.permittedPurpose}),{code:"EVIDENCE_TENANT_SCOPE_MISMATCH"});
  const tampered=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>({available:true,tenantId,bytes:Buffer.from("different bytes")})}},
    governancePolicy:governance(),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  const result=await tampered.verify({principal,evidence,purpose:evidence.permittedPurpose});
  assert.equal(result.outcome,"rejected");
  assert.equal(result.digestMatched,undefined);
});

test("fails closed for unavailable sources and unavailable or negative governance decisions",async()=>{
  const principal=await verifiedPrincipal();
  const offline=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>({available:false})}},
    governancePolicy:governance(),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  assert.equal((await offline.verify({principal,evidence,purpose:evidence.permittedPurpose})).outcome,"unavailable");
  const denied=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>({available:true,tenantId,bytes})}},
    governancePolicy:governance({allowed:false}),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  assert.equal((await denied.verify({principal,evidence,purpose:evidence.permittedPurpose})).outcome,"rejected");
});

test("requires exact declared purpose and registered server-side source adapter",async()=>{
  const principal=await verifiedPrincipal();
  const verifier=createGovernedEvidenceVerifier({
    sourceAdapters:{},
    governancePolicy:governance(),verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  await assert.rejects(()=>verifier.verify({principal,evidence,purpose:"Unrelated purpose"}),{code:"EVIDENCE_PURPOSE_MISMATCH"});
  await assert.rejects(()=>verifier.verify({principal,evidence,purpose:evidence.permittedPurpose}),{code:"EVIDENCE_SOURCE_NOT_REGISTERED"});
});

test("does not retrieve source bytes until the governance preflight authorises access",async()=>{
  const principal=await verifiedPrincipal();
  let reads=0;
  const verifier=createGovernedEvidenceVerifier({
    sourceAdapters:{crm:{readEvidence:async()=>{reads++;return {available:true,tenantId,bytes};}}},
    governancePolicy:{evaluateEvidence:async({stage})=>stage==="preflight"
      ? {allowed:false,rightsConfirmed:false,purposeAuthorised:false,retentionEnforceable:false}
      : {allowed:true,rightsConfirmed:true,purposeAuthorised:true,retentionEnforceable:true,policyVersion:"p",decisionId:"d"}},
    verifierId:"cp-evidence-verifier",clock:fixedClock
  });
  const result=await verifier.verify({principal,evidence,purpose:evidence.permittedPurpose});
  assert.equal(result.outcome,"rejected");
  assert.equal(reads,0);
});
