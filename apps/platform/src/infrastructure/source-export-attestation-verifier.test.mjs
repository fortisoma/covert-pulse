import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";
import { calculateSourceSelectionContractDigest } from "../domain/moat-source-selection.mjs";
import {
  calculateSourceRecordIdsDigest,
  serializeSourceExportAttestationPayload,
  createSourceExportAttestationVerifier
} from "./source-export-attestation-verifier.mjs";

const tenantId = "11111111-1111-4111-8111-111111111111";
const userId = "22222222-2222-4222-8222-222222222222";
const scope = {
  tenantId, sourceSystem: "crm", metricId: "lead-response",
  calculationVersion: "1.0.0", periodStart: "2026-12-01T00:00:00.000Z",
  periodEnd: "2026-12-27T00:00:00.000Z"
};
const selectionContract = {
  contractId: "crm-lead-response-population", version: "1.0.0", sourceSystem: "crm",
  metricId: "lead-response",
  timezone: "Europe/London",
  fields: { recordId: "id", timestamp: "createdAt", status: "status", deletedAt: "deletedAt", mergedInto: "mergedInto" },
  intervalBoundary: "[start,end)", deletedRecordPolicy: "exclude", mergedRecordPolicy: "exclude",
  duplicateRecordPolicy: "reject", includedStatuses: ["new", "qualified"], excludedStatuses: ["test", "spam"]
};
const facts = [
  { recordId: "record-1", eligible: true, evidenceRef: "evidence://crm/export" },
  { recordId: "record-2", eligible: false, evidenceRef: "evidence://crm/export" }
];
const manifestBase = {
  ...scope, snapshotId: "export-2026-12-27", selectionVersion: selectionContract.version,
  sourceRecordIdsDigest: calculateSourceRecordIdsDigest(facts.map(item => item.recordId)),
  selectionContractDigest: calculateSourceSelectionContractDigest(selectionContract),
  extractedAt: "2026-12-27T08:30:00Z", expectedRecordCount: 2,
  evidenceRef: "evidence://crm/export",
  includedRecordIds: ["record-1"],
  excludedRecords: [{ recordId: "record-2", reason: "Outside the approved population." }],
  pagination: { complete: true, pageCount: 3, terminalCursor: "cursor-final", pageChainDigest: "c".repeat(64) },
  integrity: { algorithm: "sha256", digest: "a".repeat(64) }
};
const now = new Date("2026-12-27T09:00:00Z");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });

async function principal() {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { verify: async () => ({
      issuer: "https://identity.example", subject: "subject-1",
      expiresAt: Date.parse("2027-01-01T00:00:00Z")
    }) },
    membershipDirectory: { resolveActiveMembership: async () => ({ userId, tenantId, role: "tenant_owner" }) },
    clock: () => now.getTime()
  });
  return resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId });
}

function signedManifest(overrides = {}) {
  const attestation = {
    algorithm: "Ed25519", keyId: "crm-export-key-2026-01",
    attestationId: "attestation-2026-12-27-001",
    issuedAt: "2026-12-27T08:55:00Z", expiresAt: "2026-12-27T09:15:00Z"
  };
  const manifest = { ...manifestBase, ...overrides, sourceAttestation: attestation };
  const signature = sign(null, Buffer.from(serializeSourceExportAttestationPayload({
    manifest, scope, attestation
  })), privateKey).toString("base64url");
  return { ...manifest, sourceAttestation: { ...attestation, signature } };
}

function verifier({ key = {}, replay = {}, clock = () => now, ...options } = {}) {
  const trustedKeyRegistry = {
    getTrustedKey: async () => ({
      keyId: "crm-export-key-2026-01", sourceSystem: "crm",
      tenantId, status: "active", publicKeyPem,
      notBefore: "2026-12-01T00:00:00Z", notAfter: "2027-01-01T00:00:00Z",
      ...key
    })
  };
  const replayRegistry = {
    claimAttestation: async () => ({ accepted: true, claimId: "durable-claim-001" }),
    ...replay
  };
  return createSourceExportAttestationVerifier({
    trustedKeyRegistry, replayRegistry, verifierId: "cp-source-attestation-verifier",
    clock, ...options
  });
}

test("verifies a source-native Ed25519 signature bound to tenant, metric, snapshot, ledger and pagination", async () => {
  const trustedPrincipal = await principal();
  let claim;
  const check = verifier({
    replay: { claimAttestation: async input => { claim = input; return { accepted: true, claimId: "durable-claim-001" }; } }
  });
  const result = await check.verifyCoverage({
    principal: trustedPrincipal, manifest: signedManifest(), facts, scope
  });
  assert.equal(result.outcome, "verified");
  assert.equal(result.independentSourceControlVerified, true);
  assert.equal(result.verifierId, "cp-source-attestation-verifier");
  assert.equal(result.verificationId, "attestation-2026-12-27-001");
  assert.equal(result.expectedRecordCount, 2);
  assert.equal(result.includedRecordCount, 1);
  assert.equal(result.excludedRecordCount, 1);
  assert.equal(result.paginationComplete, true);
  assert.equal(result.pageChainDigest, manifestBase.pagination.pageChainDigest);
  assert.equal(result.selectionContractDigest, manifestBase.selectionContractDigest);
  assert.equal(claim.snapshotId, manifestBase.snapshotId);
  assert.equal(claim.tenantId, tenantId);
  assert.match(claim.scopeDigest, /^[a-f0-9]{64}$/);
});

test("rejects caller-supplied principals outside the tenant authentication boundary", async () => {
  await assert.rejects(() => verifier().verifyCoverage({
    principal: { tenantId, userId }, manifest: signedManifest(), facts, scope
  }), { code: "AUTHENTICATION_REQUIRED" });
});

test("rejects tampering with signed snapshot, scope, digest, record ledger or pagination", async () => {
  const trustedPrincipal = await principal();
  const original = signedManifest();
  for (const altered of [
    { snapshotId: "other-snapshot" },
    { metricId: "other-metric" },
    { integrity: { algorithm: "sha256", digest: "b".repeat(64) } },
    { sourceRecordIdsDigest: "b".repeat(64) },
    { selectionContractDigest: "c".repeat(64) },
    { pagination: { complete: false, pageCount: 3, terminalCursor: null, pageChainDigest: "d".repeat(64) } },
    { pagination: { ...original.pagination, pageChainDigest: "e".repeat(64) } },
    { sourceAttestation: { ...original.sourceAttestation, attestationId: "attacker-replay-id" } }
  ]) {
    const changed = { ...original, ...altered, sourceAttestation: altered.sourceAttestation ?? original.sourceAttestation };
    await assert.rejects(() => verifier().verifyCoverage({
      principal: trustedPrincipal, manifest: changed, facts, scope
    }), { code: "SOURCE_ATTESTATION_SIGNATURE_INVALID" });
  }
});

test("rejects a returned record set that differs from the signed source export", async () => {
  const trustedPrincipal = await principal();
  await assert.rejects(() => verifier().verifyCoverage({
    principal: trustedPrincipal, manifest: signedManifest(),
    facts: [{ ...facts[0], recordId: "record-3" }, facts[1]], scope
  }), { code: "SOURCE_ATTESTATION_RECORD_SET_MISMATCH" });
});

test("keeps source-export authenticity separate from the platform inclusion/exclusion ledger", async () => {
  const trustedPrincipal = await principal();
  const manifest = signedManifest({ includedRecordIds: ["record-2"] });
  const result = await verifier().verifyCoverage({ principal: trustedPrincipal, manifest, facts, scope });
  assert.equal(result.outcome, "verified");
  assert.equal(result.expectedRecordCount, facts.length);
});

test("rejects a validly signed export whose declared metric scope differs from the request", async () => {
  const trustedPrincipal = await principal();
  await assert.rejects(() => verifier().verifyCoverage({
    principal: trustedPrincipal, manifest: signedManifest({ metricId: "different-metric" }), facts, scope
  }), { code: "SOURCE_ATTESTATION_SCOPE_MISMATCH" });
});

test("rejects untrusted, revoked or out-of-scope signing keys", async () => {
  const trustedPrincipal = await principal();
  const manifest = signedManifest();
  await assert.rejects(() => verifier({ key: { status: "revoked" } }).verifyCoverage({
    principal: trustedPrincipal, manifest, facts, scope
  }), { code: "SOURCE_ATTESTATION_KEY_UNTRUSTED" });
  await assert.rejects(() => verifier({ key: { tenantId: "33333333-3333-4333-8333-333333333333" } }).verifyCoverage({
    principal: trustedPrincipal, manifest, facts, scope
  }), { code: "SOURCE_ATTESTATION_KEY_UNTRUSTED" });
  await assert.rejects(() => verifier({ key: { notAfter: "2026-12-27T08:00:00Z" } }).verifyCoverage({
    principal: trustedPrincipal, manifest, facts, scope
  }), { code: "SOURCE_ATTESTATION_KEY_INVALID" });
});

test("rejects stale, expired and future-issued attestations", async () => {
  const trustedPrincipal = await principal();
  const stale = signedManifest({
    sourceAttestation: undefined
  });
  stale.sourceAttestation = signedManifest().sourceAttestation;
  stale.sourceAttestation.issuedAt = "2026-12-26T08:00:00Z";
  stale.sourceAttestation.expiresAt = "2026-12-28T08:00:00Z";
  await assert.rejects(() => verifier({ maxAttestationAgeMs: 60 * 60 * 1000 }).verifyCoverage({
    principal: trustedPrincipal, manifest: stale, facts, scope
  }), { code: "SOURCE_ATTESTATION_EXPIRED" });
  const expired = signedManifest();
  expired.sourceAttestation.expiresAt = "2026-12-27T08:59:00Z";
  await assert.rejects(() => verifier().verifyCoverage({
    principal: trustedPrincipal, manifest: expired, facts, scope
  }), { code: "SOURCE_ATTESTATION_EXPIRED" });
});

test("fails closed when durable replay state is unavailable or rejects the claim", async () => {
  const trustedPrincipal = await principal();
  const manifest = signedManifest();
  await assert.rejects(() => verifier({
    replay: { claimAttestation: async () => { throw new Error("offline"); } }
  }).verifyCoverage({ principal: trustedPrincipal, manifest, facts, scope }), {
    code: "SOURCE_ATTESTATION_REPLAY_STATE_UNAVAILABLE"
  });
  await assert.rejects(() => verifier({
    replay: { claimAttestation: async () => ({ accepted: false }) }
  }).verifyCoverage({ principal: trustedPrincipal, manifest, facts, scope }), {
    code: "SOURCE_ATTESTATION_REPLAY_REJECTED"
  });
});

test("fails closed when trusted key registry is unavailable", async () => {
  const trustedPrincipal = await principal();
  const check = createSourceExportAttestationVerifier({
    trustedKeyRegistry: { getTrustedKey: async () => { throw new Error("offline"); } },
    replayRegistry: { claimAttestation: async () => ({ accepted: true, claimId: "claim" }) },
    verifierId: "cp-source-attestation-verifier", clock: () => now
  });
  await assert.rejects(() => check.verifyCoverage({
    principal: trustedPrincipal, manifest: signedManifest(), facts, scope
  }), { code: "SOURCE_ATTESTATION_TRUST_UNAVAILABLE" });
});
