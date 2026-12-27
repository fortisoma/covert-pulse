import { createHash } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";

function fail(code, message) {
  throw new DomainError(code, message, 400);
}

function text(value, field, max = 300) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("HISTORICAL_POPULATION_INPUT_INVALID", field + " is required.");
  }
  return value.trim();
}

function instant(value, field) {
  const match = typeof value === "string"
    ? value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/)
    : null;
  if (!match) fail("HISTORICAL_POPULATION_TIMESTAMP_INVALID", field + " must be an ISO 8601 date-time with an explicit timezone.");
  const [, y, m, d, hh, mm, ss, offset] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 ||
      date.getUTCDate() !== Number(d) || Number(hh) > 23 || Number(mm) > 59 || Number(ss) > 59) {
    fail("HISTORICAL_POPULATION_TIMESTAMP_INVALID", field + " contains an invalid calendar date or clock time.");
  }
  if (offset !== "Z") {
    if (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4, 6)) > 59) {
      fail("HISTORICAL_POPULATION_TIMESTAMP_INVALID", field + " contains an invalid UTC offset.");
    }
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail("HISTORICAL_POPULATION_TIMESTAMP_INVALID", field + " is invalid.");
  return parsed;
}

/**
 * Evaluates a normalised, immutable source snapshot against event time and
 * knowledge time. Provider adapters must establish the meaning and trustworthiness
 * of every timestamp before calling this pure-domain function.
 */
export function evaluateHistoricalPopulation({ snapshot, records } = {}) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    fail("HISTORICAL_POPULATION_SNAPSHOT_REQUIRED", "A source snapshot descriptor is required.");
  }
  const snapshotId = text(snapshot.snapshotId, "snapshot.snapshotId");
  const contractId = text(snapshot.contractId, "snapshot.contractId");
  const contractVersion = text(snapshot.contractVersion, "snapshot.contractVersion", 100);
  const metricId = text(snapshot.metricId, "snapshot.metricId", 100);
  const timezone = text(snapshot.timezone, "snapshot.timezone", 100);
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { fail("HISTORICAL_POPULATION_TIMEZONE_INVALID", "timezone must be a recognised IANA timezone."); }
  const asOf = instant(snapshot.asOf, "snapshot.asOf");
  const start = instant(snapshot.periodStart, "snapshot.periodStart");
  const end = instant(snapshot.periodEnd, "snapshot.periodEnd");
  if (end <= start || asOf < end) {
    fail("HISTORICAL_POPULATION_SNAPSHOT_INVALID", "The reporting period must be valid and the snapshot cutoff must not precede period end.");
  }
  if (!Array.isArray(records) || records.length === 0) {
    fail("HISTORICAL_POPULATION_RECORDS_REQUIRED", "A non-empty snapshot record set is required.");
  }

  const seen = new Set();
  const includedRecordIds = [];
  const excludedRecords = [];
  const postSnapshotChanges = [];
  const blockingIssues = [];
  for (const [index, record] of records.entries()) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      fail("HISTORICAL_POPULATION_RECORD_INVALID", "Every source record must be an object.");
    }
    const prefix = "records[" + index + "].";
    const recordId = text(record.recordId, prefix + "recordId");
    if (seen.has(recordId)) fail("HISTORICAL_POPULATION_DUPLICATE_RECORD", "Duplicate source record IDs are not permitted.");
    seen.add(recordId);
    const eventAt = instant(record.eventAt, prefix + "eventAt");
    const firstObservedAt = instant(record.firstObservedAt, prefix + "firstObservedAt");
    if (firstObservedAt > asOf) {
      excludedRecords.push({ recordId, reason: "observed_after_snapshot_cutoff" });
      continue;
    }
    if (eventAt < start || eventAt >= end) {
      excludedRecords.push({ recordId, reason: "outside_reporting_period" });
      continue;
    }

    let lifecycle = null;
    if (record.deletedAt !== null && record.deletedAt !== undefined) {
      const deletedAt = instant(record.deletedAt, prefix + "deletedAt");
      const deletionObservedAt = instant(record.deletionObservedAt, prefix + "deletionObservedAt");
      const deletionReason = text(record.deletionReason, prefix + "deletionReason", 100);
      if (deletionObservedAt <= asOf) {
        excludedRecords.push({ recordId, reason: "deleted_as_of_snapshot", deletionReason, deletedAt: new Date(deletedAt).toISOString() });
        continue;
      }
      lifecycle = { recordId, change: "deletion", effectiveAt: new Date(deletedAt).toISOString(), observedAt: new Date(deletionObservedAt).toISOString(), reason: deletionReason };
    } else if (record.mergedInto !== null && record.mergedInto !== undefined) {
      const mergedInto = text(record.mergedInto, prefix + "mergedInto");
      const mergeEffectiveAt = instant(record.mergeEffectiveAt, prefix + "mergeEffectiveAt");
      const mergeObservedAt = instant(record.mergeObservedAt, prefix + "mergeObservedAt");
      if (mergeObservedAt <= asOf) {
        blockingIssues.push({ recordId, code: "MERGE_GRAIN_POLICY_REQUIRED", message: "A merge known at the snapshot cutoff requires an explicit metric unit-of-analysis decision." });
        excludedRecords.push({ recordId, reason: "merge_requires_metric_grain_policy", mergedInto });
        continue;
      }
      lifecycle = { recordId, change: "merge", targetRecordId: mergedInto, effectiveAt: new Date(mergeEffectiveAt).toISOString(), observedAt: new Date(mergeObservedAt).toISOString() };
    }
    includedRecordIds.push(recordId);
    if (lifecycle) postSnapshotChanges.push(lifecycle);
  }
  includedRecordIds.sort();
  excludedRecords.sort((a, b) => a.recordId.localeCompare(b.recordId));
  postSnapshotChanges.sort((a, b) => a.recordId.localeCompare(b.recordId));
  const result = {
    snapshotId, contractId, contractVersion, metricId, timezone,
    snapshotAsOf: new Date(asOf).toISOString(),
    periodStart: new Date(start).toISOString(), periodEnd: new Date(end).toISOString(),
    sourceRecordCount: records.length,
    includedRecordIds, excludedRecords, postSnapshotChanges,
    blockingIssues, hasBlockingIssues: blockingIssues.length > 0
  };
  result.populationDigest = createHash("sha256").update(JSON.stringify(result), "utf8").digest("hex");
  return Object.freeze({
    ...result,
    includedRecordIds: Object.freeze(includedRecordIds),
    excludedRecords: Object.freeze(excludedRecords.map(item => Object.freeze(item))),
    postSnapshotChanges: Object.freeze(postSnapshotChanges.map(item => Object.freeze(item))),
    blockingIssues: Object.freeze(blockingIssues.map(item => Object.freeze(item)))
  });
}
