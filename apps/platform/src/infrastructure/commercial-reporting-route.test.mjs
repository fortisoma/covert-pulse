import test from "node:test";
import assert from "node:assert/strict";
import { createCommercialReportingRoute } from "./commercial-reporting-route.mjs";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";

async function verifiedPrincipal(role = "tenant_owner") {
  const resolver = createTenantPrincipalResolver({
    sessionVerifier: { async verify() {
      return { issuer: "https://identity.example", subject: "subject-1", expiresAt: 2000 };
    } },
    membershipDirectory: { async resolveActiveMembership() {
      return { userId, tenantId, role };
    } },
    clock: () => 1000
  });
  return resolver.resolve({ sessionToken: "opaque-session", requestedTenantId: tenantId });
}

test("serves a no-store commercial summary only after tenant authentication", async () => {
  const principal = await verifiedPrincipal();
  let receivedPrincipal;
  const route = createCommercialReportingRoute({
    boundary: { async authenticate() { return principal; } },
    reportingService: { async summary(value) {
      receivedPrincipal = value;
      return { currency: "GBP", enquiryCount: 4, netCollectedMinor: 25000 };
    } }
  });
  const response = await route(new Request("https://app.example/api/commercial/summary"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.deepEqual(await response.json(), {
    data: { currency: "GBP", enquiryCount: 4, netCollectedMinor: 25000 }
  });
  assert.equal(receivedPrincipal, principal);
});

test("serves commercial reporting to a verified read-only tenant member", async () => {
  const principal = await verifiedPrincipal("read_only");
  let receivedPrincipal;
  const route = createCommercialReportingRoute({
    boundary: { async authenticate() { return principal; } },
    reportingService: { async summary(value) {
      receivedPrincipal = value;
      return { currency: "GBP", enquiryCount: 2, netCollectedMinor: 5000 };
    } }
  });
  const response = await route(new Request("https://app.example/api/commercial/summary"));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    data: { currency: "GBP", enquiryCount: 2, netCollectedMinor: 5000 }
  });
  assert.equal(receivedPrincipal, principal);
});

test("does not invoke reporting when the authentication boundary rejects the request", async () => {
  let called = false;
  const route = createCommercialReportingRoute({
    boundary: { async authenticate() {
      const error = new Error("no session");
      error.code = "AUTHENTICATION_REQUIRED";
      throw error;
    } },
    reportingService: { async summary() { called = true; return {}; } }
  });
  const response = await route(new Request("https://app.example/api/commercial/summary"));
  assert.equal(response.status, 401);
  assert.equal(called, false);
  assert.deepEqual(await response.json(), {
    error: "AUTHENTICATION_REQUIRED",
    message: "Authentication is required."
  });
});

test("rejects non-GET requests without calling the reporting service", async () => {
  const principal = await verifiedPrincipal();
  let called = false;
  const route = createCommercialReportingRoute({
    boundary: { async authenticate() { return principal; } },
    reportingService: { async summary() { called = true; return {}; } }
  });
  const response = await route(new Request("https://app.example/api/commercial/summary", { method: "POST" }));
  assert.equal(response.status, 405);
  assert.equal(called, false);
});

test("maps reporting failures to a generic no-store server response", async () => {
  const principal = await verifiedPrincipal();
  const route = createCommercialReportingRoute({
    boundary: { async authenticate() { return principal; } },
    reportingService: { async summary() { throw new Error("sensitive database detail"); } }
  });
  const response = await route(new Request("https://app.example/api/commercial/summary"));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "REPORTING_UNAVAILABLE" });
});
