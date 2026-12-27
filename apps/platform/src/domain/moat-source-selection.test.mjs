import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateSourceSelectionContractDigest,
  evaluateSourceSelection,
  validateSourceSelectionConformance
} from "./moat-source-selection.mjs";

const contract = {
  contractId: "crm-lead-response-population",
  version: "1.0.0",
  sourceSystem: "crm",
  metricId: "lead-response",
  timezone: "Europe/London",
  fields: {
    recordId: "id", timestamp: "createdAt", status: "status",
    deletedAt: "deletedAt", mergedInto: "mergedInto"
  },
  intervalBoundary: "[start,end)",
  deletedRecordPolicy: "exclude",
  mergedRecordPolicy: "exclude",
  duplicateRecordPolicy: "reject",
  includedStatuses: ["new", "qualified"],
  excludedStatuses: ["test", "spam"]
};
const periodStart = "2026-12-01T00:00:00Z";
const periodEnd = "2026-12-02T00:00:00Z";
const fixtureProvenance = fixtureId => ({
  snapshotId: "snapshot-" + fixtureId,
  apiVersion: "2026-12",
  evidenceRef: "evidence://crm/" + fixtureId,
  queryFingerprint: "a".repeat(64),
  capturedAt: "2026-12-03T10:00:00Z"
});
const sourceRecords = [
  { id: "lead-1", createdAt: "2026-12-01T00:00:00Z", status: "new", deletedAt: null, mergedInto: null },
  { id: "lead-2", createdAt: "2026-12-01T12:00:00+00:00", status: "qualified", deletedAt: null, mergedInto: null },
  { id: "lead-3", createdAt: "2026-12-01T12:00:00Z", status: "spam", deletedAt: null, mergedInto: null },
  { id: "lead-4", createdAt: "2026-12-01T12:00:00Z", status: "new", deletedAt: "2026-12-01T13:00:00Z", mergedInto: null },
  { id: "lead-5", createdAt: "2026-12-01T12:00:00Z", status: "new", deletedAt: null, mergedInto: "lead-1" },
  { id: "lead-6", createdAt: "2026-12-02T00:00:00Z", status: "new", deletedAt: null, mergedInto: null },
  { id: "lead-7", createdAt: "2026-11-30T23:59:59Z", status: "new", deletedAt: null, mergedInto: null },
  { id: "lead-8", createdAt: "2026-12-01T12:00:00Z", status: "archived", deletedAt: null, mergedInto: null }
];

test("evaluates explicit status, deletion, merge and half-open period rules", () => {
  const result = evaluateSourceSelection({ contract, records: sourceRecords, periodStart, periodEnd });
  assert.deepEqual(result.includedRecordIds, ["lead-1", "lead-2"]);
  assert.deepEqual(result.excludedRecords, [
    { recordId: "lead-3", reason: "status_excluded" },
    { recordId: "lead-4", reason: "deleted" },
    { recordId: "lead-5", reason: "merged" },
    { recordId: "lead-6", reason: "outside_period" },
    { recordId: "lead-7", reason: "outside_period" },
    { recordId: "lead-8", reason: "status_not_included" }
  ]);
  assert.equal(result.sourceRecordCount, 8);
  assert.match(result.contractDigest, /^[a-f0-9]{64}$/);
  assert.ok(Object.isFrozen(result));
});

test("contract digest is deterministic and changes when selection semantics change", () => {
  assert.equal(calculateSourceSelectionContractDigest(contract), calculateSourceSelectionContractDigest({ ...contract, includedStatuses: ["qualified", "new"] }));
  assert.notEqual(calculateSourceSelectionContractDigest(contract), calculateSourceSelectionContractDigest({ ...contract, includedStatuses: ["new"] }));
});

test("rejects non-ISO timestamps, impossible dates, invalid clock values and invalid offsets", () => {
  for (const invalid of [
    "12/01/2026 00:00:00Z",
    "2026-02-30T12:00:00Z",
    "2026-12-01T24:00:00Z",
    "2026-12-01T12:60:00Z",
    "2026-12-01T12:00:60Z",
    "2026-12-01T12:00:00+24:00",
    "2026-12-01T12:00:00+01:60"
  ]) {
    assert.throws(() => evaluateSourceSelection({
      contract, records: sourceRecords, periodStart: invalid, periodEnd
    }), { code: "SOURCE_SELECTION_INPUT_INVALID" });
  }
});

test("rejects ambiguous periods, duplicate IDs and unknown statuses only by explicit exclusion", () => {
  assert.throws(() => evaluateSourceSelection({ contract, records: sourceRecords, periodStart: "2026-12-01T00:00:00", periodEnd }), { code: "SOURCE_SELECTION_INPUT_INVALID" });
  assert.throws(() => evaluateSourceSelection({ contract, records: [sourceRecords[0], sourceRecords[0]], periodStart, periodEnd }), { code: "SOURCE_SELECTION_DUPLICATE_RECORD" });
  const result = evaluateSourceSelection({ contract, records: [sourceRecords[7]], periodStart, periodEnd });
  assert.deepEqual(result.excludedRecords, [{ recordId: "lead-8", reason: "status_not_included" }]);
});

test("rejects unsupported deletion, merge, duplicate and interval policies", () => {
  for (const changed of [
    { deletedRecordPolicy: "include" },
    { mergedRecordPolicy: "include" },
    { duplicateRecordPolicy: "first_wins" },
    { intervalBoundary: "inclusive" }
  ]) {
    assert.throws(() => calculateSourceSelectionContractDigest({ ...contract, ...changed }), { code: "SOURCE_SELECTION_CONTRACT_UNSUPPORTED" });
  }
});

test("rejects overlapping or duplicate status sets and invalid timezone", () => {
  assert.throws(() => calculateSourceSelectionContractDigest({ ...contract, excludedStatuses: ["new"] }), { code: "SOURCE_SELECTION_CONTRACT_INVALID" });
  assert.throws(() => calculateSourceSelectionContractDigest({ ...contract, timezone: "Mars/Olympus" }), { code: "SOURCE_SELECTION_CONTRACT_INVALID" });
});

test("conformance harness accepts adapter output matching independently evaluated fixtures", () => {
  const expected = evaluateSourceSelection({ contract, records: sourceRecords, periodStart, periodEnd });
  const result = validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "golden-december-boundary", sourceSystem: "crm", provenance: fixtureProvenance("golden-december-boundary"), sourceRecords, periodStart, periodEnd, adapterResult: {
      includedRecordIds: expected.includedRecordIds, excludedRecords: expected.excludedRecords
    } }]
  });
  assert.equal(result.fixtureCount, 1);
  assert.equal(result.fixtures[0].includedRecordCount, 2);
  assert.equal(result.fixtures[0].snapshotId, "snapshot-golden-december-boundary");
  assert.equal(result.fixtures[0].evidenceRef, "evidence://crm/golden-december-boundary");
});

test("conformance harness uses the canonical validated contract identity", () => {
  const paddedContract = { ...contract, sourceSystem: " crm ", metricId: " lead-response " };
  const expected = evaluateSourceSelection({ contract: paddedContract, records: sourceRecords, periodStart, periodEnd });
  const result = validateSourceSelectionConformance({
    contract: paddedContract,
    fixtures: [{
      fixtureId: "canonical-contract-identity",
      sourceSystem: "crm",
      provenance: fixtureProvenance("canonical-contract-identity"),
      sourceRecords, periodStart, periodEnd,
      adapterResult: { includedRecordIds: expected.includedRecordIds, excludedRecords: expected.excludedRecords }
    }]
  });
  assert.equal(result.fixtures[0].sourceSystem, "crm");
  assert.equal(result.fixtures[0].metricId, "lead-response");
});

test("conformance harness rejects adapter selection drift and omitted records", () => {
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "wrong-status", sourceSystem: "crm", provenance: fixtureProvenance("wrong-status"), sourceRecords, periodStart, periodEnd, adapterResult: {
      includedRecordIds: ["lead-1", "lead-2", "lead-8"],
      excludedRecords: sourceRecords.slice(2, 7).map(item => ({ recordId: item.id, reason: "excluded" }))
    } }]
  }), { code: "SOURCE_SELECTION_CONFORMANCE_FAILED" });
});

test("conformance harness requires complete inclusion and exclusion output", () => {
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "incomplete-output", sourceSystem: "crm", provenance: fixtureProvenance("incomplete-output"), sourceRecords, periodStart, periodEnd, adapterResult: { includedRecordIds: ["lead-1"], excludedRecords: [] } }]
  }), { code: "SOURCE_SELECTION_CONFORMANCE_FAILED" });
});

test("rejects golden fixtures from a different source system", () => {
  const expected = evaluateSourceSelection({ contract, records: sourceRecords, periodStart, periodEnd });
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ sourceSystem: "telephony", sourceRecords, periodStart, periodEnd, adapterResult: {
      includedRecordIds: expected.includedRecordIds, excludedRecords: expected.excludedRecords
    } }]
  }), { code: "SOURCE_SELECTION_CONFORMANCE_SCOPE_MISMATCH" });
});

test("requires governed provenance metadata for each golden source fixture", () => {
  const expected = evaluateSourceSelection({ contract, records: sourceRecords, periodStart, periodEnd });
  const adapterResult = { includedRecordIds: expected.includedRecordIds, excludedRecords: expected.excludedRecords };
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "unprovenanced", sourceSystem: "crm", sourceRecords, periodStart, periodEnd, adapterResult }]
  }), { code: "SOURCE_SELECTION_FIXTURE_PROVENANCE_REQUIRED" });
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "bad-query-hash", sourceSystem: "crm", provenance: { ...fixtureProvenance("bad"), queryFingerprint: "not-a-digest" }, sourceRecords, periodStart, periodEnd, adapterResult }]
  }), { code: "SOURCE_SELECTION_FIXTURE_PROVENANCE_INVALID" });
});

test("rejects golden fixture provenance without an explicit timezone", () => {
  const expected = evaluateSourceSelection({ contract, records: sourceRecords, periodStart, periodEnd });
  assert.throws(() => validateSourceSelectionConformance({
    contract,
    fixtures: [{ fixtureId: "ambiguous-capture-time", sourceSystem: "crm", provenance: { ...fixtureProvenance("ambiguous"), capturedAt: "2026-12-03T10:00:00" }, sourceRecords, periodStart, periodEnd, adapterResult: { includedRecordIds: expected.includedRecordIds, excludedRecords: expected.excludedRecords } }]
  }), { code: "SOURCE_SELECTION_INPUT_INVALID" });
});

test("requires reporting-period boundary offsets to match the contract IANA timezone across DST", () => {
  const summerRecords = [{
    id: "summer-lead", createdAt: "2026-07-01T12:00:00+01:00",
    status: "new", deletedAt: null, mergedInto: null
  }];
  const validSummer = evaluateSourceSelection({
    contract, records: summerRecords,
    periodStart: "2026-07-01T00:00:00+01:00",
    periodEnd: "2026-07-02T00:00:00+01:00"
  });
  assert.deepEqual(validSummer.includedRecordIds, ["summer-lead"]);
  assert.throws(() => evaluateSourceSelection({
    contract, records: summerRecords,
    periodStart: "2026-07-01T00:00:00Z",
    periodEnd: "2026-07-02T00:00:00Z"
  }), { code: "SOURCE_SELECTION_PERIOD_TIMEZONE_MISMATCH" });
  assert.throws(() => evaluateSourceSelection({
    contract, records: sourceRecords,
    periodStart: "2026-12-01T00:00:00+01:00",
    periodEnd: "2026-12-02T00:00:00+01:00"
  }), { code: "SOURCE_SELECTION_PERIOD_TIMEZONE_MISMATCH" });
});
