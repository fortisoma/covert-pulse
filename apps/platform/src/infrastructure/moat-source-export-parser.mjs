import { createHash } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";
import { validateSourceSelectionContract } from "../domain/moat-source-selection.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}

function requiredText(value, field, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("SOURCE_EXPORT_NORMALIZATION_INVALID", field + " must be a non-empty string.");
  }
  return value.trim();
}

function parseTimestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) || !Number.isFinite(Date.parse(value))) {
    fail("SOURCE_EXPORT_NORMALIZATION_INVALID", field + " must be a date-time with an explicit timezone.");
  }
  return value;
}

/**
 * Parses a bounded, integrity-checked JSON source-export profile and derives
 * canonical selection records directly from raw export fields. No adapter
 * supplied normalised selection object is trusted.
 *
 * The source-native attestation must bind the same export digest. This parser
 * proves byte-to-record derivation for this JSON profile, not vendor query
 * completeness, API snapshot semantics or source-side field meaning.
 */
export function parseGovernedSourceExport({ contract: rawContract, bytes, integrity, operation } = {}) {
  const contract = validateSourceSelectionContract(rawContract);
  const requiredFactFields = {
    count: [],
    percentage: ["numerator"],
    ratio: ["numerator", "denominator"],
    sum: ["value"],
    average: ["value"],
    minimum: ["value"],
    maximum: ["value"]
  };
  const configuredFactFields = Object.keys(contract.factFields).sort();
  const requiredFields = Object.hasOwn(requiredFactFields, operation) ? requiredFactFields[operation] : null;
  if (!requiredFields || configuredFactFields.length !== requiredFields.length ||
      requiredFields.some(field => !contract.factFields[field]) ||
      configuredFactFields.some(field => !requiredFields.includes(field))) {
    fail("SOURCE_EXPORT_FACT_MAPPING_REQUIRED", "The approved source contract must map exactly the fields required by the registered metric calculation.");
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 20 * 1024 * 1024) {
    fail("SOURCE_EXPORT_BYTES_INVALID", "The raw source export must be a non-empty byte array no larger than 20 MiB.");
  }
  const algorithms = { sha256: 64, sha384: 96, sha512: 128 };
  if (!integrity || !Object.hasOwn(algorithms, integrity.algorithm) ||
      typeof integrity.digest !== "string" ||
      !new RegExp("^[a-f0-9]{" + algorithms[integrity.algorithm] + "}$", "i").test(integrity.digest)) {
    fail("SOURCE_EXPORT_INTEGRITY_INVALID", "A supported source-export integrity digest is required.");
  }
  const observedDigest = createHash(integrity.algorithm).update(bytes).digest("hex");
  if (observedDigest !== integrity.digest.toLowerCase()) {
    fail("SOURCE_EXPORT_DIGEST_MISMATCH", "Raw source-export bytes do not match the governed evidence digest.", 403);
  }

  let payload;
  try {
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    payload = JSON.parse(decoded);
  } catch {
    fail("SOURCE_EXPORT_PARSE_FAILED", "The integrity-checked source export is not valid UTF-8 JSON.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      payload.version !== "source-export/v1" || !Array.isArray(payload.records) || payload.records.length === 0) {
    fail("SOURCE_EXPORT_SCHEMA_INVALID", "The source export must use source-export/v1 and contain a non-empty records array.");
  }

  const seen = new Set();
  const metricFacts = [];
  const records = payload.records.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.getPrototypeOf(raw) !== Object.prototype) {
      fail("SOURCE_EXPORT_RECORD_INVALID", "Every source export record must be a JSON object.");
    }
    const id = requiredText(raw[contract.fields.recordId], "records[" + index + "]." + contract.fields.recordId, 200);
    if (seen.has(id)) fail("SOURCE_EXPORT_DUPLICATE_RECORD", "The raw source export contains duplicate record IDs.", 409);
    seen.add(id);
    const status = requiredText(raw[contract.fields.status], "records[" + index + "]." + contract.fields.status, 100);
    const eventAt = parseTimestamp(raw[contract.fields.timestamp], "records[" + index + "]." + contract.fields.timestamp);
    const deletedRaw = raw[contract.fields.deletedAt];
    const mergedRaw = raw[contract.fields.mergedInto];
    if (deletedRaw === "" || mergedRaw === "") {
      fail("SOURCE_EXPORT_NORMALIZATION_INVALID", "Empty strings are not accepted as null deletion or merge markers.");
    }
    const deletedAt = deletedRaw === null || deletedRaw === undefined
      ? null : parseTimestamp(deletedRaw, "records[" + index + "]." + contract.fields.deletedAt);
    const mergedInto = mergedRaw === null || mergedRaw === undefined
      ? null : requiredText(mergedRaw, "records[" + index + "]." + contract.fields.mergedInto, 200);
    const fact = { recordId: id };
    for (const [factField, sourceField] of Object.entries(contract.factFields)) {
      const value = raw[sourceField];
      const validValue = operation === "percentage" && factField === "numerator"
        ? typeof value === "boolean"
        : typeof value === "number" && Number.isFinite(value) && value >= 0;
      if (!validValue) {
        fail("SOURCE_EXPORT_METRIC_FIELD_INVALID", "Mapped metric field " + sourceField + " has an invalid type or value for the registered " + operation + " calculation.");
      }
      fact[factField] = value;
    }
    metricFacts.push(Object.freeze(fact));
    return Object.freeze({
      [contract.fields.recordId]: id,
      [contract.fields.timestamp]: eventAt,
      [contract.fields.status]: status,
      [contract.fields.deletedAt]: deletedAt,
      [contract.fields.mergedInto]: mergedInto
    });
  });
  return Object.freeze({
    exportVersion: payload.version,
    observedDigest,
    recordCount: records.length,
    records: Object.freeze(records),
    metricFacts: Object.freeze(metricFacts)
  });
}
