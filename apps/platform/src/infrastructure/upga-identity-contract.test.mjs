import test from "node:test";
import assert from "node:assert/strict";
import {
  createUpgaIdentityContractGate,
  isVerifiedUpgaIdentityContext
} from "./upga-identity-contract.mjs";
import {
  createTenantPrincipalResolver,
  isVerifiedTenantPrincipal
} from "./tenant-principal.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";
const principalResolver = createTenantPrincipalResolver({
  sessionVerifier: { async verify() {
    return { issuer: "https://id.example.test", subject: "synthetic-subject", expiresAt: 10_000 };
  } },
  membershipDirectory: { async resolveActiveMembership() {
    return { tenantId, userId, role: "tenant_owner" };
  } },
  clock: () => 1_000
});

async function verifiedPrincipal() {
  return principalResolver.resolve({ sessionToken: "synthetic", requestedTenantId: tenantId });
}

function mapping(overrides = {}) {
  return {
    productTenantId: tenantId,
    productUserId: userId,
    mappingStatus: "active",
    tenantId: "upga-tenant:synthetic-a",
    ownerRef: "upga-owner:synthetic-a",
    principalRef: "upga-principal:synthetic-user",
    actorRef: "upga-actor:synthetic-human",
    authorityRef: "upga-authority:synthetic-reviewer",
    scopeRef: "upga-scope:synthetic-retention",
    actorKind: "human",
    mappingVersion: "synthetic-v1",
    membershipVersion: "membership-v1",
    authorityVersion: "authority-v1",
    provenanceRef: "synthetic-mapping-record-1",
    effectiveAt: 500,
    expiresAt: 2_000,
    checkedAt: 900,
    authorityDecision: {
      allowed: true,
      operation: "retention.review.decide",
      authorityRef: "upga-authority:synthetic-reviewer",
      scopeRef: "upga-scope:synthetic-retention",
      version: "authority-v1"
    },
    ...overrides
  };
}

function gateFor(result, { calls = [], clock = () => 1_000, reject = false, revalidatedResult } = {}) {
  return createUpgaIdentityContractGate({
    trustedResolver: {
      async resolveForPrincipal(input) {
        calls.push({ type: "preflight", ...input });
        if (reject) throw new Error("synthetic authority outage");
        return typeof result === "function" ? result(input) : result;
      },
      async revalidateInTransaction(input) {
        calls.push({ type: "transaction-revalidation", ...input });
        if (reject) throw new Error("synthetic authority outage");
        return revalidatedResult ?? (typeof result === "function" ? result(input) : result);
      }
    },
    clock
  });
}

test("accepts a complete active synthetic mapping bound to a verified principal", async () => {
  const principal = await verifiedPrincipal();
  const calls = [];
  const context = await gateFor(mapping(), { calls }).resolve({
    principal,
    operation: "retention.review.decide",
    requireHumanActor: true
  });

  assert.equal(isVerifiedTenantPrincipal(principal), true);
  assert.equal(isVerifiedUpgaIdentityContext(context), true);
  assert.equal(Object.isFrozen(context), true);
  assert.equal(context.tenantId, "upga-tenant:synthetic-a");
  assert.equal(context.actorKind, "human");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].principal, principal);
  assert.equal(calls[0].operation, "retention.review.decide");
});

test("rejects a copied or browser-supplied principal before calling the resolver", async () => {
  const calls = [];
  const gate = gateFor(mapping(), { calls });
  await assert.rejects(
    gate.resolve({
      principal: { tenantId, userId, role: "tenant_owner" },
      operation: "retention.review.decide"
    }),
    error => error.code === "UPGA_IDENTITY_PRINCIPAL_UNVERIFIED"
  );
  assert.equal(calls.length, 0);
});

test("rejects missing, ambiguous-shaped and cross-tenant mappings", async () => {
  const principal = await verifiedPrincipal();
  const cases = [
    null,
    mapping({ mappingStatus: "ambiguous" }),
    mapping({ mappingStatus: "revoked" }),
    mapping({ productTenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    mapping({ productUserId: "22222222-2222-4222-8222-222222222222" })
  ];
  for (const result of cases) {
    await assert.rejects(
      gateFor(result).resolve({ principal, operation: "retention.review.decide" }),
      error => error.code === "UPGA_IDENTITY_INVALID" ||
        error.code === "UPGA_IDENTITY_MAPPING_REJECTED"
    );
  }
});

test("rejects missing or malformed members of the six-reference identity", async () => {
  const principal = await verifiedPrincipal();
  for (const field of ["tenantId", "ownerRef", "principalRef", "actorRef", "authorityRef", "scopeRef"]) {
    await assert.rejects(
      gateFor(mapping({ [field]: "" })).resolve({
        principal,
        operation: "retention.review.decide"
      }),
      error => error.code === "UPGA_IDENTITY_INVALID"
    );
  }
});

test("rejects mappings that are not yet effective, expired or time-invalid", async () => {
  const principal = await verifiedPrincipal();
  for (const result of [
    mapping({ effectiveAt: 1_001 }),
    mapping({ expiresAt: 1_000 }),
    mapping({ expiresAt: 400 })
  ]) {
    await assert.rejects(
      gateFor(result).resolve({ principal, operation: "retention.review.decide" }),
      error => error.code === "UPGA_IDENTITY_MAPPING_STALE"
    );
  }
  await assert.rejects(
    gateFor(mapping(), { clock: () => Number.NaN }).resolve({
      principal,
      operation: "retention.review.decide"
    }),
    error => error.code === "IDENTITY_AUTHORITY_UNAVAILABLE"
  );
});

test("requires an explicitly permitted matching authority and scope", async () => {
  const principal = await verifiedPrincipal();
  const cases = [
    mapping({ authorityDecision: { allowed: false, operation: "retention.review.decide" } }),
    mapping({ authorityDecision: { allowed: true, operation: "other.operation" } }),
    mapping({ authorityDecision: {
      allowed: true,
      operation: "retention.review.decide",
      authorityRef: "different-authority",
      scopeRef: "upga-scope:synthetic-retention"
    } })
  ];
  for (const result of cases) {
    await assert.rejects(
      gateFor(result).resolve({ principal, operation: "retention.review.decide" }),
      error => error.code === "UPGA_IDENTITY_AUTHORITY_REJECTED"
    );
  }
});

test("requires a human actor for retention review and preserves non-human actor distinction", async () => {
  const principal = await verifiedPrincipal();
  for (const actorKind of ["agent", "service"]) {
    await assert.rejects(
      gateFor(mapping({ actorKind })).resolve({
        principal,
        operation: "retention.review.decide",
        requireHumanActor: true
      }),
      error => error.code === "UPGA_HUMAN_ACTOR_REQUIRED"
    );
    const context = await gateFor(mapping({
      actorKind,
      authorityDecision: {
        allowed: true,
        operation: "platform.read",
        authorityRef: "upga-authority:synthetic-reviewer",
        scopeRef: "upga-scope:synthetic-retention",
        version: "authority-v1"
      }
    })).resolve({
      principal,
      operation: "platform.read"
    });
    assert.equal(context.actorKind, actorKind);
  }
});

test("fails closed when the trusted identity authority is unavailable", async () => {
  const principal = await verifiedPrincipal();
  await assert.rejects(
    gateFor(mapping(), { reject: true }).resolve({
      principal,
      operation: "retention.review.decide"
    }),
    error => error.code === "IDENTITY_AUTHORITY_UNAVAILABLE" && error.status === 503
  );
});

test("does not accept caller-supplied identity fields as an override", async () => {
  const principal = await verifiedPrincipal();
  const calls = [];
  const context = await gateFor(mapping(), { calls }).resolve({
    principal,
    operation: "retention.review.decide",
    tenantId: "attacker-tenant",
    ownerRef: "attacker-owner",
    principalRef: "attacker-principal",
    actorRef: "attacker-actor",
    authorityRef: "attacker-authority",
    scopeRef: "attacker-scope"
  });
  assert.equal(context.tenantId, "upga-tenant:synthetic-a");
  assert.equal(context.authorityRef, "upga-authority:synthetic-reviewer");
  assert.equal(calls[0].principal, principal);
});


test("requires transaction-bound revalidation before protected work", async () => {
  const principal = await verifiedPrincipal();
  const calls = [];
  const gate = gateFor(mapping(), { calls });
  const context = await gate.resolve({
    principal,
    operation: "retention.review.decide",
    requireHumanActor: true
  });
  const tx = Object.freeze({ transactionId: "synthetic-tx-1" });
  const accepted = await gate.revalidateInTransaction({ principal, context, tx });
  assert.equal(accepted, context);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].type, "transaction-revalidation");
  assert.equal(calls[1].tx, tx);
  assert.equal(calls[1].context, context);
});

test("rejects membership downgrade or revocation between preflight and transaction", async () => {
  const principal = await verifiedPrincipal();
  const revoked = mapping({ mappingStatus: "revoked" });
  const gate = gateFor(mapping(), { revalidatedResult: revoked });
  const context = await gate.resolve({
    principal,
    operation: "retention.review.decide",
    requireHumanActor: true
  });
  await assert.rejects(
    gate.revalidateInTransaction({ principal, context, tx: {} }),
    error => error.code === "UPGA_IDENTITY_MAPPING_REJECTED"
  );
});

test("rejects membership, mapping or authority version changes between preflight and transaction", async () => {
  const principal = await verifiedPrincipal();
  for (const changed of [
    mapping({ membershipVersion: "membership-v2" }),
    mapping({ mappingVersion: "synthetic-v2" }),
    mapping({ authorityVersion: "authority-v2", authorityDecision: {
      allowed: true,
      operation: "retention.review.decide",
      authorityRef: "upga-authority:synthetic-reviewer",
      scopeRef: "upga-scope:synthetic-retention",
      version: "authority-v2"
    } })
  ]) {
    const gate = gateFor(mapping(), { revalidatedResult: changed });
    const context = await gate.resolve({
      principal,
      operation: "retention.review.decide",
      requireHumanActor: true
    });
    await assert.rejects(
      gate.revalidateInTransaction({ principal, context, tx: {} }),
      error => error.code === "UPGA_IDENTITY_CONTEXT_STALE"
    );
  }
});

test("requires an active transaction and a verified context for revalidation", async () => {
  const principal = await verifiedPrincipal();
  const gate = gateFor(mapping());
  const context = await gate.resolve({
    principal,
    operation: "retention.review.decide",
    requireHumanActor: true
  });
  await assert.rejects(
    gate.revalidateInTransaction({ principal, context, tx: null }),
    error => error.code === "UPGA_IDENTITY_TRANSACTION_REQUIRED"
  );
  await assert.rejects(
    gate.revalidateInTransaction({ principal, context: { ...context }, tx: {} }),
    error => error.code === "UPGA_IDENTITY_CONTEXT_UNVERIFIED"
  );
});

test("fails closed when transaction-bound revalidation is not implemented", async () => {
  const principal = await verifiedPrincipal();
  const gate = createUpgaIdentityContractGate({
    trustedResolver: { async resolveForPrincipal() { return mapping(); } },
    clock: () => 1_000
  });
  const context = await gate.resolve({
    principal,
    operation: "retention.review.decide",
    requireHumanActor: true
  });
  await assert.rejects(
    gate.revalidateInTransaction({ principal, context, tx: {} }),
    error => error.code === "IDENTITY_AUTHORITY_UNAVAILABLE"
  );
});

test("rejects stale preflight evidence before issuing a context", async () => {
  const principal = await verifiedPrincipal();
  await assert.rejects(
    gateFor(mapping({ checkedAt: 0 }), { clock: () => 10_000 }).resolve({
      principal,
      operation: "retention.review.decide"
    }),
    error => error.code === "UPGA_IDENTITY_MAPPING_STALE"
  );
});
