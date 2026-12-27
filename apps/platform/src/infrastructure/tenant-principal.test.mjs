import test from "node:test";
import assert from "node:assert/strict";
import { createTenantPrincipalResolver, isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";
const claims = { issuer: "https://identity.example.test", subject: "subject-123", expiresAt: 2_000 };
const membership = { userId, tenantId, role: "tenant_owner" };

function fixture({ verifiedClaims = claims, activeMembership = membership, now = 1_000 } = {}) {
  const calls = [];
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify(token) {
      calls.push({ type: "verify", token });
      if (token !== "opaque-session") throw new Error("invalid token");
      return verifiedClaims;
    } },
    membershipDirectory: { async resolveActiveMembership(input) {
      calls.push({ type: "membership", input });
      return activeMembership;
    } },
    clock: () => now
  });
  return { resolver, calls };
}

test("resolves a principal from verified identity and database-authoritative membership", async () => {
  const { resolver, calls } = fixture();
  const principal = await resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId });
  assert.deepEqual(principal, membership);
  assert.equal(isVerifiedTenantPrincipal(principal), true);
  assert.equal(Object.isFrozen(principal), true);
  assert.deepEqual(calls[1], {
    type: "membership",
    input: { issuer: claims.issuer, subject: claims.subject, tenantId }
  });
});

test("does not treat requested tenant selection as authority", async () => {
  const { resolver, calls } = fixture({ activeMembership: null });
  await assert.rejects(
    resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
    error => error.code === "FORBIDDEN" && error.status === 403
  );
  assert.equal(calls.length, 2);
});

test("returns a controlled service-unavailable error when the session store is unavailable", async () => {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      const error = new Error("private store connection detail");
      error.code = "SESSION_STORE_UNAVAILABLE";
      throw error;
    } },
    membershipDirectory: { async resolveActiveMembership() {
      assert.fail("membership lookup must not run when session verification is unavailable");
    } }
  });

  await assert.rejects(
    resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
    error => error.code === "SESSION_SERVICE_UNAVAILABLE" && error.status === 503 &&
      !error.message.includes("private store connection detail")
  );
});

test("rejects expired, incomplete or malformed verified claims", async () => {
  for (const badClaims of [
    { ...claims, expiresAt: 1_000 },
    { ...claims, subject: "" },
    { ...claims, issuer: "" },
    { ...claims, expiresAt: "2000" }
  ]) {
    const { resolver, calls } = fixture({ verifiedClaims: badClaims });
    await assert.rejects(
      resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
      error => error.code === "AUTHENTICATION_REQUIRED"
    );
    assert.equal(calls.length, 1, "membership lookup must not run for invalid claims");
  }
});

test("rejects a session that expires while the membership lookup is in progress", async () => {
  let clockReads = 0;
  let membershipLookups = 0;
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() { return { ...claims, expiresAt: 1_500 }; } },
    membershipDirectory: { async resolveActiveMembership() {
      membershipLookups += 1;
      return membership;
    } },
    clock() {
      clockReads += 1;
      return clockReads === 1 ? 1_000 : 1_500;
    }
  });

  await assert.rejects(
    resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
    error => error.code === "AUTHENTICATION_REQUIRED" && error.status === 401
  );
  assert.equal(clockReads, 2, "expiry must be checked again after membership lookup");
  assert.equal(membershipLookups, 1);
});

test("fails closed if trusted time becomes invalid or regresses during membership lookup", async () => {
  for (const readings of [[1_000, Number.NaN], [1_000, 900]]) {
    let clockReads = 0;
    const resolver = createTenantPrincipalResolver({
      sessionVerifier: { async verify() { return claims; } },
      membershipDirectory: { async resolveActiveMembership() { return membership; } },
      clock() { return readings[clockReads++]; }
    });

    await assert.rejects(
      resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
      error => error.code === "SESSION_SERVICE_UNAVAILABLE" && error.status === 503
    );
    assert.equal(clockReads, 2);
  }
});

test("rejects an invalid workspace identifier before verifying a session", async () => {
  const { resolver, calls } = fixture();
  await assert.rejects(
    resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: "tenant-from-browser" }),
    error => error.code === "AUTHENTICATION_REQUIRED"
  );
  assert.equal(calls.length, 0);
});

test("rejects a membership response for a different tenant or invalid role", async () => {
  for (const badMembership of [
    { ...membership, tenantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
    { ...membership, role: "platform_superuser" },
    { ...membership, userId: "not-a-uuid" }
  ]) {
    const { resolver } = fixture({ activeMembership: badMembership });
    await assert.rejects(
      resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
      error => error.code === "FORBIDDEN"
    );
  }
});

test("does not accept a browser-supplied principal or role as a resolver input", async () => {
  const { resolver, calls } = fixture();
  await assert.rejects(
    resolver.resolve({ principal: { ...membership, role: "tenant_owner" } }),
    error => error.code === "AUTHENTICATION_REQUIRED"
  );
  assert.equal(calls.length, 0);
  assert.equal(isVerifiedTenantPrincipal(membership), false);
});


test("fails closed when the authentication clock is invalid or unavailable", async () => {
  for (const invalidNow of [Number.NaN, Number.POSITIVE_INFINITY, -1, "1000"]) {
    const { resolver, calls } = fixture({ now: invalidNow });
    await assert.rejects(
      resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
      error => error.code === "SESSION_SERVICE_UNAVAILABLE" && error.status === 503
    );
    assert.equal(calls.length, 1, "membership lookup must not run when the clock is invalid");
  }

  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() { return claims; } },
    membershipDirectory: { async resolveActiveMembership() {
      assert.fail("membership lookup must not run when the clock throws");
    } },
    clock() { throw new Error("clock unavailable"); }
  });
  await assert.rejects(
    resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId }),
    error => error.code === "SESSION_SERVICE_UNAVAILABLE" && error.status === 503
  );
});
