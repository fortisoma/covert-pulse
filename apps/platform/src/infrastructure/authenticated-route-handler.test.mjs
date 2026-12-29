import test from "node:test";
import assert from "node:assert/strict";
import { createAuthenticatedRouteHandler } from "./authenticated-route-handler.mjs";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";

function trustedBoundary() {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      return {
        issuer: "https://identity.example.test",
        subject: "subject-123",
        expiresAt: Date.now() + 60_000
      };
    } },
    membershipDirectory: { async resolveActiveMembership() {
      return { userId, tenantId, role: "tenant_owner" };
    } }
  });
  return {
    async authenticate() {
      return resolver.resolve({
        sessionToken: "opaque-session",
        requestedTenantId: tenantId
      });
    }
  };
}

test("passes only a verified database-backed principal to the route handler", async () => {
  let received;
  const route = createAuthenticatedRouteHandler({
    boundary: trustedBoundary(),
    async handler(input) {
      received = input;
      return Response.json({ ok: true });
    }
  });

  const response = await route(new Request("https://app.example.test/api/private"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(received.principal, { userId, tenantId, role: "tenant_owner" });
  assert.equal(received.request.method, "GET");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
});

test("does not invoke a route handler when authentication is denied", async () => {
  let invoked = false;
  const route = createAuthenticatedRouteHandler({
    boundary: { async authenticate() {
      const error = new Error("membership revoked");
      error.code = "FORBIDDEN";
      error.status = 403;
      throw error;
    } },
    async handler() {
      invoked = true;
      return Response.json({ ok: true });
    }
  });

  const response = await route(new Request("https://app.example.test/api/private"));
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: "FORBIDDEN",
    message: "This workspace is not accessible."
  });
  assert.equal(invoked, false);
});

test("does not expose unexpected verifier or database errors", async () => {
  const route = createAuthenticatedRouteHandler({
    boundary: { async authenticate() {
      throw new Error("sensitive database connection string");
    } },
    async handler() {
      return Response.json({ ok: true });
    }
  });

  const response = await route(new Request("https://app.example.test/api/private"));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "INTERNAL_SERVER_ERROR" });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("returns a generic 503 when the session store is unavailable", async () => {
  const route = createAuthenticatedRouteHandler({
    boundary: { async authenticate() {
      const error = new Error("private database connection details");
      error.code = "SESSION_SERVICE_UNAVAILABLE";
      error.status = 503;
      throw error;
    } },
    async handler() {
      assert.fail("route handler must not run during authentication outage");
    }
  });

  const response = await route(new Request("https://app.example.test/api/private"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {
    error: "SESSION_SERVICE_UNAVAILABLE",
    message: "Authentication is temporarily unavailable. Please try again."
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("rejects unverified principal objects and invalid route responses", async () => {
  const unverified = createAuthenticatedRouteHandler({
    boundary: { async authenticate() {
      return { userId, tenantId, role: "tenant_owner" };
    } },
    async handler() {
      throw new Error("must not run");
    }
  });
  const denied = await unverified(new Request("https://app.example.test/api/private"));
  assert.equal(denied.status, 500);
  assert.deepEqual(await denied.json(), { error: "AUTHENTICATION_BOUNDARY_INVALID" });

  const invalidResponse = createAuthenticatedRouteHandler({
    boundary: trustedBoundary(),
    async handler() {
      return { ok: true };
    }
  });
  const failed = await invalidResponse(new Request("https://app.example.test/api/private"));
  assert.equal(failed.status, 500);
  assert.deepEqual(await failed.json(), { error: "ROUTE_RESPONSE_INVALID" });
});

test("route failures cannot be mistaken for authentication failures", async () => {
  const route = createAuthenticatedRouteHandler({
    boundary: trustedBoundary(),
    async handler() {
      const error = new Error("business operation failed");
      error.code = "FORBIDDEN";
      throw error;
    }
  });

  const response = await route(new Request("https://app.example.test/api/private"));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "INTERNAL_SERVER_ERROR" });
});

test("requires explicit boundary and handler dependencies", () => {
  assert.throws(() => createAuthenticatedRouteHandler({ handler() {} }), /boundary is required/);
  assert.throws(() => createAuthenticatedRouteHandler({ boundary: trustedBoundary() }), /handler is required/);
});
