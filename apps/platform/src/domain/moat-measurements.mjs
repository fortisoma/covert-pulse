import { DomainError } from "./enquiries.mjs";

const MAX_ITEMS = 100;
const MAX_TEXT = 4000;

function text(value, field, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function dateTime(value, field) {
  if (typeof value !== "string" || !value.trim() ||
      Number.isNaN(Date.parse(value)) ||
      !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value)) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO date-time with an explicit timezone.");
  }
  return new Date(value).toISOString();
}

const RIGHTS_BASES = new Set([
  "tenant_provided", "contractual_authority", "consent", "public_source",
  "licensed", "internal_business_record", "other_review_required"
]);

const RETENTION_CLASSES = new Set([
  "source_controlled", "contractual_period", "business_record_schedule",
  "legal_hold", "review_required"
]);

const DIGEST_ALGORITHMS = new Set(["sha256", "sha384", "sha512"]);

export function validateGovernedEvidenceReference(input, field = "evidence") {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an evidence reference object.");
  }
  const integrity = input.integrity;
  if (!integrity || typeof integrity !== "object" || Array.isArray(integrity)) {
    throw new DomainError("EVIDENCE_INTEGRITY_REQUIRED", field + ".integrity is required.");
  }
  const algorithm = text(integrity.algorithm, field + ".integrity.algorithm", 16).toLowerCase();
  if (!DIGEST_ALGORITHMS.has(algorithm)) {
    throw new DomainError("EVIDENCE_INTEGRITY_INVALID", field + ".integrity.algorithm is not supported.");
  }
  const digest = text(integrity.digest, field + ".integrity.digest", 256).toLowerCase();
  const expectedLength = algorithm === "sha256" ? 64 : algorithm === "sha384" ? 96 : 128;
  if (!new RegExp("^[a-f0-9]{" + expectedLength + "}$").test(digest)) {
    throw new DomainError("EVIDENCE_INTEGRITY_INVALID", field + ".integrity.digest has an invalid format.");
  }
  const rightsBasis = text(input.rightsBasis, field + ".rightsBasis", 80);
  if (!RIGHTS_BASES.has(rightsBasis)) {
    throw new DomainError("EVIDENCE_RIGHTS_UNRECOGNISED", field + ".rightsBasis is not recognised.");
  }
  const retentionClass = text(input.retentionClass, field + ".retentionClass", 80);
  if (!RETENTION_CLASSES.has(retentionClass)) {
    throw new DomainError("EVIDENCE_RETENTION_UNRECOGNISED", field + ".retentionClass is not recognised.");
  }
  return Object.freeze({
    ref: text(input.ref, field + ".ref", 500),
    evidenceType: text(input.evidenceType, field + ".evidenceType", 80),
    capturedAt: dateTime(input.capturedAt, field + ".capturedAt"),
    sourceSystem: text(input.sourceSystem, field + ".sourceSystem", 120),
    sourceOwner: text(input.sourceOwner, field + ".sourceOwner", 160),
    rightsBasis,
    permittedPurpose: text(input.permittedPurpose, field + ".permittedPurpose", 500),
    retentionClass,
    retentionUntil: input.retentionUntil == null ? null : dateTime(input.retentionUntil, field + ".retentionUntil"),
    integrity: Object.freeze({ algorithm, digest }),
    limitation: input.limitation == null ? null : text(input.limitation, field + ".limitation", 500)
  });
}

export function validateGovernedEvidenceReferences(value, field = "evidence") {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain at most " + MAX_ITEMS + " references.");
  }
  const refs = value.map((item, index) => validateGovernedEvidenceReference(item, field + "[" + index + "]"));
  if (new Set(refs.map(item => item.ref)).size !== refs.length) {
    throw new DomainError("VALIDATION_ERROR", field + " references must be unique.");
  }
  return Object.freeze(refs);
}

export const METRIC_DIRECTIONS = Object.freeze(["increase", "decrease", "target_range", "observe"]);
export const METRIC_UNITS = Object.freeze([
  "count", "percentage", "currency_minor", "seconds", "minutes", "hours",
  "days", "ratio", "score", "boolean"
]);

export function validateMetricDefinition(input, field = "metricDefinitions") {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new DomainError("VALIDATION_ERROR", field + " must be a metric definition object.");
  }
  const direction = text(input.direction, field + ".direction", 40);
  const unit = text(input.unit, field + ".unit", 40);
  if (!METRIC_DIRECTIONS.includes(direction)) {
    throw new DomainError("METRIC_DIRECTION_INVALID", field + ".direction is not recognised.");
  }
  if (!METRIC_UNITS.includes(unit)) {
    throw new DomainError("METRIC_UNIT_INVALID", field + ".unit is not recognised.");
  }
  const denominator = input.denominator == null ? null : text(input.denominator, field + ".denominator", MAX_TEXT);
  if (unit === "percentage" && !denominator) {
    throw new DomainError("METRIC_DENOMINATOR_REQUIRED", field + ".denominator is required for percentage metrics.");
  }
  const window = input.window;
  if (!window || typeof window !== "object" || Array.isArray(window)) {
    throw new DomainError("METRIC_WINDOW_REQUIRED", field + ".window must define a measurement window.");
  }
  const windowType = text(window.type, field + ".window.type", 40);
  if (!["rolling", "calendar", "event_cohort", "point_in_time"].includes(windowType)) {
    throw new DomainError("METRIC_WINDOW_INVALID", field + ".window.type is not recognised.");
  }
  const windowLength = window.length == null ? null : window.length;
  if (windowType !== "point_in_time" && (!Number.isInteger(windowLength) || windowLength < 1 || windowLength > 3660)) {
    throw new DomainError("METRIC_WINDOW_INVALID", field + ".window.length must be an integer from 1 to 3660.");
  }
  return Object.freeze({
    metricId: text(input.metricId, field + ".metricId", 100),
    name: text(input.name, field + ".name", 160),
    intent: text(input.intent, field + ".intent", MAX_TEXT),
    numerator: text(input.numerator, field + ".numerator", MAX_TEXT),
    denominator,
    population: text(input.population, field + ".population", MAX_TEXT),
    window: Object.freeze({ type: windowType, length: windowLength, unit: window.unit == null ? null : text(window.unit, field + ".window.unit", 40) }),
    exclusions: Object.freeze((() => {
      const list = input.exclusions ?? [];
      if (!Array.isArray(list) || list.length > 100) throw new DomainError("VALIDATION_ERROR", field + ".exclusions must contain at most 100 entries.");
      return list.map((item, index) => text(item, field + ".exclusions[" + index + "]", 500));
    })()),
    source: text(input.source, field + ".source", 500),
    calculationVersion: text(input.calculationVersion, field + ".calculationVersion", 80),
    unit,
    direction,
    limitations: text(input.limitations, field + ".limitations", MAX_TEXT)
  });
}

export function validateMetricDefinitions(value, field = "metricDefinitions") {
  if (!Array.isArray(value) || value.length < 1 || value.length > 30) {
    throw new DomainError("METRIC_DEFINITIONS_REQUIRED", field + " must contain 1 to 30 definitions.");
  }
  const definitions = value.map((item, index) => validateMetricDefinition(item, field + "[" + index + "]"));
  if (new Set(definitions.map(item => item.metricId)).size !== definitions.length) {
    throw new DomainError("VALIDATION_ERROR", field + " metricId values must be unique.");
  }
  return Object.freeze(definitions);
}
