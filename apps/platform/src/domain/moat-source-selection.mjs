import { createHash } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}

function requiredText(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", field + " is required.");
  }
  return value.trim();
}

function timestamp(value, field) {
  const match = typeof value === "string"
    ? value.match(/^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d{1,9})?(Z|[+-]\\d{2}:\\d{2})$/i)
    : null;
  if (!match) {
    fail("SOURCE_SELECTION_INPUT_INVALID", field + " must be an ISO 8601 date-time with an explicit timezone.");
  }
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, offset] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 ||
      calendar.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) {
    fail("SOURCE_SELECTION_INPUT_INVALID", field + " contains an invalid calendar date or clock time.");
  }
  if (offset.toUpperCase() !== "Z") {
    const offsetHours = Number(offset.slice(1, 3));
    const offsetMinutes = Number(offset.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) {
      fail("SOURCE_SELECTION_INPUT_INVALID", field + " contains an invalid UTC offset.");
    }
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    fail("SOURCE_SELECTION_INPUT_INVALID", field + " is not a valid date-time.");
  }
  return parsed;
}

function assertTimezoneOffset(value, field, timeZone) {
  const instant = timestamp(value, field);
  const match = value.match(/(Z|[+-][0-9]{2}:[0-9]{2})$/i);
  const declaredOffset = match[1].toUpperCase() === "Z"
    ? 0
    : (match[1][0] === "+" ? 1 : -1) *
      (Number(match[1].slice(1, 3)) * 60 + Number(match[1].slice(4, 6)));
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(instant));
  const values = Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  const localAsUtc = Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute, values.second);
  const expectedOffset = (localAsUtc - Math.floor(instant / 1000) * 1000) / 60000;
  if (declaredOffset !== expectedOffset) {
    fail("SOURCE_SELECTION_PERIOD_TIMEZONE_MISMATCH", field + " offset does not match the contract's IANA timezone at that instant.");
  }
}

function stableJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  fail("SOURCE_SELECTION_CONTRACT_INVALID", "The selection contract contains an unsupported value.");
}

/**
 * Validates a provider-neutral, source-specific selection contract. The field
 * mapping and status vocabulary must be reviewed against the source API before
 * this contract can be treated as authoritative.
 */
export function validateSourceSelectionContract(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "A source selection contract is required.");
  }
  const contract = {
    contractId: requiredText(input.contractId, "contractId", 200),
    version: requiredText(input.version, "version", 100),
    sourceSystem: requiredText(input.sourceSystem, "sourceSystem"),
    metricId: requiredText(input.metricId, "metricId", 100),
    timezone: requiredText(input.timezone, "timezone", 100),
    fields: {
      recordId: requiredText(input.fields?.recordId, "fields.recordId", 100),
      timestamp: requiredText(input.fields?.timestamp, "fields.timestamp", 100),
      status: requiredText(input.fields?.status, "fields.status", 100),
      deletedAt: requiredText(input.fields?.deletedAt, "fields.deletedAt", 100),
      mergedInto: requiredText(input.fields?.mergedInto, "fields.mergedInto", 100)
    },
    factFields: input.factFields ?? {},
    intervalBoundary: input.intervalBoundary,
    deletedRecordPolicy: input.deletedRecordPolicy,
    mergedRecordPolicy: input.mergedRecordPolicy,
    duplicateRecordPolicy: input.duplicateRecordPolicy,
    includedStatuses: input.includedStatuses,
    excludedStatuses: input.excludedStatuses
  };
  try {
    new Intl.DateTimeFormat("en", { timeZone: contract.timezone });
  } catch {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "timezone must be a recognised IANA time zone.");
  }
  if (new Set(Object.values(contract.fields)).size !== Object.keys(contract.fields).length) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "Source field mappings must be distinct.");
  }
  if (!contract.factFields || typeof contract.factFields !== "object" || Array.isArray(contract.factFields) ||
      Object.getPrototypeOf(contract.factFields) !== Object.prototype ||
      Object.keys(contract.factFields).some(key => !["numerator", "denominator", "value"].includes(key))) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "Metric fact field mappings may contain only numerator, denominator and value.");
  }
  contract.factFields = Object.fromEntries(Object.entries(contract.factFields).map(([key, value]) =>
    [key, requiredText(value, "factFields." + key, 100)]
  ));
  const allMappedFields = [...Object.values(contract.fields), ...Object.values(contract.factFields)];
  if (new Set(allMappedFields).size !== allMappedFields.length) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "Selection and metric fact mappings must use distinct source fields.");
  }
  if (contract.intervalBoundary !== "[start,end)" ||
      contract.deletedRecordPolicy !== "exclude" ||
      contract.mergedRecordPolicy !== "exclude" ||
      contract.duplicateRecordPolicy !== "reject") {
    fail("SOURCE_SELECTION_CONTRACT_UNSUPPORTED", "The current conformance profile requires half-open periods, deleted/merged exclusion and duplicate rejection.");
  }
  if (!Array.isArray(contract.includedStatuses) || contract.includedStatuses.length === 0 ||
      !Array.isArray(contract.excludedStatuses)) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "Explicit included and excluded status sets are required.");
  }
  contract.includedStatuses = contract.includedStatuses.map((value, index) => requiredText(value, "includedStatuses[" + index + "]", 100)).sort();
  contract.excludedStatuses = contract.excludedStatuses.map((value, index) => requiredText(value, "excludedStatuses[" + index + "]", 100)).sort();
  if (new Set(contract.includedStatuses).size !== contract.includedStatuses.length ||
      new Set(contract.excludedStatuses).size !== contract.excludedStatuses.length ||
      contract.includedStatuses.some(value => contract.excludedStatuses.includes(value))) {
    fail("SOURCE_SELECTION_CONTRACT_INVALID", "Status sets must be unique and mutually exclusive.");
  }
  return Object.freeze({
    ...contract,
    fields: Object.freeze(contract.fields),
    factFields: Object.freeze(contract.factFields),
    includedStatuses: Object.freeze(contract.includedStatuses),
    excludedStatuses: Object.freeze(contract.excludedStatuses)
  });
}

/** SHA-256 fingerprint of the canonical, validated source-selection contract. */
export function calculateSourceSelectionContractDigest(input) {
  const contract = validateSourceSelectionContract(input);
  return createHash("sha256").update(stableJson(contract), "utf8").digest("hex");
}

/**
 * Independently evaluates normalised source records using the approved
 * selection rules. All records are accounted for once; no silent deduplication
 * or implicit status/date coercion is permitted.
 */
export function evaluateSourceSelection({ contract: rawContract, records, periodStart, periodEnd } = {}) {
  const contract = validateSourceSelectionContract(rawContract);
  assertTimezoneOffset(periodStart, "periodStart", contract.timezone);
  assertTimezoneOffset(periodEnd, "periodEnd", contract.timezone);
  const start = timestamp(periodStart, "periodStart");
  const end = timestamp(periodEnd, "periodEnd");
  if (end <= start) fail("SOURCE_SELECTION_PERIOD_INVALID", "periodEnd must be later than periodStart.");
  if (!Array.isArray(records) || records.length === 0) {
    fail("SOURCE_SELECTION_INPUT_INVALID", "A non-empty source record set is required.");
  }
  const seen = new Set();
  const includedRecordIds = [];
  const excludedRecords = [];
  for (const [index, record] of records.entries()) {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      fail("SOURCE_SELECTION_INPUT_INVALID", "Every source record must be an object.");
    }
    const id = requiredText(record[contract.fields.recordId], "records[" + index + "].recordId", 200);
    if (seen.has(id)) fail("SOURCE_SELECTION_DUPLICATE_RECORD", "The source snapshot contains duplicate record IDs.", 409);
    seen.add(id);
    const status = requiredText(record[contract.fields.status], "records[" + index + "].status", 100);
    const eventAt = timestamp(record[contract.fields.timestamp], "records[" + index + "].timestamp");
    const deletedAt = record[contract.fields.deletedAt];
    const mergedInto = record[contract.fields.mergedInto];
    if (deletedAt === "" || mergedInto === "") {
      fail("SOURCE_SELECTION_INPUT_INVALID", "Empty strings are not accepted as null deletion or merge markers.");
    }
    let reason = null;
    if (deletedAt !== null && deletedAt !== undefined) {
      timestamp(deletedAt, "records[" + index + "].deletedAt");
      reason = "deleted";
    } else if (mergedInto !== null && mergedInto !== undefined) {
      requiredText(mergedInto, "records[" + index + "].mergedInto", 200);
      reason = "merged";
    } else if (contract.excludedStatuses.includes(status)) {
      reason = "status_excluded";
    } else if (!contract.includedStatuses.includes(status)) {
      reason = "status_not_included";
    } else if (eventAt < start || eventAt >= end) {
      reason = "outside_period";
    }
    if (reason) excludedRecords.push({ recordId: id, reason });
    else includedRecordIds.push(id);
  }
  includedRecordIds.sort();
  excludedRecords.sort((a, b) => a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0);
  return Object.freeze({
    contractId: contract.contractId,
    contractVersion: contract.version,
    contractDigest: calculateSourceSelectionContractDigest(contract),
    periodStart: new Date(start).toISOString(),
    periodEnd: new Date(end).toISOString(),
    sourceRecordCount: records.length,
    includedRecordIds: Object.freeze(includedRecordIds),
    excludedRecords: Object.freeze(excludedRecords.map(item => Object.freeze(item)))
  });
}

/**
 * Compares adapter output against an independently evaluated golden fixture.
 * Fixtures must be sourced from controlled source-system snapshots; synthetic
 * fixtures establish harness behaviour, not vendor conformance.
 */
export function validateSourceSelectionConformance({ contract, fixtures } = {}) {
  const validatedContract = validateSourceSelectionContract(contract);
  if (!Array.isArray(fixtures) || fixtures.length === 0) {
    fail("SOURCE_SELECTION_FIXTURES_REQUIRED", "At least one source-selection conformance fixture is required.");
  }
  const results = fixtures.map((fixture, index) => {
    if (requiredText(fixture?.sourceSystem, "fixtures[" + index + "].sourceSystem") !== validatedContract.sourceSystem) {
      fail("SOURCE_SELECTION_CONFORMANCE_SCOPE_MISMATCH", "A conformance fixture belongs to a different source system.", 403);
    }
    const fixtureId = requiredText(fixture.fixtureId, "fixtures[" + index + "].fixtureId", 200);
    const provenance = fixture.provenance;
    if (!provenance || typeof provenance !== "object" || Array.isArray(provenance)) {
      fail("SOURCE_SELECTION_FIXTURE_PROVENANCE_REQUIRED", "Each golden fixture requires source snapshot provenance.");
    }
    const snapshotId = requiredText(provenance.snapshotId, "fixtures[" + index + "].provenance.snapshotId", 300);
    const apiVersion = requiredText(provenance.apiVersion, "fixtures[" + index + "].provenance.apiVersion", 100);
    const evidenceRef = requiredText(provenance.evidenceRef, "fixtures[" + index + "].provenance.evidenceRef", 500);
    const queryFingerprint = requiredText(provenance.queryFingerprint, "fixtures[" + index + "].provenance.queryFingerprint", 64).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(queryFingerprint)) {
      fail("SOURCE_SELECTION_FIXTURE_PROVENANCE_INVALID", "Golden fixture queryFingerprint must be a SHA-256 digest.");
    }
    const capturedAt = new Date(timestamp(provenance.capturedAt, "fixtures[" + index + "].provenance.capturedAt")).toISOString();
    const expected = evaluateSourceSelection({
      contract: validatedContract, records: fixture?.sourceRecords,
      periodStart: fixture?.periodStart, periodEnd: fixture?.periodEnd
    });
    const actual = fixture?.adapterResult;
    if (!actual || !Array.isArray(actual.includedRecordIds) || !Array.isArray(actual.excludedRecords)) {
      fail("SOURCE_SELECTION_CONFORMANCE_INVALID", "Each fixture must include the adapter's complete inclusion/exclusion result.");
    }
    const actualIncluded = actual.includedRecordIds.map((id, itemIndex) =>
      requiredText(id, "fixtures[" + index + "].adapterResult.includedRecordIds[" + itemIndex + "]", 200)
    ).sort();
    const actualExcluded = actual.excludedRecords.map((item, itemIndex) => ({
      recordId: requiredText(item?.recordId, "fixtures[" + index + "].adapterResult.excludedRecords[" + itemIndex + "].recordId", 200),
      reason: requiredText(item?.reason, "fixtures[" + index + "].adapterResult.excludedRecords[" + itemIndex + "].reason", 100)
    })).sort((a, b) => a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0);
    if (new Set(actualIncluded).size !== actualIncluded.length ||
        new Set(actualExcluded.map(item => item.recordId)).size !== actualExcluded.length ||
        actualIncluded.length + actualExcluded.length !== expected.sourceRecordCount ||
        stableJson(actualIncluded) !== stableJson(expected.includedRecordIds) ||
        stableJson(actualExcluded) !== stableJson(expected.excludedRecords)) {
      fail("SOURCE_SELECTION_CONFORMANCE_FAILED", "The source adapter does not match the independently evaluated selection rules for fixture " + (fixtureId) + ".", 409);
    }
    return Object.freeze({
      fixtureId, sourceSystem: validatedContract.sourceSystem, metricId: validatedContract.metricId,
      snapshotId, apiVersion, evidenceRef, queryFingerprint, capturedAt,
      sourceRecordCount: expected.sourceRecordCount,
      includedRecordCount: expected.includedRecordIds.length,
      excludedRecordCount: expected.excludedRecords.length
    });
  });
  return Object.freeze({
    contractId: validatedContract.contractId,
    contractVersion: validatedContract.version,
    contractDigest: calculateSourceSelectionContractDigest(validatedContract),
    fixtureCount: results.length,
    fixtures: Object.freeze(results)
  });
}
