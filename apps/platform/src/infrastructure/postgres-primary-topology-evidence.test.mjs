import test from "node:test";
import assert from "node:assert/strict";
import { validatePostgresPrimaryTopologyEvidence } from "./postgres-primary-topology-evidence.mjs";

const NOW = "2026-12-27T14:00:00.000Z";
const EXPECTED = Object.freeze({
  clusterId: "cluster-01",
  databaseName: "covert_pulse",
  instanceId: "pg-primary-01",
  decisionNonce: "n".repeat(43)
});

function evidence(overrides = {}) {
  return {
    version: "postgres-primary-topology/v1",
    decisionNonce: EXPECTED.decisionNonce,
    clusterId: EXPECTED.clusterId,
    databaseName: EXPECTED.databaseName,
    instanceId: EXPECTED.instanceId,
    leaderId: "leader-01",
    leaseId: "lease-2026-12-27-01",
    leadershipEpoch: 42,
    restoreEpoch: 7,
    fencingGeneration: 18,
    authorityId: "topology-authority-01",
    witnessId: "independent-witness-01",
    witnessCheckpointId: "checkpoint-000042",
    issuedAt: "2026-12-27T13:59:59.000Z",
    expiresAt: "2026-12-27T14:00:05.000Z",
    authorityProofDigest: "a".repeat(64),
    witnessProofDigest: "b".repeat(64),
    ...overrides
  };
}

test("validates and normalises fresh topology evidence bound to the exact connected scope and nonce", () => {
  const result = validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(),
    expected: EXPECTED,
    now: NOW
  });
  assert.equal(result.clusterId, EXPECTED.clusterId);
  assert.equal(result.instanceId, EXPECTED.instanceId);
  assert.equal(result.leadershipEpoch, 42);
  assert.equal(result.restoreEpoch, 7);
  assert.equal(result.fencingGeneration, 18);
  assert.equal(result.issuedAt, "2026-12-27T13:59:59.000Z");
  assert.ok(Object.isFrozen(result));
});

test("rejects evidence from a different cluster, database or connected instance", () => {
  for (const [field, value] of [
    ["clusterId", "cluster-other"],
    ["databaseName", "other_database"],
    ["instanceId", "pg-standby-02"]
  ]) {
    assert.throws(() => validatePostgresPrimaryTopologyEvidence({
      evidence: evidence(),
      expected: { ...EXPECTED, [field]: value },
      now: NOW
    }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_SCOPE_MISMATCH");
  }
});

test("rejects a replayed or mismatched decision nonce", () => {
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence({ decisionNonce: "x".repeat(43) }),
    expected: EXPECTED,
    now: NOW
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_NONCE_MISMATCH");
});

test("rejects expired, stale and future-issued evidence", () => {
  for (const override of [
    { expiresAt: "2026-12-27T13:59:59.000Z" },
    { issuedAt: "2026-12-27T13:59:00.000Z" },
    { issuedAt: "2026-12-27T14:00:10.000Z" }
  ]) {
    assert.throws(() => validatePostgresPrimaryTopologyEvidence({
      evidence: evidence(override),
      expected: EXPECTED,
      now: NOW
    }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_STALE");
  }
});

test("rejects invalid epochs, missing proof digests and extra properties", () => {
  for (const override of [
    { leadershipEpoch: 0 },
    { restoreEpoch: -1 },
    { fencingGeneration: Number.MAX_SAFE_INTEGER + 1 },
    { authorityProofDigest: "A".repeat(64) },
    { witnessProofDigest: undefined },
    { unreviewedAuthorityClaim: true }
  ]) {
    assert.throws(() => validatePostgresPrimaryTopologyEvidence({
      evidence: evidence(override),
      expected: EXPECTED,
      now: NOW
    }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  }
});

test("rejects malformed timestamps, weak nonces and unsupported versions", () => {
  for (const override of [
    { issuedAt: "2026-02-30T13:59:59Z" },
    { decisionNonce: "short" },
    { version: "postgres-primary-topology/v2" }
  ]) {
    assert.throws(() => validatePostgresPrimaryTopologyEvidence({
      evidence: evidence(override),
      expected: EXPECTED,
      now: NOW
    }));
  }
});

test("requires exact evidence and expected-scope object shapes and rejects accessors", () => {
  const withSymbol = evidence();
  withSymbol[Symbol("hidden")] = true;
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: withSymbol,
    expected: EXPECTED,
    now: NOW
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  let getterCalled = false;
  const withGetter = evidence();
  Object.defineProperty(withGetter, "clusterId", {
    enumerable: true,
    get() { getterCalled = true; return EXPECTED.clusterId; }
  });
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: withGetter,
    expected: EXPECTED,
    now: NOW
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  assert.equal(getterCalled, false);
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(),
    expected: { ...EXPECTED, untrusted: true },
    now: NOW
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
});

test("rejects Proxy objects before invoking their traps at every evidence boundary", () => {
  let trapCalled = false;
  const hostile = new Proxy({}, {
    ownKeys() { trapCalled = true; throw new Error("ownKeys trap invoked"); },
    getOwnPropertyDescriptor() { trapCalled = true; throw new Error("descriptor trap invoked"); },
    getPrototypeOf() { trapCalled = true; throw new Error("prototype trap invoked"); }
  });
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({ evidence: hostile, expected: EXPECTED, now: NOW }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({ evidence: evidence(), expected: hostile, now: NOW }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  assert.throws(() => validatePostgresPrimaryTopologyEvidence(hostile), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  assert.equal(trapCalled, false);
});

test("does not traverse hostile prototype chains when validating the clock", () => {
  let trapCalled = false;
  const hostilePrototype = new Proxy({}, {
    getPrototypeOf() { trapCalled = true; throw new Error("prototype trap invoked"); }
  });
  const hostileClock = Object.setPrototypeOf({}, hostilePrototype);
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(), expected: EXPECTED, now: hostileClock
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID");
  assert.equal(trapCalled, false);
});
test("rejects accessor-backed validation options without invoking getters", () => {
  let getterCalled = false;
  const options = { evidence: evidence(), expected: EXPECTED, now: NOW };
  Object.defineProperty(options, "maxAgeMs", { enumerable: true, get() { getterCalled = true; return 10_000; } });
  assert.throws(() => validatePostgresPrimaryTopologyEvidence(options), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_INVALID");
  assert.equal(getterCalled, false);
});
test("does not accept invalid clocks or freshness settings", () => {
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(), expected: EXPECTED, now: new Date(Number.NaN)
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID");
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(), expected: EXPECTED, now: NOW, maxAgeMs: 0
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID");
  assert.throws(() => validatePostgresPrimaryTopologyEvidence({
    evidence: evidence(), expected: EXPECTED, now: 0
  }), error => error.code === "POSTGRES_TOPOLOGY_EVIDENCE_CLOCK_INVALID");
});
