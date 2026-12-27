import { createHash } from "node:crypto";
import { DomainError } from "./enquiries.mjs";

const COMMAND_TYPES = new Set(["proposal_submit", "review_decide", "policy_revoke"]);
const RECEIPT_KEYS = [
  "tenantId", "commandType", "idempotencyKey", "requestDigest",
  "eventId", "sequence", "recordedAt"
];

function fail(code, message) {
  throw new DomainError(code, message, 400);
}

function requiredText(value, field, min = 1, max = 160) {
  if (typeof value !== "string" || value.trim().length < min || value.trim().length > max) {
    fail("MOAT_LIFECYCLE_COMMAND_INVALID", field + " must contain " + min + " to " + max + " characters.");
  }
  return value.trim();
}

function canonicalValue(value, depth = 0) {
  if (depth > 12) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "The command payload exceeds the supported nesting depth.");
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return value.normalize("NFC");
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payload numbers must be finite and cannot use negative zero.");
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(item => canonicalValue(item, depth + 1));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads must contain only JSON-compatible values.");
  }
  const output = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] === undefined) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads cannot contain undefined values.");
    }
    const normalisedKey = key.normalize("NFC");
    if (Object.hasOwn(output, normalisedKey)) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payload keys must remain unique after Unicode normalisation.");
    }
    output[normalisedKey] = canonicalValue(value[key], depth + 1);
  }
  return output;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Creates a deterministic command identity from a server-normalised command.
 * Authentication, authority checks and durable idempotency are separate
 * boundaries; this helper does not perform them.
 */
export function createMetricLifecycleCommandEnvelope({
  tenantId, commandType, idempotencyKey, actorUserId, payload
} = {}) {
  const tenant = requiredText(tenantId, "tenantId", 1, 128);
  const type = requiredText(commandType, "commandType", 1, 40);
  if (!COMMAND_TYPES.has(type)) {
    fail("MOAT_LIFECYCLE_COMMAND_TYPE_INVALID", "The lifecycle command type is not supported.");
  }
  const key = requiredText(idempotencyKey, "idempotencyKey", 16, 128);
  if (!/^[A-Za-z0-9._~-]+$/.test(key)) {
    fail("MOAT_LIFECYCLE_COMMAND_KEY_INVALID", "The idempotency key must use URL-safe opaque characters.");
  }
  const actor = requiredText(actorUserId, "actorUserId", 1, 128);
  const canonicalPayload = canonicalValue(payload);
  const serialised = JSON.stringify(canonicalPayload);
  if (Buffer.byteLength(serialised, "utf8") > 65536) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_TOO_LARGE", "The canonical command payload exceeds 64 KiB.");
  }
  const canonicalisationVersion = "metric-lifecycle-command/v1";
  const requestDigest = sha256(JSON.stringify({
    canonicalisationVersion,
    tenantId: tenant,
    commandType: type,
    actorUserId: actor,
    payload: canonicalPayload
  }));
  return Object.freeze({
    tenantId: tenant,
    commandType: type,
    idempotencyKey: key,
    actorUserId: actor,
    canonicalisationVersion,
    requestDigest,
    canonicalPayload
  });
}

/** Resolve an authoritative command receipt against the exact command. */
export function resolveMetricLifecycleCommandReceipt({ command, receipt = null } = {}) {
  if (!command || typeof command !== "object" ||
      !/^[a-f0-9]{64}$/.test(command.requestDigest ?? "") ||
      !COMMAND_TYPES.has(command.commandType)) {
    fail("MOAT_LIFECYCLE_COMMAND_INVALID", "A validated lifecycle command envelope is required.");
  }
  if (receipt === null) return Object.freeze({ outcome: "absent" });
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "A command receipt must be an object or null.");
  }
  const keys = Object.keys(receipt).sort();
  const expected = [...RECEIPT_KEYS].sort();
  if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "A command receipt must contain exactly the governed fields.");
  }
  const sameKey = receipt.tenantId === command.tenantId &&
    receipt.commandType === command.commandType &&
    receipt.idempotencyKey === command.idempotencyKey;
  if (!sameKey) {
    fail("MOAT_LIFECYCLE_RECEIPT_SCOPE_MISMATCH", "The command receipt does not match the tenant, command type and idempotency key.");
  }
  if (receipt.requestDigest !== command.requestDigest) {
    return Object.freeze({ outcome: "conflict" });
  }
  const eventId = requiredText(receipt.eventId, "receipt.eventId", 1, 128);
  const sequence = receipt.sequence;
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "The receipt sequence must be a positive safe integer.");
  }
  const recordedAt = requiredText(receipt.recordedAt, "receipt.recordedAt", 1, 40);
  if (!Number.isFinite(Date.parse(recordedAt)) || !/(Z|[+-]\d{2}:\d{2})$/.test(recordedAt)) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "The receipt timestamp must include an explicit timezone.");
  }
  return Object.freeze({
    outcome: "replay",
    result: Object.freeze({ eventId, sequence, recordedAt })
  });
}

/**
 * Classifies an uncertain COMMIT result. Only an authoritative primary read
 * may prove absence; an unavailable or replica-backed lookup stays unknown.
 */
export function resolveMetricLifecycleCommitOutcome({ receiptResolution, primaryReadAuthoritative = false } = {}) {
  if (!receiptResolution || typeof receiptResolution !== "object" ||
      !["replay", "conflict", "absent"].includes(receiptResolution.outcome)) {
    fail("MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "A valid command receipt resolution is required.");
  }
  if (receiptResolution.outcome === "replay") {
    return Object.freeze({ outcome: "committed", result: receiptResolution.result });
  }
  if (receiptResolution.outcome === "conflict") {
    return Object.freeze({ outcome: "idempotency_conflict" });
  }
  if (primaryReadAuthoritative === true) {
    return Object.freeze({ outcome: "retry_same_key" });
  }
  return Object.freeze({ outcome: "unknown_do_not_retry_with_new_key" });
}
