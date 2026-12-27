import { createHash } from "node:crypto";
import { types as nodeTypes } from "node:util";
import { DomainError } from "./enquiries.mjs";

const COMMAND_TYPES = new Set(["proposal_submit", "review_decide", "policy_revoke"]);
const CANONICALISATION_VERSION = "metric-lifecycle-command/v1";
const ENVELOPE_KEYS = [
  "tenantId", "commandType", "idempotencyKey", "actorUserId",
  "canonicalisationVersion", "requestDigest", "canonicalPayload"
];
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

function exactKeysOneOf(value, expectedSets, code, field) {
  if (value && typeof value === "object" && nodeTypes.isProxy(value)) {
    fail(code, field + " cannot be a Proxy object.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail(code, field + " must be a plain object.");
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => {
    if (typeof key !== "string") return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return !descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value");
  })) {
    fail(code, field + " cannot contain symbols, accessors or non-enumerable properties.");
  }
  const actual = [...ownKeys].sort();
  const matches = expectedSets.some(expected => {
    const wanted = [...expected].sort();
    return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
  });
  if (!matches) fail(code, field + " must contain exactly the governed fields.");
}

function exactKeys(value, expected, code, field) {
  exactKeysOneOf(value, [expected], code, field);
}

function canonicalValue(value, depth = 0) {
  if (value && typeof value === "object" && nodeTypes.isProxy(value)) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads cannot contain Proxy objects.");
  }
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
  if (Array.isArray(value)) {
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some(key => typeof key === "symbol" ||
        (key !== "length" && (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= value.length)))) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command arrays cannot contain sparse entries or custom properties.");
    }
    const output = [];
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value")) {
        fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command arrays must contain enumerable data elements without accessors.");
      }
      output.push(canonicalValue(descriptor.value, depth + 1));
    }
    return output;
  }
  if (!value || typeof value !== "object" || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads must contain only JSON-compatible values.");
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some(key => typeof key !== "string")) {
    fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads cannot contain symbol properties.");
  }
  const entries = ownKeys.map(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value")) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads must contain enumerable data properties without accessors.");
    }
    return { key: key.normalize("NFC"), value: descriptor.value };
  }).sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
  const output = Object.create(null);
  for (const entry of entries) {
    if (entry.value === undefined) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payloads cannot contain undefined values.");
    }
    if (Object.hasOwn(output, entry.key)) {
      fail("MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID", "Command payload keys must remain unique after Unicode normalisation.");
    }
    output[entry.key] = canonicalValue(entry.value, depth + 1);
  }
  return output;
}

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function digestCommand({ tenantId, commandType, actorUserId, canonicalPayload }) {
  return sha256(JSON.stringify({
    canonicalisationVersion: CANONICALISATION_VERSION,
    tenantId,
    commandType,
    actorUserId,
    payload: canonicalPayload
  }));
}

function canonicalTimestamp(value, field) {
  const match = typeof value === "string"
    ? value.match(/^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:[.]([0-9]{1,3}))?(Z|[+-][0-9]{2}:[0-9]{2})$/)
    : null;
  if (!match) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", field + " must be an ISO 8601 timestamp with explicit timezone and millisecond-or-coarser precision.");
  }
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
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", field + " contains an invalid calendar date, clock time or UTC offset.");
  }
  return new Date(value).toISOString();
}

/**
 * Creates a deterministic command identity from a server-normalised command.
 * Authentication, authority checks and durable idempotency are separate
 * boundaries; this helper does not perform them.
 */
export function createMetricLifecycleCommandEnvelope(input = {}) {
  exactKeys(input, ["tenantId", "commandType", "idempotencyKey", "actorUserId", "payload"],
    "MOAT_LIFECYCLE_COMMAND_INVALID", "command input");
  const { tenantId, commandType, idempotencyKey, actorUserId, payload } = input;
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
  const requestDigest = digestCommand({
    tenantId: tenant, commandType: type, actorUserId: actor, canonicalPayload
  });
  return Object.freeze({
    tenantId: tenant,
    commandType: type,
    idempotencyKey: key,
    actorUserId: actor,
    canonicalisationVersion: CANONICALISATION_VERSION,
    requestDigest,
    canonicalPayload: freezeDeep(canonicalPayload)
  });
}

function revalidateEnvelope(command) {
  exactKeys(command, ENVELOPE_KEYS, "MOAT_LIFECYCLE_COMMAND_INVALID", "command envelope");
  if (command.canonicalisationVersion !== CANONICALISATION_VERSION) {
    fail("MOAT_LIFECYCLE_COMMAND_VERSION_UNSUPPORTED", "The lifecycle command canonicalisation version is unsupported.");
  }
  const rebuilt = createMetricLifecycleCommandEnvelope({
    tenantId: command.tenantId,
    commandType: command.commandType,
    idempotencyKey: command.idempotencyKey,
    actorUserId: command.actorUserId,
    payload: command.canonicalPayload
  });
  if (rebuilt.requestDigest !== command.requestDigest ||
      rebuilt.tenantId !== command.tenantId ||
      rebuilt.commandType !== command.commandType ||
      rebuilt.idempotencyKey !== command.idempotencyKey ||
      rebuilt.actorUserId !== command.actorUserId) {
    fail("MOAT_LIFECYCLE_COMMAND_DIGEST_INVALID", "The lifecycle command envelope does not match its canonical payload and scope.");
  }
  return rebuilt;
}

/** Validate a receipt returned by a trusted persistence adapter against a revalidated envelope. */
export function resolveMetricLifecycleCommandReceipt(options = {}) {
  exactKeysOneOf(options, [["command"], ["command", "receipt"]],
    "MOAT_LIFECYCLE_COMMAND_INVALID", "receipt resolution options");
  const command = options.command;
  const receipt = Object.hasOwn(options, "receipt") ? options.receipt : null;
  const verifiedCommand = revalidateEnvelope(command);
  if (receipt === null) return Object.freeze({ outcome: "absent" });
  exactKeys(receipt, RECEIPT_KEYS, "MOAT_LIFECYCLE_RECEIPT_INVALID", "command receipt");
  const sameKey = receipt.tenantId === verifiedCommand.tenantId &&
    receipt.commandType === verifiedCommand.commandType &&
    receipt.idempotencyKey === verifiedCommand.idempotencyKey;
  if (!sameKey) {
    fail("MOAT_LIFECYCLE_RECEIPT_SCOPE_MISMATCH", "The command receipt does not match the tenant, command type and idempotency key.");
  }
  if (typeof receipt.requestDigest !== "string" || !/^[a-f0-9]{64}$/.test(receipt.requestDigest)) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "The receipt request digest must be a lowercase SHA-256 digest.");
  }
  if (receipt.requestDigest !== verifiedCommand.requestDigest) {
    return Object.freeze({ outcome: "conflict" });
  }
  const eventId = requiredText(receipt.eventId, "receipt.eventId", 1, 128);
  const sequence = receipt.sequence;
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    fail("MOAT_LIFECYCLE_RECEIPT_INVALID", "The receipt sequence must be a positive safe integer.");
  }
  const recordedAt = canonicalTimestamp(receipt.recordedAt, "receipt.recordedAt");
  return Object.freeze({
    outcome: "replay",
    result: Object.freeze({ eventId, sequence, recordedAt })
  });
}

/**
 * Classifies a persistence adapter's receipt-resolution result after an
 * uncertain COMMIT. The caller must obtain that result from a trusted adapter;
 * this pure function does not authenticate the adapter or receipt. Receipt
 * absence always remains indeterminate until a provider-authenticated topology
 * capability is implemented; a caller-supplied boolean is not authority proof.
 */
export function resolveMetricLifecycleCommitOutcome(options = {}) {
  exactKeys(options, ["receiptResolution"],
    "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "commit resolution options");
  const receiptResolution = options.receiptResolution;
  if (receiptResolution && typeof receiptResolution === "object" && nodeTypes.isProxy(receiptResolution)) {
    fail("MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "Receipt resolution cannot be a Proxy object.");
  }
  if (!receiptResolution || typeof receiptResolution !== "object" || Array.isArray(receiptResolution)) {
    fail("MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "A valid command receipt resolution is required.");
  }
  const outcomeDescriptor = Object.getOwnPropertyDescriptor(receiptResolution, "outcome");
  if (!outcomeDescriptor || !Object.hasOwn(outcomeDescriptor, "value") ||
      !["replay", "conflict", "absent"].includes(outcomeDescriptor.value)) {
    fail("MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "A valid data-property receipt outcome is required.");
  }
  const outcome = outcomeDescriptor.value;
  exactKeys(
    receiptResolution,
    outcome === "replay" ? ["outcome", "result"] : ["outcome"],
    "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID",
    "receipt resolution"
  );
  if (outcome === "replay") {
    const result = receiptResolution.result;
    exactKeys(result, ["eventId", "sequence", "recordedAt"],
      "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "replay result");
    const eventId = requiredText(result.eventId, "result.eventId", 1, 128);
    const sequence = result.sequence;
    if (!Number.isSafeInteger(sequence) || sequence < 1) {
      fail("MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID", "A committed replay must include a positive event sequence.");
    }
    const recordedAt = canonicalTimestamp(result.recordedAt, "result.recordedAt");
    return Object.freeze({
      outcome: "committed",
      result: Object.freeze({ eventId, sequence, recordedAt })
    });
  }
  if (outcome === "conflict") {
    return Object.freeze({ outcome: "idempotency_conflict" });
  }
  return Object.freeze({ outcome: "unknown_do_not_retry_with_new_key" });
}
