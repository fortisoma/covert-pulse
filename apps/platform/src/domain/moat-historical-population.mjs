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

function assertTimezoneOffset(value, field, timeZone) {
  const epoch = instant(value, field);
  const match = value.match(/(Z|[+-][0-9]{2}:[0-9]{2})$/i);
  const declaredOffset = match[1].toUpperCase() === "Z" ? 0 :
    (match[1][0] === "+" ? 1 : -1) *
    (Number(match[1].slice(1, 3)) * 60 + Number(match[1].slice(4, 6)));
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(epoch));
  const values = Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  const localAsUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
  const expectedOffset = (localAsUtc - Math.floor(epoch / 1000) * 1000) / 60000;
  if (declaredOffset !== expectedOffset) {
    fail("HISTORICAL_POPULATION_TIMEZONE_MISMATCH", field + " offset does not match the snapshot IANA timezone at that instant.");
  }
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
  const sourceSystem = text(snapshot.sourceSystem, "snapshot.sourceSystem", 120);
  const queryFingerprint = text(snapshot.queryFingerprint, "snapshot.queryFingerprint", 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(queryFingerprint)) {
    fail("HISTORICAL_POPULATION_QUERY_FINGERPRINT_INVALID", "snapshot.queryFingerprint must be a SHA-256 hex digest.");
  }
  const contractId = text(snapshot.contractId, "snapshot.contractId");
  const contractVersion = text(snapshot.contractVersion, "snapshot.contractVersion", 100);
  const metricId = text(snapshot.metricId, "snapshot.metricId", 100);
  const timezone = text(snapshot.timezone, "snapshot.timezone", 100);
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); }
  catch { fail("HISTORICAL_POPULATION_TIMEZONE_INVALID", "timezone must be a recognised IANA timezone."); }
  const asOf = instant(snapshot.asOf, "snapshot.asOf");
  assertTimezoneOffset(snapshot.periodStart, "snapshot.periodStart", timezone);
  assertTimezoneOffset(snapshot.periodEnd, "snapshot.periodEnd", timezone);
  const start = instant(snapshot.periodStart, "snapshot.periodStart");
  const end = instant(snapshot.periodEnd, "snapshot.periodEnd");
  if (end <= start || asOf < end) {
    fail("HISTORICAL_POPULATION_SNAPSHOT_INVALID", "The reporting period must be valid and the snapshot cutoff must not precede period end.");
  }
  if (!Array.isArray(records)) {
    fail("HISTORICAL_POPULATION_RECORDS_REQUIRED", "Snapshot records must be supplied as an array.");
  }

  const seen = new Set();
  const includedRecordIds = [];
  const recordLedger = [];
  const excludedRecords = [];
  const postSnapshotChanges = [];
  const unresolvedRecords = [];
  const blockingIssues = [];
  const effectiveKnownMergeEdges = new Map();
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
      const reason = "observed_after_snapshot_cutoff";
      excludedRecords.push({ recordId, reason });
      recordLedger.push({ recordId, eventAt: new Date(eventAt).toISOString(), firstObservedAt: new Date(firstObservedAt).toISOString(), disposition: "excluded", reason });
      continue;
    }
    if (eventAt < start || eventAt >= end) {
      const reason = "outside_reporting_period";
      excludedRecords.push({ recordId, reason });
      recordLedger.push({ recordId, eventAt: new Date(eventAt).toISOString(), firstObservedAt: new Date(firstObservedAt).toISOString(), disposition: "excluded", reason });
      continue;
    }

    const hasDeletionMetadata = ["deletedAt", "deletionObservedAt", "deletionReason"]
      .some(key => record[key] !== null && record[key] !== undefined);
    const hasMergeMetadata = ["mergedInto", "mergeEffectiveAt", "mergeObservedAt"]
      .some(key => record[key] !== null && record[key] !== undefined);
    if (hasDeletionMetadata && !["deletedAt", "deletionObservedAt", "deletionReason"]
      .every(key => record[key] !== null && record[key] !== undefined)) {
      fail("HISTORICAL_POPULATION_DELETION_METADATA_INCOMPLETE", prefix + " deletion metadata must include effective time, observed time and reason.");
    }
    if (hasMergeMetadata && !["mergedInto", "mergeEffectiveAt", "mergeObservedAt"]
      .every(key => record[key] !== null && record[key] !== undefined)) {
      fail("HISTORICAL_POPULATION_MERGE_METADATA_INCOMPLETE", prefix + " merge metadata must include target, effective time and observed time.");
    }

    let unresolved = false;
    const lifecycleChanges = [];
    if (hasDeletionMetadata) {
      const deletedAt = instant(record.deletedAt, prefix + "deletedAt");
      const deletionObservedAt = instant(record.deletionObservedAt, prefix + "deletionObservedAt");
      const deletionReason = text(record.deletionReason, prefix + "deletionReason", 100);
      if (deletionObservedAt <= asOf && deletedAt <= asOf) {
        blockingIssues.push({
          recordId, code: "DELETION_METRIC_POLICY_REQUIRED",
          message: "A deletion effective and known by the snapshot cutoff requires an explicit metric-specific deletion policy."
        });
        unresolvedRecords.push({ recordId, reason: "deletion_requires_metric_policy", deletionReason });
        unresolved = true;
      } else {
        lifecycleChanges.push({
          recordId, change: "deletion",
          effectiveAt: new Date(deletedAt).toISOString(),
          observedAt: new Date(deletionObservedAt).toISOString(),
          reason: deletionReason,
          knownAtSnapshot: deletionObservedAt <= asOf,
          effectiveAtSnapshot: deletedAt <= asOf
        });
      }
    }
    if (hasMergeMetadata) {
      const mergedInto = text(record.mergedInto, prefix + "mergedInto");
      const mergeEffectiveAt = instant(record.mergeEffectiveAt, prefix + "mergeEffectiveAt");
      const mergeObservedAt = instant(record.mergeObservedAt, prefix + "mergeObservedAt");
      if (mergeObservedAt <= asOf && mergeEffectiveAt <= asOf) {
        effectiveKnownMergeEdges.set(recordId, mergedInto);
        blockingIssues.push({
          recordId, code: "MERGE_GRAIN_POLICY_REQUIRED",
          message: "A merge effective and known by the snapshot cutoff requires an explicit metric unit-of-analysis decision."
        });
        unresolvedRecords.push({ recordId, reason: "merge_requires_metric_grain_policy", mergedInto });
        unresolved = true;
      } else {
        lifecycleChanges.push({
          recordId, change: "merge", targetRecordId: mergedInto,
          effectiveAt: new Date(mergeEffectiveAt).toISOString(),
          observedAt: new Date(mergeObservedAt).toISOString(),
          knownAtSnapshot: mergeObservedAt <= asOf,
          effectiveAtSnapshot: mergeEffectiveAt <= asOf
        });
      }
    }
    postSnapshotChanges.push(...lifecycleChanges);
    if (unresolved) {
      recordLedger.push({
        recordId, eventAt: new Date(eventAt).toISOString(),
        firstObservedAt: new Date(firstObservedAt).toISOString(),
        disposition: "unresolved", reason: "lifecycle_policy_required"
      });
      continue;
    }
    includedRecordIds.push(recordId);
    recordLedger.push({ recordId, eventAt: new Date(eventAt).toISOString(), firstObservedAt: new Date(firstObservedAt).toISOString(), disposition: "included" });
  }
  const visitedMergeNodes = new Set();
  for (const startId of effectiveKnownMergeEdges.keys()) {
    const path = [];
    const positionById = new Map();
    let currentId = startId;
    while (effectiveKnownMergeEdges.has(currentId) && !visitedMergeNodes.has(currentId)) {
      if (positionById.has(currentId)) {
        const cycleIds = path.slice(positionById.get(currentId));
        for (const cycleId of cycleIds) {
          blockingIssues.push({
            recordId: cycleId, code: "MERGE_LINEAGE_CYCLE",
            message: "The source merge lineage contains a cycle at the snapshot cutoff."
          });
        }
        break;
      }
      positionById.set(currentId, path.length);
      path.push(currentId);
      currentId = effectiveKnownMergeEdges.get(currentId);
    }
    for (const pathId of path) visitedMergeNodes.add(pathId);
  }
  includedRecordIds.sort();
  recordLedger.sort((a, b) => a.recordId.localeCompare(b.recordId));
  excludedRecords.sort((a, b) => a.recordId.localeCompare(b.recordId));
  unresolvedRecords.sort((a, b) => a.recordId.localeCompare(b.recordId));
  postSnapshotChanges.sort((a, b) => a.recordId.localeCompare(b.recordId));
  blockingIssues.sort((a, b) => a.recordId.localeCompare(b.recordId) || a.code.localeCompare(b.code));
  const result = {
    snapshotId, sourceSystem, queryFingerprint, contractId, contractVersion, metricId, timezone,
    snapshotAsOf: new Date(asOf).toISOString(),
    periodStart: new Date(start).toISOString(), periodEnd: new Date(end).toISOString(),
    sourceRecordCount: records.length,
    includedRecordIds, recordLedger, excludedRecords, unresolvedRecords, postSnapshotChanges,
    blockingIssues, hasBlockingIssues: blockingIssues.length > 0
  };
  result.populationDigest = createHash("sha256").update(JSON.stringify(result), "utf8").digest("hex");
  return Object.freeze({
    ...result,
    includedRecordIds: Object.freeze(includedRecordIds),
    recordLedger: Object.freeze(recordLedger.map(item => Object.freeze(item))),
    excludedRecords: Object.freeze(excludedRecords.map(item => Object.freeze(item))),
    unresolvedRecords: Object.freeze(unresolvedRecords.map(item => Object.freeze(item))),
    postSnapshotChanges: Object.freeze(postSnapshotChanges.map(item => Object.freeze(item))),
    blockingIssues: Object.freeze(blockingIssues.map(item => Object.freeze(item)))
  });
}
