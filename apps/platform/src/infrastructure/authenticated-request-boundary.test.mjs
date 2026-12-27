import test from "node:test";
import assert from "node:assert/strict";
import {
  assertPostgresRuntimeRole,
  createPostgresAuthenticatedRequestBoundary,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_OPTIONS,
  WORKSPACE_SELECTION_HEADER
} from "./authenticated-request-boundary.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";
const expectedOrigin = "https://platform.example.test";
const claims = {
  issuer: "https://identity.example.test",
  subject: "provider-subject-1",
  expiresAt: 20_000
};
const membership = { userId, tenantId, role: "tenant_owner" };

function fixture({ activeMembership = membership, failLookup = false } = {}) {
  const calls = [];
  const pool = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (failLookup) throw new Error("database unavailable");
      return { rows: activeMembership ? [{
        user_id: activeMembership.userId,
        tenant_id: activeMembership.tenantId,
        role: activeMembership.role
      }] : [] };
    }
  };
  const verifier = {
    async verify(token) {
      calls.push({ verify: token });
      if (token !== "opaque-session") throw new Error("invalid session");
      return claims;
    }
  };
  return {
    calls,
    boundary: createPostgresAuthenticatedRequestBoundary({
      pool, sessionVerifier: verifier, expectedOrigin, clock: () => 10_000
    })
  };
}

function request({ method = "GET", headers = {}, body } = {}) {
  return new Request(expectedOrigin + "/api/enquiries", {
    method,
    headers,
    ...(body === undefined ? {} : { body })
  });
}

const sessionHeaders = {
  cookie: SESSION_COOKIE_NAME + "=opaque-session",
  [WORKSPACE_SELECTION_HEADER]: tenantId
};

test("session cookie policy satisfies the __Host- prefix requirements", () => {
  assert.deepEqual(SESSION_COOKIE_OPTIONS, {
    httpOnly: true, secure: true, sameSite: "lax", path: "/"
  });
  assert.equal(Object.hasOwn(SESSION_COOKIE_OPTIONS, "domain"), false);
});

test("authenticates from the opaque server cookie and database membership", async () => {
  const { boundary, calls } = fixture();
  const principal = await boundary.authenticate(request({ headers: sessionHeaders }));
  assert.deepEqual(principal, membership);
  assert.deepEqual(calls[0], { verify: "opaque-session" });
  assert.equal(calls[1].values[0], claims.issuer);
  assert.equal(calls[1].values[1], claims.subject);
  assert.equal(calls[1].values[2], tenantId);
});

test("browser body claims cannot replace the selected tenant, user or role", async () => {
  const { boundary, calls } = fixture();
  const otherTenant = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const body = JSON.stringify({
    tenantId: otherTenant,
    userId: "22222222-2222-4222-8222-222222222222",
    role: "tenant_owner"
  });
  const principal = await boundary.authenticate(request({
    method: "POST",
    headers: {
      ...sessionHeaders,
      origin: expectedOrigin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json"
    },
    body
  }));
  assert.deepEqual(principal, membership);
  assert.equal(calls[1].values[2], tenantId);
});

test("a browser-selected tenant remains only a hint and requires active membership", async () => {
  const { boundary } = fixture({ activeMembership: null });
  await assert.rejects(
    boundary.authenticate(request({ headers: sessionHeaders })),
    error => error.code === "FORBIDDEN" && error.status === 403
  );
});

test("rejects cross-origin state changes before session or database access", async () => {
  const { boundary, calls } = fixture();
  await assert.rejects(
    boundary.authenticate(request({
      method: "POST",
      headers: {
        ...sessionHeaders,
        origin: "https://attacker.example",
        "sec-fetch-site": "cross-site"
      }
    })),
    error => error.code === "CSRF_REJECTED" && error.status === 403
  );
  assert.equal(calls.length, 0);
});

test("rejects state changes without an Origin header", async () => {
  const { boundary, calls } = fixture();
  await assert.rejects(
    boundary.authenticate(request({ method: "PATCH", headers: sessionHeaders })),
    error => error.code === "CSRF_REJECTED"
  );
  assert.equal(calls.length, 0);
});

test("rejects cross-site fetch metadata even when Origin matches", async () => {
  const { boundary, calls } = fixture();
  await assert.rejects(
    boundary.authenticate(request({
      method: "DELETE",
      headers: {
        ...sessionHeaders,
        origin: expectedOrigin,
        "sec-fetch-site": "cross-site"
      }
    })),
    error => error.code === "CSRF_REJECTED"
  );
  assert.equal(calls.length, 0);
});

test("rejects missing, malformed and duplicate session cookies", async () => {
  const { boundary, calls } = fixture();
  for (const cookie of [undefined, "other=value", SESSION_COOKIE_NAME + "=bad value",
    SESSION_COOKIE_NAME + "=opaque-session; " + SESSION_COOKIE_NAME + "=second-session"]) {
    const headers = { [WORKSPACE_SELECTION_HEADER]: tenantId };
    if (cookie !== undefined) headers.cookie = cookie;
    await assert.rejects(
      boundary.authenticate(request({ headers })),
      error => error.code === "AUTHENTICATION_REQUIRED" && error.status === 401
    );
  }
  assert.equal(calls.length, 0);
});

test("classifies membership database outages as authentication service unavailable", async () => {
  const { boundary } = fixture({ failLookup: true });
  await assert.rejects(
    boundary.authenticate(request({ headers: sessionHeaders })),
    error => error.code === "SESSION_SERVICE_UNAVAILABLE" &&
      error.status === 503 &&
      !error.message.includes("database unavailable")
  );
});

test("requires a canonical configured origin and a verified-session adapter", () => {
  const pool = { async query() { return { rows: [] }; } };
  const sessionVerifier = { async verify() { return claims; } };
  assert.throws(
    () => createPostgresAuthenticatedRequestBoundary({
      pool, sessionVerifier, expectedOrigin: "https://platform.example.test/path"
    }),
    /canonical HTTP/
  );
  assert.throws(
    () => createPostgresAuthenticatedRequestBoundary({ pool, expectedOrigin }),
    /verified-session adapter/
  );
});

test("accepts only a non-superuser, NOBYPASSRLS runtime role with narrow grants", async () => {
  const safeRole = {
    role_name: "covert_pulse_app_runtime",
    can_login: true,
    is_superuser: false,
    bypasses_rls: false,
    can_create_database: false,
    can_create_roles: false,
    can_replicate: false,
    has_any_role_membership: false,
    member_of_identity_lookup_owner: false,
    can_use_public_schema: true,
    can_create_in_public_schema: false,
    can_resolve_membership: true,
    table_privileges_match: true,
    no_elevated_table_privileges: true,
    owns_or_inherits_protected_tables: false
  };
  const pool = { async query(sql, values) {
    assert.match(sql, /current_user/);
    assert.deepEqual(values[0], [
      "app_users", "tenant_memberships", "tenants", "enquiries",
      "follow_up_tasks", "enquiry_activities", "audit_events", "quotes", "invoices", "invoice_payments",
      "invoice_payment_idempotency"
    ]);
    return { rows: [safeRole] };
  } };
  assert.deepEqual(await assertPostgresRuntimeRole({ pool }), {
    roleName: "covert_pulse_app_runtime", verified: true
  });
});

test("fails closed for superuser, BYPASSRLS, owner membership or missing EXECUTE", async () => {
  const unsafeRoles = [
    { is_superuser: true },
    { bypasses_rls: true },
    { member_of_identity_lookup_owner: true },
    { can_resolve_membership: false },
    { owns_or_inherits_protected_tables: true },
    { can_login: false }
  ];
  for (const override of unsafeRoles) {
    const pool = { async query() {
      return { rows: [{
        role_name: "unsafe",
        can_login: true,
        is_superuser: false,
        bypasses_rls: false,
        member_of_identity_lookup_owner: false,
        can_resolve_membership: true,
        owns_or_inherits_protected_tables: false,
        ...override
      }] };
    } };
    await assert.rejects(
      assertPostgresRuntimeRole({ pool }),
      error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE" && error.status === 503
    );
  }
  await assert.rejects(
    assertPostgresRuntimeRole({ pool: { async query() { return { rows: [] }; } } }),
    error => error.code === "DATABASE_RUNTIME_ROLE_UNSAFE"
  );
});
