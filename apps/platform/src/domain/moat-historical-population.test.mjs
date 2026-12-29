import test from "node:test";
import assert from "node:assert/strict";
import { evaluateHistoricalPopulation } from "./moat-historical-population.mjs";

const snapshot = {
  snapshotId: "snap-2026-12-03T00:00Z",
  sourceSystem: "fixture-crm",
  queryFingerprint: "a".repeat(64),
  contractId: "crm-events",
  contractVersion: "2.0.0",
  metricId: "lead-created",
  timezone: "Europe/London",
  periodStart: "2026-12-01T00:00:00Z",
  periodEnd: "2026-12-02T00:00:00Z",
  asOf: "2026-12-03T00:00:00Z"
};

test("an authenticated empty snapshot can represent a zero-record population", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [] });
  assert.deepEqual(result.includedRecordIds, []);
  assert.deepEqual(result.excludedRecords, []);
  assert.equal(result.sourceRecordCount, 0);
  assert.equal(result.hasBlockingIssues, false);
  assert.match(result.populationDigest, /^[a-f0-9]{64}$/);
});

test("population digest is invariant to source record ordering", () => {
  const records = [
    { recordId: "zeta", eventAt: "2026-12-01T13:00:00Z", firstObservedAt: "2026-12-01T13:01:00Z" },
    { recordId: "alpha", eventAt: "2026-12-01T14:00:00Z", firstObservedAt: "2026-12-01T14:01:00Z" }
  ];
  const forward = evaluateHistoricalPopulation({ snapshot, records });
  const reverse = evaluateHistoricalPopulation({ snapshot, records: [...records].reverse() });
  assert.equal(forward.populationDigest, reverse.populationDigest);
});

test("population digest binds event and first-observed timestamps", () => {
  const record = { recordId: "stable-id", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z" };
  const baseline = evaluateHistoricalPopulation({ snapshot, records: [record] });
  const changedEvent = evaluateHistoricalPopulation({ snapshot, records: [{ ...record, eventAt: "2026-12-01T13:00:00Z" }] });
  const changedKnowledge = evaluateHistoricalPopulation({ snapshot, records: [{ ...record, firstObservedAt: "2026-12-01T13:01:00Z" }] });
  assert.notEqual(baseline.populationDigest, changedEvent.populationDigest);
  assert.notEqual(baseline.populationDigest, changedKnowledge.populationDigest);
  assert.equal(baseline.recordLedger[0].disposition, "included");
});

test("late arrivals are excluded from the frozen population and identified", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [
    { recordId: "on-time", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z" },
    { recordId: "late", eventAt: "2026-12-01T13:00:00Z", firstObservedAt: "2026-12-03T00:00:01Z" }
  ] });
  assert.deepEqual(result.includedRecordIds, ["on-time"]);
  assert.deepEqual(result.excludedRecords, [{ recordId: "late", reason: "observed_after_snapshot_cutoff" }]);
  assert.equal(result.hasBlockingIssues, false);
});

test("deletion first observed after the cutoff does not rewrite the frozen population", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "deleted-later", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", deletedAt: "2026-12-01T18:00:00Z",
    deletionObservedAt: "2026-12-04T09:00:00Z", deletionReason: "duplicate_cleanup"
  }] });
  assert.deepEqual(result.includedRecordIds, ["deleted-later"]);
  assert.equal(result.postSnapshotChanges[0].change, "deletion");
  assert.equal(result.postSnapshotChanges[0].reason, "duplicate_cleanup");
});

test("deletion effective and known at cutoff blocks pending metric-specific policy", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "deleted-before", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", deletedAt: "2026-12-01T18:00:00Z",
    deletionObservedAt: "2026-12-02T09:00:00Z", deletionReason: "invalid_record"
  }] });
  assert.equal(result.unresolvedRecords[0].reason, "deletion_requires_metric_policy");
  assert.equal(result.blockingIssues[0].code, "DELETION_METRIC_POLICY_REQUIRED");
  assert.equal(result.includedRecordIds.length, 0);
  assert.equal(result.excludedRecords.length, 0);
});

test("future-effective deletion known at cutoff does not alter the frozen population", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "scheduled-deletion", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", deletedAt: "2026-12-04T18:00:00Z",
    deletionObservedAt: "2026-12-02T09:00:00Z", deletionReason: "scheduled_cleanup"
  }] });
  assert.deepEqual(result.includedRecordIds, ["scheduled-deletion"]);
  assert.equal(result.postSnapshotChanges[0].knownAtSnapshot, true);
  assert.equal(result.postSnapshotChanges[0].effectiveAtSnapshot, false);
});

test("merge known at the cutoff blocks completeness until metric grain is governed", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "merged", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", mergedInto: "canonical",
    mergeEffectiveAt: "2026-12-02T12:00:00Z", mergeObservedAt: "2026-12-02T13:00:00Z"
  }] });
  assert.equal(result.hasBlockingIssues, true);
  assert.equal(result.blockingIssues[0].code, "MERGE_GRAIN_POLICY_REQUIRED");
});

test("cyclic effective merge lineage is explicitly blocked", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [
    { recordId: "merge-a", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z",
      mergedInto: "merge-b", mergeEffectiveAt: "2026-12-01T18:00:00Z", mergeObservedAt: "2026-12-02T09:00:00Z" },
    { recordId: "merge-b", eventAt: "2026-12-01T13:00:00Z", firstObservedAt: "2026-12-01T13:01:00Z",
      mergedInto: "merge-a", mergeEffectiveAt: "2026-12-01T19:00:00Z", mergeObservedAt: "2026-12-02T10:00:00Z" }
  ] });
  assert.equal(result.blockingIssues.filter(issue => issue.code === "MERGE_LINEAGE_CYCLE").length, 2);
});

test("merge first observed after cutoff preserves the frozen original identity", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "merged-later", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", mergedInto: "canonical",
    mergeEffectiveAt: "2026-12-02T12:00:00Z", mergeObservedAt: "2026-12-04T13:00:00Z"
  }] });
  assert.deepEqual(result.includedRecordIds, ["merged-later"]);
  assert.equal(result.postSnapshotChanges[0].change, "merge");
});

test("a record with both effective known deletion and merge records both blockers", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "deleted-and-merged", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z",
    deletedAt: "2026-12-01T18:00:00Z", deletionObservedAt: "2026-12-02T09:00:00Z",
    deletionReason: "duplicate_cleanup", mergedInto: "canonical",
    mergeEffectiveAt: "2026-12-01T19:00:00Z", mergeObservedAt: "2026-12-02T10:00:00Z"
  }] });
  assert.equal(result.hasBlockingIssues, true);
  assert.deepEqual(result.blockingIssues.map(issue => issue.code), [
    "DELETION_METRIC_POLICY_REQUIRED", "MERGE_GRAIN_POLICY_REQUIRED"
  ]);
  assert.deepEqual(result.unresolvedRecords.map(item => item.reason), [
    "deletion_requires_metric_policy", "merge_requires_metric_grain_policy"
  ]);
  assert.equal(result.recordLedger[0].disposition, "unresolved");
  assert.equal(result.includedRecordIds.length, 0);
});

test("nonblocking lifecycle changes remain visible beside another unresolved lifecycle", () => {
  const result = evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "deleted-with-scheduled-merge", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z",
    deletedAt: "2026-12-01T18:00:00Z", deletionObservedAt: "2026-12-02T09:00:00Z",
    deletionReason: "invalid_record", mergedInto: "canonical",
    mergeEffectiveAt: "2026-12-04T12:00:00Z", mergeObservedAt: "2026-12-02T10:00:00Z"
  }] });
  assert.equal(result.hasBlockingIssues, true);
  assert.equal(result.recordLedger[0].disposition, "unresolved");
  assert.equal(result.postSnapshotChanges.length, 1);
  assert.equal(result.postSnapshotChanges[0].change, "merge");
  assert.equal(result.postSnapshotChanges[0].knownAtSnapshot, true);
  assert.equal(result.postSnapshotChanges[0].effectiveAtSnapshot, false);
});

test("partial deletion lifecycle metadata is rejected rather than ignored", () => {
  assert.throws(() => evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "partial-deletion", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", deletedAt: "2026-12-01T18:00:00Z"
  }] }), { code: "HISTORICAL_POPULATION_DELETION_METADATA_INCOMPLETE" });
});

test("partial merge lifecycle metadata is rejected rather than ignored", () => {
  assert.throws(() => evaluateHistoricalPopulation({ snapshot, records: [{
    recordId: "partial-merge", eventAt: "2026-12-01T12:00:00Z",
    firstObservedAt: "2026-12-01T12:01:00Z", mergedInto: "canonical"
  }] }), { code: "HISTORICAL_POPULATION_MERGE_METADATA_INCOMPLETE" });
});

test("reporting boundaries must use the declared IANA timezone offset", () => {
  assert.throws(() => evaluateHistoricalPopulation({ snapshot: { ...snapshot, periodStart: "2026-12-01T00:00:00+01:00" }, records: [
    { recordId: "one", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z" }
  ] }), { code: "HISTORICAL_POPULATION_TIMEZONE_MISMATCH" });
});

test("snapshot query fingerprint must be a SHA-256 digest", () => {
  assert.throws(() => evaluateHistoricalPopulation({
    snapshot: { ...snapshot, queryFingerprint: "not-a-digest" }, records: []
  }), { code: "HISTORICAL_POPULATION_QUERY_FINGERPRINT_INVALID" });
});

test("snapshot cutoff cannot precede the reporting period end", () => {
  assert.throws(() => evaluateHistoricalPopulation({ snapshot: { ...snapshot, asOf: "2026-12-01T12:00:00Z" }, records: [
    { recordId: "one", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z" }
  ] }), { code: "HISTORICAL_POPULATION_SNAPSHOT_INVALID" });
});

test("duplicate IDs and invalid timestamp semantics fail closed", () => {
  const duplicate = { recordId: "same", eventAt: "2026-12-01T12:00:00Z", firstObservedAt: "2026-12-01T12:01:00Z" };
  assert.throws(() => evaluateHistoricalPopulation({ snapshot, records: [duplicate, duplicate] }), { code: "HISTORICAL_POPULATION_DUPLICATE_RECORD" });
  assert.throws(() => evaluateHistoricalPopulation({ snapshot: { ...snapshot, asOf: "2026-12-02" }, records: [duplicate] }), { code: "HISTORICAL_POPULATION_TIMESTAMP_INVALID" });
});
