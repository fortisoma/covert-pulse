import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";
import { createGovernedMetricMeasurementService } from "./governed-metric-measurement-service.mjs";
import { calculateSourceSelectionContractDigest } from "../domain/moat-source-selection.mjs";
import { calculateSourceRecordIdsDigest } from "./source-export-attestation-verifier.mjs";
import { calculateSourcePageChainDigest } from "../domain/moat-source-page-chain.mjs";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const purpose = "Measure lead response performance.";
const definition = {
  metricId: "lead-response", name: "Lead response", intent: "Measure timely responses.",
  numerator: "Eligible enquiries responded to within target.", denominator: "All eligible enquiries.",
  population: "All eligible enquiries in the requested period.",
  window: { type: "calendar", length: 30, unit: "days" }, exclusions: ["Test records"],
  source: "Tenant CRM and telephony", calculationVersion: "1.0.0", unit: "percentage",
  direction: "increase", limitations: "Adapter completeness applies."
};
const periodStart = "2026-12-01T00:00:00.000Z";
const periodEnd = "2026-12-27T00:00:00.000Z";
const policy = {
  version: "reconcile-1.0.0", asOf: "2026-12-27T09:00:00Z", maxAgeSeconds: 7200,
  absoluteTolerance: 1, relativeTolerance: 0.01, expectedSourceSystems: ["crm", "telephony"]
};
async function principal() {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { verify: async () => ({ issuer: "https://identity.example", subject: "subject-1", expiresAt: Date.parse("2027-01-01T00:00:00Z") }) },
    membershipDirectory: { resolveActiveMembership: async () => ({ userId, tenantId, role: "tenant_owner" }) },
    clock: () => Date.parse("2026-12-27T08:00:00Z")
  });
  return resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId });
}
function evidence(sourceSystem, exportDigest) {
  return {
    ref: "evidence://" + sourceSystem + "/response-events", evidenceType: "source_export",
    capturedAt: "2026-12-27T08:30:00Z", sourceSystem, sourceOwner: "tenant-owned",
    rightsBasis: "tenant_provided", permittedPurpose: purpose, retentionClass: "source_controlled",
    integrity: { algorithm: "sha256", digest: exportDigest }
  };
}
function selectionContract(sourceSystem) {
  return {
    contractId: sourceSystem + "-lead-response-population",
    version: "1.0.0",
    sourceSystem,
    metricId: "lead-response",
    timezone: "Europe/London",
    fields: { recordId: "id", timestamp: "createdAt", status: "status", deletedAt: "deletedAt", mergedInto: "mergedInto" },
    factFields: { numerator: "respondedWithinTarget" },
    intervalBoundary: "[start,end)",
    deletedRecordPolicy: "exclude",
    mergedRecordPolicy: "exclude",
    duplicateRecordPolicy: "reject",
    includedStatuses: ["included"],
    excludedStatuses: []
  };
}
function sourceResult(sourceSystem, overrides = {}) {
  const facts = [
    { recordId: sourceSystem + "-1", eligible: true, numerator: true, evidenceRef: "evidence://" + sourceSystem + "/response-events" },
    { recordId: sourceSystem + "-2", eligible: true, numerator: false, evidenceRef: "evidence://" + sourceSystem + "/response-events" }
  ];
  const contract = selectionContract(sourceSystem);
  const selectionRecords = facts.map(item => ({
    id: item.recordId, createdAt: periodStart, status: "included", deletedAt: null, mergedInto: null,
    respondedWithinTarget: item.numerator
  }));
  const rawExportBytes = Buffer.from(JSON.stringify({ version: "source-export/v1", records: selectionRecords }), "utf8");
  const exportDigest = createHash("sha256").update(rawExportBytes).digest("hex");
  const exportEvidenceRef = "evidence://" + sourceSystem + "/response-events";
  const snapshotId = "snapshot-" + sourceSystem;
  const pageChain = [{
    pageNumber: 1, snapshotId, requestCursor: null, nextCursor: null,
    recordIds: facts.map(item => item.recordId)
  }];
  const manifest = {
    tenantId, sourceSystem, metricId: "lead-response", calculationVersion: "1.0.0",
    periodStart, periodEnd, snapshotId,
    selectionVersion: contract.version, selectionContractDigest: calculateSourceSelectionContractDigest(contract),
    sourceRecordIdsDigest: calculateSourceRecordIdsDigest(facts.map(item => item.recordId)),
    extractedAt: "2026-12-27T08:30:00Z",
    expectedRecordCount: facts.length, evidenceRef: exportEvidenceRef, includedRecordIds: facts.map(item => item.recordId),
    excludedRecords: [], pagination: {
      complete: true, pageCount: 1, terminalCursor: null,
      pageChainDigest: calculateSourcePageChainDigest(pageChain)
    },
    integrity: { algorithm: "sha256", digest: exportDigest }
  };
  return {
    available: true, tenantId, sourceSystem, metricId: "lead-response", calculationVersion: "1.0.0",
    periodStart, periodEnd, measuredAt: "2026-12-27T08:30:00Z", facts,
    coverageManifest: manifest, pageChain, rawExport: { evidenceRef: exportEvidenceRef, bytes: rawExportBytes }, evidence: [evidence(sourceSystem, exportDigest)],
    populationAssessment: { status: "complete" },
    limitations: "Synthetic source fixture.",
    ...overrides
  };
}
function verifier(outcome = "verified") {
  return {
    verify: async ({ evidence: item }) => ({
      evidenceRef: item.ref, verifierId: "test-verifier", checkedAt: "2026-12-27T08:45:00Z",
      outcome, ...(outcome === "verified" ? {
        sourceAvailable: true, digestMatched: true, rightsConfirmed: true, purposeAuthorised: true,
        retentionEnforceable: true, expectedIntegrity: item.integrity, observedIntegrity: item.integrity
      } : { reason: "Evidence is not currently verifiable.", sourceAvailable: false })
    })
  };
}
function dependencies({ adapterOverrides = {}, evidenceVerifier = verifier(), expectedSourceSystems = ["crm", "telephony"] } = {}) {
  const sourceAdapters = Object.fromEntries(expectedSourceSystems.map(source => [source, {
    readMetricFacts: async () => sourceResult(source, adapterOverrides[source] ?? {})
  }]));
  return {
    metricRegistry: { getMetricDefinition: async () => definition },
    calculationRegistry: { getMetricCalculation: async () => ({ operation: "percentage", version: "1.0.0" }) },
    reconciliationPolicyRegistry: { getReconciliationPolicy: async () => ({ ...policy, expectedSourceSystems }) },
    sourceAdapters, sourceAccessPolicy: { authorizeMetricRead: async () => ({ allowed: true, policyVersion: "metric-access-1.0.0", decisionId: "metric-access-decision" }) },
    sourceSelectionContractRegistry: { getApprovedSourceSelectionContract: async ({ sourceSystem }) => selectionContract(sourceSystem) },
    evidenceVerifier,
    sourceCoverageVerifier: { verifyCoverage: async ({ manifest, scope }) => ({
      outcome: "verified", independentSourceControlVerified: true,
      manifestDigest: manifest.integrity.digest, manifestDigestAlgorithm: manifest.integrity.algorithm,
      selectionContractDigest: manifest.selectionContractDigest,
      snapshotId: manifest.snapshotId, evidenceRef: manifest.evidenceRef, ...scope,
      expectedRecordCount: manifest.expectedRecordCount,
      includedRecordCount: manifest.includedRecordIds.length,
      excludedRecordCount: manifest.excludedRecords.length,
      paginationComplete: manifest.pagination.complete,
      pageChainDigest: manifest.pagination.pageChainDigest,
      verifierId: "source-control-verifier", verificationId: "coverage-verification-" + manifest.snapshotId,
      checkedAt: "2026-12-27T08:45:00Z"
    }) },
    observationIdFactory: (() => { let id = 0; return () => "observation-" + (++id); })(),
    clock: () => new Date("2026-12-27T09:00:00Z")
  };
}
const request = { metricId: "lead-response", periodStart, periodEnd, purpose };

test("composes tenant-scoped source facts, evidence verification, calculation and reconciliation", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies());
  const result = await service.measure({ principal: trustedPrincipal, ...request });
  assert.equal(result.status, "reconciled");
  assert.equal(result.reconciliation.state, "reconciled");
  assert.equal(result.reconciliation.sourceCount, 2);
  assert.deepEqual(result.sourceResults.map(item => item.includedRecordCount), [2, 2]);
  assert.deepEqual(result.reconciliation.sourceValues.map(item => item.value), [50, 50]);
  assert.ok(Object.isFrozen(result));
});

test("returns partial when an expected source adapter is not registered", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  delete deps.sourceAdapters.telephony;
  const service = createGovernedMetricMeasurementService(deps);
  const result = await service.measure({ principal: trustedPrincipal, ...request });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.reconciliation.missingSourceSystems, ["telephony"]);
});

test("rejects source results outside the verified tenant or requested metric scope", async () => {
  const trustedPrincipal = await principal();
  const crossTenant = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { tenantId: "33333333-3333-4333-8333-333333333333" } }
  }));
  await assert.rejects(() => crossTenant.measure({ principal: trustedPrincipal, ...request }), { code: "METRIC_SOURCE_TENANT_SCOPE_MISMATCH" });
  const wrongMetric = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { metricId: "different-metric" } }
  }));
  await assert.rejects(() => wrongMetric.measure({ principal: trustedPrincipal, ...request }), { code: "METRIC_SOURCE_SCOPE_MISMATCH" });
});

test("preserves incomplete population declarations and withholds calculation when evidence is unverified", async () => {
  const trustedPrincipal = await principal();
  const incomplete = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { populationAssessment: { status: "partial", rationale: "Historical records are missing." } } }
  }));
  const populationResult = await incomplete.measure({ principal: trustedPrincipal, ...request });
  assert.equal(populationResult.status, "partial");
  assert.equal(populationResult.sourceResults[0].status, "partial");
  const unverified = createGovernedMetricMeasurementService(dependencies({ evidenceVerifier: verifier("unavailable") }));
  const evidenceResult = await unverified.measure({ principal: trustedPrincipal, ...request });
  assert.equal(evidenceResult.status, "unavailable");
  assert.equal(evidenceResult.reconciliation, undefined);
  assert.deepEqual(evidenceResult.sourceResults.map(item => item.status), ["unavailable", "unavailable"]);
  assert.ok(evidenceResult.sourceResults.every(item => item.unverifiedEvidenceCount === 1));
});

test("returns unavailable when every expected source is offline", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  for (const adapter of Object.values(deps.sourceAdapters)) adapter.readMetricFacts = async () => ({ available: false });
  const service = createGovernedMetricMeasurementService(deps);
  const result = await service.measure({ principal: trustedPrincipal, ...request });
  assert.equal(result.status, "unavailable");
  assert.equal(result.sourceResults.length, 2);
});

test("rejects evidence whose source or purpose does not match the measurement request", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { evidence: [{ ...evidence("crm", "a".repeat(64)), permittedPurpose: "Unrelated purpose." }] } }
  }));
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), { code: "METRIC_EVIDENCE_SCOPE_MISMATCH" });
});

test("requires a verified tenant principal and an explicit period", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies());
  await assert.rejects(() => service.measure({ principal: { tenantId, userId }, ...request }), { code: "AUTHENTICATION_REQUIRED" });
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request, periodEnd: "2026-11-30T00:00:00Z" }), { code: "METRIC_PERIOD_INVALID" });
});

test("does not access metric source facts until source-access policy preflight authorises the request", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  let reads = 0;
  for (const adapter of Object.values(deps.sourceAdapters)) {
    const original = adapter.readMetricFacts;
    adapter.readMetricFacts = async (...args) => { reads++; return original(...args); };
  }
  deps.sourceAccessPolicy.authorizeMetricRead = async () => ({
    allowed: false, policyVersion: "metric-access-1.0.0", decisionId: "denied-decision"
  });
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), { code: "METRIC_SOURCE_ACCESS_DENIED" });
  assert.equal(reads, 0);
});

test("rejects source metadata when governance postflight does not approve it", async () => {
  const deps = dependencies();
  let reads = 0;
  for (const adapter of Object.values(deps.sourceAdapters)) {
    const original = adapter.readMetricFacts;
    adapter.readMetricFacts = async (...args) => { reads++; return original(...args); };
  }
  deps.sourceAccessPolicy.authorizeMetricRead = async ({ stage }) => ({
    allowed: stage === "preflight",
    policyVersion: "metric-access-1.0.0",
    decisionId: stage + "-decision"
  });
  const service = createGovernedMetricMeasurementService(deps);
  const trustedPrincipal = await principal();
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), { code: "METRIC_SOURCE_ACCESS_DENIED" });
  assert.equal(reads, 1);
});

test("does not treat an adapter complete flag as coverage proof", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  deps.sourceCoverageVerifier.verifyCoverage = async () => ({
    outcome: "verified", independentSourceControlVerified: false
  });
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_COVERAGE_UNVERIFIED"
  });
});

test("fails closed when the independent source coverage verifier is unavailable", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  deps.sourceCoverageVerifier.verifyCoverage = async () => { throw new Error("verification unavailable"); };
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_COVERAGE_VERIFIER_UNAVAILABLE"
  });
});


test("rejects adapter population drift against the approved source-selection contract", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: {
      crm: {
        coverageManifest: {
          ...sourceResult("crm").coverageManifest,
          includedRecordIds: ["crm-1"],
          excludedRecords: [{ recordId: "crm-2", reason: "status_not_included" }]
        }
      }
    }
  }));
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "SOURCE_SELECTION_CONFORMANCE_FAILED"
  });
});

test("derives metric facts from raw export fields and ignores adapter-supplied fact values", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: {
      crm: { facts: [
        { recordId: "crm-1", eligible: true, numerator: false },
        { recordId: "crm-2", eligible: true, numerator: true }
      ] }
    }
  }));
  const result = await service.measure({ principal: trustedPrincipal, ...request });
  assert.equal(result.status, "reconciled");
  assert.equal(result.reconciliation.sourceValues[0].value, 50);
});

test("fails before source retrieval when no approved selection contract exists", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  let reads = 0;
  for (const adapter of Object.values(deps.sourceAdapters)) {
    const original = adapter.readMetricFacts;
    adapter.readMetricFacts = async (...args) => { reads++; return original(...args); };
  }
  deps.sourceSelectionContractRegistry.getApprovedSourceSelectionContract = async () => null;
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_SOURCE_SELECTION_CONTRACT_REQUIRED"
  });
  assert.equal(reads, 0);
});

test("rejects a source export bound to a different approved selection contract", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  deps.sourceSelectionContractRegistry.getApprovedSourceSelectionContract = async ({ sourceSystem }) => ({
    ...selectionContract(sourceSystem), includedStatuses: ["different-status"]
  });
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_SOURCE_SELECTION_CONTRACT_MISMATCH"
  });
});

test("rejects raw source-export byte tampering before coverage verification or calculation", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  const original = deps.sourceAdapters.crm.readMetricFacts;
  let coverageChecks = 0;
  deps.sourceCoverageVerifier.verifyCoverage = async (...args) => {
    coverageChecks++;
    return dependencies().sourceCoverageVerifier.verifyCoverage(...args);
  };
  deps.sourceAdapters.crm.readMetricFacts = async (...args) => {
    const result = await original(...args);
    const tampered = Buffer.from(result.rawExport.bytes);
    tampered[tampered.length - 2] ^= 1;
    return { ...result, rawExport: { ...result.rawExport, bytes: tampered } };
  };
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "SOURCE_EXPORT_DIGEST_MISMATCH"
  });
  assert.equal(coverageChecks, 0);
});

test("requires raw export bytes to reference the governed export evidence", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { rawExport: { evidenceRef: "evidence://other/export", bytes: Buffer.from("{}") } } }
  }));
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_SOURCE_EXPORT_BYTES_REQUIRED"
  });
});

test("rejects a raw export whose evidence digest differs from the signed manifest", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { evidence: [ { ...evidence("crm", "a".repeat(64)) } ] } }
  }));
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_SOURCE_EXPORT_EVIDENCE_MISMATCH"
  });
});

test("rejects a source export when its approved selection-contract digest no longer matches", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies();
  deps.sourceSelectionContractRegistry.getApprovedSourceSelectionContract = async ({ sourceSystem }) => ({
    ...selectionContract(sourceSystem), factFields: {}
  });
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "METRIC_SOURCE_SELECTION_CONTRACT_MISMATCH"
  });
});

test("rejects missing source pages before independent coverage verification", async () => {
  const trustedPrincipal = await principal();
  const deps = dependencies({ adapterOverrides: { crm: { pageChain: [] } } });
  let coverageCalls = 0;
  deps.sourceCoverageVerifier.verifyCoverage = async () => { coverageCalls++; return { outcome: "verified" }; };
  const service = createGovernedMetricMeasurementService(deps);
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "SOURCE_PAGE_CHAIN_INVALID"
  });
  assert.equal(coverageCalls, 0);
});

test("rejects page cursor discontinuity and snapshot drift before measurement", async () => {
  const trustedPrincipal = await principal();
  for (const pageChain of [
    [{ pageNumber: 1, snapshotId: "snapshot-crm", requestCursor: "unexpected", nextCursor: null, recordIds: ["crm-1", "crm-2"] }],
    [{ pageNumber: 1, snapshotId: "different-snapshot", requestCursor: null, nextCursor: null, recordIds: ["crm-1", "crm-2"] }]
  ]) {
    const service = createGovernedMetricMeasurementService(dependencies({ adapterOverrides: { crm: { pageChain } } }));
    await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }));
  }
});

test("rejects a page transcript whose record IDs differ from the raw export", async () => {
  const trustedPrincipal = await principal();
  const service = createGovernedMetricMeasurementService(dependencies({
    adapterOverrides: { crm: { pageChain: [{
      pageNumber: 1, snapshotId: "snapshot-crm", requestCursor: null, nextCursor: null,
      recordIds: ["crm-1", "forged-record"]
    }] } }
  }));
  await assert.rejects(() => service.measure({ principal: trustedPrincipal, ...request }), {
    code: "SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH"
  });
});
