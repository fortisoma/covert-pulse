import test from "node:test";
import assert from "node:assert/strict";
import {
  createMetricLifecycleCommandEnvelope,
  resolveMetricLifecycleCommandReceipt,
  resolveMetricLifecycleCommitOutcome
} from "./moat-lifecycle-command.mjs";

const base = () => ({
  tenantId: "tenant-1",
  commandType: "review_decide",
  idempotencyKey: "cmd_01JGF9V8M7Q2K4T6P8R0",
  actorUserId: "reviewer-2",
  payload: { proposalId: "proposal-1", decision: "approve", rationale: "Evidence reviewed." }
});

function receipt(command, overrides = {}) {
  return {
    tenantId: command.tenantId,
    commandType: command.commandType,
    idempotencyKey: command.idempotencyKey,
    requestDigest: command.requestDigest,
    eventId: "event-1",
    sequence: 2,
    recordedAt: "2026-12-27T13:00:00.000Z",
    ...overrides
  };
}

test("creates a deterministic envelope independent of object key order", () => {
  const first = createMetricLifecycleCommandEnvelope(base());
  const second = createMetricLifecycleCommandEnvelope({
    ...base(),
    payload: { rationale: "Evidence reviewed.", decision: "approve", proposalId: "proposal-1" }
  });
  assert.equal(first.requestDigest, second.requestDigest);
  assert.equal(first.idempotencyKey, second.idempotencyKey);
});

test("binds the request digest to tenant, actor, command type and payload", () => {
  const original = createMetricLifecycleCommandEnvelope(base());
  for (const change of [
    { tenantId: "tenant-2" },
    { actorUserId: "reviewer-3" },
    { commandType: "policy_revoke" },
    { payload: { proposalId: "proposal-1", decision: "reject", rationale: "Evidence reviewed." } }
  ]) {
    assert.notEqual(
      createMetricLifecycleCommandEnvelope({ ...base(), ...change }).requestDigest,
      original.requestDigest
    );
  }
});

test("normalises Unicode strings and rejects unsupported payload values", () => {
  const composed = createMetricLifecycleCommandEnvelope({ ...base(), payload: { label: "\u00e9" } });
  const decomposed = createMetricLifecycleCommandEnvelope({ ...base(), payload: { label: "e\u0301" } });
  assert.equal(composed.requestDigest, decomposed.requestDigest);
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), payload: { value: undefined } }), {
    code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID"
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), payload: { value: Number.NaN } }), {
    code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID"
  });
});

test("rejects malformed command types and weak idempotency keys", () => {
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), commandType: "activate_policy" }), {
    code: "MOAT_LIFECYCLE_COMMAND_TYPE_INVALID"
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), idempotencyKey: "short" }), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), idempotencyKey: "contains spaces in key" }), {
    code: "MOAT_LIFECYCLE_COMMAND_KEY_INVALID"
  });
});

test("returns absent when no durable receipt exists", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  assert.deepEqual(resolveMetricLifecycleCommandReceipt({ command }), { outcome: "absent" });
});

test("replays the original event for the same key and exact request digest", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  const result = resolveMetricLifecycleCommandReceipt({ command, receipt: receipt(command) });
  assert.equal(result.outcome, "replay");
  assert.deepEqual(result.result, {
    eventId: "event-1", sequence: 2, recordedAt: "2026-12-27T13:00:00.000Z"
  });
});

test("rejects idempotency-key reuse with a different request digest", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  const changed = createMetricLifecycleCommandEnvelope({
    ...base(), payload: { proposalId: "proposal-1", decision: "reject", rationale: "Changed request." }
  });
  assert.equal(resolveMetricLifecycleCommandReceipt({
    command: changed, receipt: receipt(command)
  }).outcome, "conflict");
});

test("does not accept a receipt from another tenant or idempotency key", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command, receipt: receipt(command, { tenantId: "tenant-2" })
  }), { code: "MOAT_LIFECYCLE_RECEIPT_SCOPE_MISMATCH" });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command, receipt: receipt(command, { idempotencyKey: "cmd_01JGF9V8M7Q2K4T6P8R1" })
  }), { code: "MOAT_LIFECYCLE_RECEIPT_SCOPE_MISMATCH" });
});

test("classifies uncertain commit outcomes without retrying under a new key", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  const replay = resolveMetricLifecycleCommandReceipt({ command, receipt: receipt(command) });
  assert.equal(resolveMetricLifecycleCommitOutcome({ receiptResolution: replay }).outcome, "committed");
  assert.equal(resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" }
  }).outcome, "unknown_do_not_retry_with_new_key");
  // Absence remains indeterminate; the resolver accepts no caller authority hint.
  assert.equal(resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" }
  }).outcome, "unknown_do_not_retry_with_new_key");
  assert.equal(resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "conflict" }
  }).outcome, "idempotency_conflict");
});


test("revalidates the complete envelope instead of trusting a caller-supplied digest", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command: { ...command, requestDigest: "a".repeat(64) }
  }), { code: "MOAT_LIFECYCLE_COMMAND_DIGEST_INVALID" });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command: { ...command, canonicalPayload: { ...command.canonicalPayload, decision: "reject" } }
  }), { code: "MOAT_LIFECYCLE_COMMAND_DIGEST_INVALID" });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command: { ...command, unexpected: true }
  }), { code: "MOAT_LIFECYCLE_COMMAND_INVALID" });
});

test("deep-freezes nested canonical payloads against post-digest mutation", () => {
  const command = createMetricLifecycleCommandEnvelope({
    ...base(), payload: { nested: { decision: "approve" }, items: ["a", "b"] }
  });
  assert.equal(Object.isFrozen(command.canonicalPayload), true);
  assert.equal(Object.isFrozen(command.canonicalPayload.nested), true);
  assert.equal(Object.isFrozen(command.canonicalPayload.items), true);
  assert.throws(() => { command.canonicalPayload.nested.decision = "reject"; }, TypeError);
  assert.throws(() => { command.canonicalPayload.items.push("c"); }, TypeError);
});

test("canonicalises normalised object keys and safely preserves __proto__ as data", () => {
  const first = createMetricLifecycleCommandEnvelope({
    ...base(), payload: { "\u00e9": "accent", z: 1 }
  });
  const second = createMetricLifecycleCommandEnvelope({
    ...base(), payload: { z: 1, "e\u0301": "accent" }
  });
  assert.equal(first.requestDigest, second.requestDigest);
  const special = createMetricLifecycleCommandEnvelope({
    ...base(), payload: JSON.parse('{"__proto__":{"safe":true},"constructor":"data"}')
  });
  assert.equal(Object.hasOwn(special.canonicalPayload, "__proto__"), true);
  assert.deepEqual(JSON.parse(JSON.stringify(special.canonicalPayload)),
    JSON.parse('{"__proto__":{"safe":true},"constructor":"data"}'));
});

test("rejects sparse arrays and invalid receipt timestamps", () => {
  const sparse = [];
  sparse[1] = "value";
  assert.throws(() => createMetricLifecycleCommandEnvelope({ ...base(), payload: { sparse } }), {
    code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID"
  });
  const command = createMetricLifecycleCommandEnvelope(base());
  for (const recordedAt of [
    "2026-02-30T13:00:00Z",
    "2026-12-27T13:00:00+14:01",
    "2026-12-27T13:00:00"
  ]) {
    assert.throws(() => resolveMetricLifecycleCommandReceipt({
      command, receipt: receipt(command, { recordedAt })
    }), { code: "MOAT_LIFECYCLE_RECEIPT_INVALID" });
  }
});

test("validates replay result before classifying an uncertain commit as committed", () => {
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "replay" }
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" }, primaryReadAuthoritative: "yes"
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
});

test("rejects malformed or extended commit-resolution and replay-result objects", () => {
  const valid = {
    outcome: "replay",
    result: { eventId: "event-1", sequence: 2, recordedAt: "2026-12-27T13:00:00Z" }
  };
  for (const receiptResolution of [
    { ...valid, unexpected: true },
    { outcome: "absent", result: valid.result },
    { outcome: "replay", result: { ...valid.result, unexpected: true } }
  ]) {
    assert.throws(() => resolveMetricLifecycleCommitOutcome({ receiptResolution }), {
      code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID"
    });
  }
  const symbolResult = { ...valid.result, [Symbol("hidden")]: true };
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "replay", result: symbolResult }
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
  const hiddenResult = { ...valid.result };
  Object.defineProperty(hiddenResult, "hidden", { value: true, enumerable: false });
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "replay", result: hiddenResult }
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" }, primaryReadAuthoritative: "yes"
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
});


test("rejects symbol and non-enumerable fields on command envelopes and receipts", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  const symbolEnvelope = { ...command, [Symbol("hidden")]: true };
  assert.throws(() => resolveMetricLifecycleCommandReceipt({ command: symbolEnvelope }), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  const hiddenEnvelope = { ...command };
  Object.defineProperty(hiddenEnvelope, "hidden", { value: true, enumerable: false });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({ command: hiddenEnvelope }), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  const symbolReceipt = { ...receipt(command), [Symbol("hidden")]: true };
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command, receipt: symbolReceipt
  }), { code: "MOAT_LIFECYCLE_RECEIPT_INVALID" });
  const hiddenReceipt = { ...receipt(command) };
  Object.defineProperty(hiddenReceipt, "hidden", { value: true, enumerable: false });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command, receipt: hiddenReceipt
  }), { code: "MOAT_LIFECYCLE_RECEIPT_INVALID" });
});

test("accepts valid early-year ISO calendar dates without JavaScript year remapping", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  const result = resolveMetricLifecycleCommandReceipt({
    command, receipt: receipt(command, { recordedAt: "0001-01-01T00:00:00Z" })
  });
  assert.equal(result.result.recordedAt, "0001-01-01T00:00:00.000Z");
});

test("rejects Proxy-backed inputs and nested payload values without invoking traps", () => {
  let trapCalled = false;
  const proxyInput = new Proxy(base(), {
    ownKeys() {
      trapCalled = true;
      return Reflect.ownKeys(base());
    },
    get() {
      trapCalled = true;
      return "tenant-1";
    }
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope(proxyInput), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  assert.equal(trapCalled, false);

  const proxyPayload = new Proxy({ decision: "approve" }, {
    ownKeys() {
      trapCalled = true;
      return ["decision"];
    }
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope({
    ...base(), payload: { nested: proxyPayload }
  }), { code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID" });
  assert.equal(trapCalled, false);

  const command = createMetricLifecycleCommandEnvelope(base());
  const proxyOptions = new Proxy({ command }, {
    get() {
      trapCalled = true;
      return command;
    }
  });
  assert.throws(() => resolveMetricLifecycleCommandReceipt(proxyOptions), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  assert.equal(trapCalled, false);
});

test("rejects accessor-backed factory and receipt-resolver inputs before reading them", () => {
  let factoryGetterCalled = false;
  const factoryInput = { ...base() };
  Object.defineProperty(factoryInput, "tenantId", {
    enumerable: true,
    get() {
      factoryGetterCalled = true;
      return "tenant-1";
    }
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope(factoryInput), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  assert.equal(factoryGetterCalled, false);

  const command = createMetricLifecycleCommandEnvelope(base());
  let receiptGetterCalled = false;
  const resolverInput = { command };
  Object.defineProperty(resolverInput, "receipt", {
    enumerable: true,
    get() {
      receiptGetterCalled = true;
      return null;
    }
  });
  assert.throws(() => resolveMetricLifecycleCommandReceipt(resolverInput), {
    code: "MOAT_LIFECYCLE_COMMAND_INVALID"
  });
  assert.equal(receiptGetterCalled, false);
});

test("rejects enumerable getters on command envelopes without invoking them", () => {
  const command = createMetricLifecycleCommandEnvelope(base());
  let getterCalled = false;
  const accessorEnvelope = { ...command };
  Object.defineProperty(accessorEnvelope, "canonicalPayload", {
    enumerable: true,
    get() {
      getterCalled = true;
      return command.canonicalPayload;
    }
  });
  assert.throws(() => resolveMetricLifecycleCommandReceipt({
    command: accessorEnvelope
  }), { code: "MOAT_LIFECYCLE_COMMAND_INVALID" });
  assert.equal(getterCalled, false);
});

test("rejects enumerable getters in object and array payloads without invoking them", () => {
  let objectGetterCalled = false;
  const objectPayload = {};
  Object.defineProperty(objectPayload, "decision", {
    enumerable: true,
    get() {
      objectGetterCalled = true;
      return "approve";
    }
  });
  assert.throws(() => createMetricLifecycleCommandEnvelope({
    ...base(),
    payload: objectPayload
  }), { code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID" });
  assert.equal(objectGetterCalled, false);

  let arrayGetterCalled = false;
  const arrayPayload = [];
  Object.defineProperty(arrayPayload, "0", {
    enumerable: true,
    configurable: true,
    get() {
      arrayGetterCalled = true;
      return "item";
    }
  });
  arrayPayload.length = 1;
  assert.throws(() => createMetricLifecycleCommandEnvelope({
    ...base(),
    payload: { items: arrayPayload }
  }), { code: "MOAT_LIFECYCLE_COMMAND_PAYLOAD_INVALID" });
  assert.equal(arrayGetterCalled, false);
});

test("rejects accessor-backed commit resolution options and outcomes without invoking getters", () => {
  let optionGetterCalled = false;
  const options = {};
  Object.defineProperty(options, "receiptResolution", {
    enumerable: true,
    get() {
      optionGetterCalled = true;
      return { outcome: "absent" };
    }
  });
  assert.throws(() => resolveMetricLifecycleCommitOutcome(options), {
    code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID"
  });
  assert.equal(optionGetterCalled, false);

  let outcomeGetterCalled = false;
  const receiptResolution = {};
  Object.defineProperty(receiptResolution, "outcome", {
    enumerable: true,
    get() {
      outcomeGetterCalled = true;
      return "absent";
    }
  });
  assert.throws(() => resolveMetricLifecycleCommitOutcome({ receiptResolution }), {
    code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID"
  });
  assert.equal(outcomeGetterCalled, false);
});

test("rejects Proxy-backed receipt resolutions before descriptor inspection", () => {
  let trapCalled = false;
  const receiptResolution = new Proxy({ outcome: "absent" }, {
    getOwnPropertyDescriptor() {
      trapCalled = true;
      return { configurable: true, enumerable: true, value: "absent", writable: true };
    }
  });
  assert.throws(() => resolveMetricLifecycleCommitOutcome({ receiptResolution }), {
    code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID"
  });
  assert.equal(trapCalled, false);
});

test("rejects unknown commit resolver options instead of accepting authority hints", () => {
  assert.throws(() => resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" },
    primaryReadAuthoritative: true
  }), { code: "MOAT_LIFECYCLE_COMMIT_RESOLUTION_INVALID" });
});

