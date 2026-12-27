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
    receiptResolution: { outcome: "absent" }, primaryReadAuthoritative: true
  }).outcome, "retry_same_key");
  assert.equal(resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "absent" }, primaryReadAuthoritative: false
  }).outcome, "unknown_do_not_retry_with_new_key");
  assert.equal(resolveMetricLifecycleCommitOutcome({
    receiptResolution: { outcome: "conflict" }
  }).outcome, "idempotency_conflict");
});
