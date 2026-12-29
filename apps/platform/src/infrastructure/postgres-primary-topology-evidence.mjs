import { types as nodeTypes } from "node:util";
import { DomainError } from "../domain/enquiries.mjs";

const EVIDENCE_KEYS = [
  "version", "decisionNonce", "clusterId", "databaseName", "instanceId",
  "leaderId", "leaseId", "leadershipEpoch", "restoreEpoch",
  "fencingGeneration", "authorityId", "witnessId", "witnessCheckpointId",
  "issuedAt", "expiresAt", "authorityProofDigest", "witnessProofDigest"
];

function fail(code, message, status = 409) {
  throw new DomainError(code, message, status);
}

function exactObject(value, expectedKeys, field) {
  if (value && typeof value === "object" && nodeTypes.isProxy(value)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " cannot be a Proxy object.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must be a plain object.");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => {
    if (typeof key !== "string") return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return !descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value");
  })) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " cannot contain symbols, accessors or non-enumerable properties.");
  }
  const actual = keys.sort();
  const expected = [...expectedKeys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must contain exactly the governed fields.");
  }
}

function requiredText(value, field, max = 300) {
  if (typeof value !== "string" || !value.trim() || value.trim() !== value || value.length > max) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must be a non-empty, trimmed string.");
  }
  return value;
}

function timestamp(value, field) {
  const match = typeof value === "string"
    ? value.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:[.]([0-9]{1,3}))?(Z|[+-][0-9]{2}:[0-9]{2})$/)
    : null;
  if (!match) fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must be an ISO 8601 timestamp with explicit timezone.");
  const [, year, month, day, hour, minute, second, , offset] = match;
  const calendar = new Date(0);
  calendar.setUTCHours(0, 0, 0, 0);
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1 ||
      calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 ||
      Number(second) > 59 || (offset !== "Z" &&
        (Number(offset.slice(1, 3)) > 14 || Number(offset.slice(4, 6)) > 59 ||
          (Number(offset.slice(1, 3)) === 14 && Number(offset.slice(4, 6)) !== 0))) ||
      !Number.isFinite(Date.parse(value))) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " contains an invalid date, time or UTC offset.");
  }
  return Date.parse(value);
}

/**
 * Validates the shape, scope, freshness and monotonic counters of a normalized
 * topology-evidence envelope. This is NOT a cryptographic verifier: only a
 * provider adapter that independently authenticates authority and witness
 * proofs may call this validator and treat its output as authenticated input.
 */
export function validatePostgresPrimaryTopologyEvidence(options = {}) {
  if (options && typeof options === "object" && nodeTypes.isProxy(options)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", "validation options cannot be a Proxy object.");
  }
  if (!options || typeof options !== "object" || Array.isArray(options) ||
      (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", "validation options must be a plain object.");
  }
  const optionKeys = Reflect.ownKeys(options);
  const allowedOptions = new Set(["evidence", "expected", "now", "maxAgeMs", "allowedClockSkewMs"]);
  if (optionKeys.some(key => {
    if (typeof key !== "string" || !allowedOptions.has(key)) return true;
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    return !descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value");
  }) || !Object.hasOwn(options, "evidence") || !Object.hasOwn(options, "expected")) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", "validation options must contain evidence and expected as enumerable data properties and only supported optional fields.");
  }
  const evidence = options.evidence;
  const expected = options.expected;
  const now = Object.hasOwn(options, "now") ? options.now : new Date();
  const maxAgeMs = Object.hasOwn(options, "maxAgeMs") ? options.maxAgeMs : 10_000;
  const allowedClockSkewMs = Object.hasOwn(options, "allowedClockSkewMs") ? options.allowedClockSkewMs : 1_000;
  exactObject(evidence, EVIDENCE_KEYS, "topology evidence");
  exactObject(expected, ["clusterId", "databaseName", "instanceId", "decisionNonce"], "expected topology scope");

  if (evidence.version !== "postgres-primary-topology/v1") {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_VERSION_UNSUPPORTED", "The topology evidence version is unsupported.");
  }
  const decisionNonce = requiredText(evidence.decisionNonce, "decisionNonce", 128);
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(decisionNonce) ||
      decisionNonce !== requiredText(expected.decisionNonce, "expected.decisionNonce", 128)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_NONCE_MISMATCH", "The topology evidence is not bound to this decision nonce.");
  }

  const scope = {
    clusterId: requiredText(evidence.clusterId, "clusterId", 200),
    databaseName: requiredText(evidence.databaseName, "databaseName", 128),
    instanceId: requiredText(evidence.instanceId, "instanceId", 200)
  };
  for (const key of ["clusterId", "databaseName", "instanceId"]) {
    if (scope[key] !== requiredText(expected[key], "expected." + key, 200)) {
      fail("POSTGRES_TOPOLOGY_EVIDENCE_SCOPE_MISMATCH", "The topology evidence does not match the connected database scope.");
    }
  }

  for (const field of ["leaderId", "leaseId", "authorityId", "witnessId", "witnessCheckpointId"]) {
    requiredText(evidence[field], field, 300);
  }
  for (const field of ["leadershipEpoch", "restoreEpoch", "fencingGeneration"]) {
    if (!Number.isSafeInteger(evidence[field]) || evidence[field] < 1) {
      fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must be a positive safe integer.");
    }
  }
  for (const field of ["authorityProofDigest", "witnessProofDigest"]) {
    if (typeof evidence[field] !== "string" || !/^[a-f0-9]{64}$/.test(evidence[field])) {
      fail("POSTGRES_TOPOLOGY_EVIDENCE_INVALID", field + " must be a lowercase SHA-256 digest.");
    }
  }

  const issuedAt = timestamp(evidence.issuedAt, "issuedAt");
  const expiresAt = timestamp(evidence.expiresAt, "expiresAt");
  if (now && typeof now === "object" && nodeTypes.isProxy(now)) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID", "now cannot be a Proxy object.", 503);
  }
  let nowMs = Number.NaN;
  if (typeof now === "string") nowMs = timestamp(now, "now");
  else if (now && typeof now === "object") {
    try { nowMs = Date.prototype.getTime.call(now); }
    catch { fail("POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID", "now must be a valid Date or explicit-timezone timestamp.", 503); }
  }
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 ||
      !Number.isSafeInteger(allowedClockSkewMs) || allowedClockSkewMs < 0) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID", "Valid time and freshness settings are required.", 503);
  }
  if (issuedAt > nowMs + allowedClockSkewMs || expiresAt <= nowMs ||
      expiresAt <= issuedAt || nowMs - issuedAt > maxAgeMs ||
      expiresAt - issuedAt > maxAgeMs) {
    fail("POSTGRES_TOPOLOGY_EVIDENCE_STALE", "The topology evidence is expired, stale or not yet valid.");
  }

  return Object.freeze({
    version: evidence.version,
    decisionNonce,
    ...scope,
    leaderId: evidence.leaderId,
    leaseId: evidence.leaseId,
    leadershipEpoch: evidence.leadershipEpoch,
    restoreEpoch: evidence.restoreEpoch,
    fencingGeneration: evidence.fencingGeneration,
    authorityId: evidence.authorityId,
    witnessId: evidence.witnessId,
    witnessCheckpointId: evidence.witnessCheckpointId,
    issuedAt: new Date(issuedAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
    authorityProofDigest: evidence.authorityProofDigest,
    witnessProofDigest: evidence.witnessProofDigest
  });
}
