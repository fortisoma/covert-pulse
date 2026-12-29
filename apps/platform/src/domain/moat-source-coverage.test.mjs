import test from "node:test";
import assert from "node:assert/strict";
import { validateSourcePopulationCoverage } from "./moat-source-coverage.mjs";

const scope = {
  tenantId: "tenant-1", sourceSystem: "crm", metricId: "lead-response",
  calculationVersion: "1.0.0", periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2026-12-27T00:00:00.000Z"
};
const facts = [
  { recordId: "record-1", eligible: true, numerator: true, evidenceRef: "evidence://crm/export" },
  { recordId: "record-2", eligible: false, numerator: false, evidenceRef: "evidence://crm/export" }
];
const manifest = {
  ...scope, snapshotId: "export-2026-12-27", selectionVersion: "selection-1.0.0",
  extractedAt: "2026-12-27T08:30:00Z", expectedRecordCount: 2, evidenceRef: "evidence://crm/export",
  includedRecordIds: ["record-1"], excludedRecords: [{ recordId: "record-2", reason: "Test record." }],
  pagination: { complete: true, pageCount: 3, terminalCursor: "cursor-final", pageChainDigest: "d".repeat(64) },
  selectionContractDigest: "b".repeat(64),
  integrity: { algorithm: "sha256", digest: "a".repeat(64) }
};
const evidenceReferences = [{ ref: manifest.evidenceRef, sourceSystem: "crm", integrity: manifest.integrity }];
function verification(overrides = {}) {
  return {
    outcome: "verified", independentSourceControlVerified: true,
    manifestDigest: manifest.integrity.digest, manifestDigestAlgorithm: "sha256",
    selectionContractDigest: manifest.selectionContractDigest,
    snapshotId: manifest.snapshotId, evidenceRef: manifest.evidenceRef, ...scope, expectedRecordCount: 2,
    includedRecordCount: 1, excludedRecordCount: 1, paginationComplete: true, pageChainDigest: manifest.pagination.pageChainDigest,
    verifierId: "independent-export-verifier", verificationId: "verification-1",
    checkedAt: "2026-12-27T08:45:00Z", ...overrides
  };
}

test("accepts exact record-level inclusion and exclusion ledger bound to verified source snapshot", () => {
  const result = validateSourcePopulationCoverage({ manifest, facts, verification: verification(), evidenceReferences, expectedScope: scope });
  assert.equal(result.snapshotId, manifest.snapshotId);
  assert.equal(result.includedRecordCount, 1);
  assert.equal(result.excludedRecordCount, 1);
  assert.equal(result.verifierId, "independent-export-verifier");
  assert.ok(Object.isFrozen(result));
});

test("rejects a fact omitted from both inclusion and exclusion ledgers", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, excludedRecords: [] }, facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_LEDGER_MISMATCH" });
});

test("rejects duplicate fact IDs and duplicate ledger IDs", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts: [facts[0], facts[0]], verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_DUPLICATE_RECORD" });
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, includedRecordIds: ["record-1", "record-1"] },
    facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_DUPLICATE_RECORD" });
});

test("requires explicit boolean eligibility for every fact", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, expectedRecordCount: 1, includedRecordIds: ["record-1"], excludedRecords: [] },
    facts: [{ recordId: "record-1" }], verification: verification({
      expectedRecordCount: 1, includedRecordCount: 1, excludedRecordCount: 0
    }), evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_INVALID" });
});

test("rejects included and excluded ledger entries that contradict fact eligibility", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, includedRecordIds: ["record-2"], excludedRecords: [{ recordId: "record-1", reason: "Test" }] },
    facts, verification: verification({ includedRecordCount: 1, excludedRecordCount: 1 }), evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_ELIGIBILITY_MISMATCH" });
});

test("requires an explicit reason for every exclusion", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, excludedRecords: [{ recordId: "record-2", reason: " " }] },
    facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_INVALID" });
});

test("rejects missing or incomplete source pagination/export completion", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, pagination: { complete: false, pageCount: 3, terminalCursor: null } },
    facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_INCOMPLETE" });
});

test("rejects source snapshot scope, count and digest mismatches", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, tenantId: "tenant-2" }, facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_SCOPE_MISMATCH" });
  assert.throws(() => validateSourcePopulationCoverage({
    manifest: { ...manifest, expectedRecordCount: 3 }, facts, verification: verification(), expectedScope: scope
  }), { code: "METRIC_COVERAGE_COUNT_MISMATCH" });
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts, verification: verification({ manifestDigest: "b".repeat(64) }), evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_UNVERIFIED" });
});

test("requires the selection contract digest to match the independently verified source signature", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts, verification: verification({ selectionContractDigest: "c".repeat(64) }), evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_UNVERIFIED" });
});

test("does not accept adapter metadata without independent source-control verification", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts, verification: { ...verification(), independentSourceControlVerified: false }, evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_UNVERIFIED" });
});

test("requires the manifest digest to be bound to governed evidence from the same source", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts, verification: verification(),
    evidenceReferences: [{ ...evidenceReferences[0], integrity: { algorithm: "sha256", digest: "b".repeat(64) } }],
    expectedScope: scope
  }), { code: "METRIC_COVERAGE_EVIDENCE_BINDING_MISMATCH" });
});

test("rejects records that are not linked to the governed source export", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts: [{ ...facts[0], evidenceRef: "evidence://other/export" }, facts[1]],
    verification: verification(), evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_RECORD_EVIDENCE_MISMATCH" });
});

test("requires the page-chain digest to match the independently signed verification", () => {
  assert.throws(() => validateSourcePopulationCoverage({
    manifest, facts, verification: verification({ pageChainDigest: "e".repeat(64) }),
    evidenceReferences, expectedScope: scope
  }), { code: "METRIC_COVERAGE_UNVERIFIED" });
});
