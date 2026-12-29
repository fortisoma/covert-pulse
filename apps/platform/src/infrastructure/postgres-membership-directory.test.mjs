import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresMembershipDirectory } from "./postgres-membership-directory.mjs";

const tenantId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const userId = "11111111-1111-4111-8111-111111111111";

function fixture(rows = []) {
  const calls = [];
  const directory = createPostgresMembershipDirectory({
    pool: { async query(sql, values) {
      calls.push({ sql, values });
      return { rows };
    } }
  });
  return { directory, calls };
}

test("uses the restricted database function with parameterised identity and tenant values", async () => {
  const { directory, calls } = fixture([
    { user_id: userId, tenant_id: tenantId, role: "tenant_owner" }
  ]);
  const result = await directory.resolveActiveMembership({
    issuer: "https://identity.example.test",
    subject: "subject-123",
    tenantId
  });
  assert.deepEqual(result, { userId, tenantId, role: "tenant_owner" });
  assert.equal(
    calls[0].sql,
    "SELECT user_id, tenant_id, role FROM public.resolve_active_tenant_membership($1, $2, $3)"
  );
  assert.deepEqual(calls[0].values, ["https://identity.example.test", "subject-123", tenantId]);
});

test("returns null when no active identity membership is found", async () => {
  const { directory } = fixture([]);
  assert.equal(await directory.resolveActiveMembership({
    issuer: "https://identity.example.test", subject: "unknown", tenantId
  }), null);
});

test("rejects invalid input before querying the database", async () => {
  const { directory, calls } = fixture();
  await assert.rejects(
    directory.resolveActiveMembership({ issuer: "", subject: "subject", tenantId }),
    /non-empty string/
  );
  await assert.rejects(
    directory.resolveActiveMembership({ issuer: "issuer", subject: "subject", tenantId: "tenant-a" }),
    /invalid/
  );
  assert.equal(calls.length, 0);
});

test("fails closed if the database function unexpectedly returns multiple memberships", async () => {
  const { directory } = fixture([
    { user_id: userId, tenant_id: tenantId, role: "tenant_owner" },
    { user_id: userId, tenant_id: tenantId, role: "administrator" }
  ]);
  await assert.rejects(
    directory.resolveActiveMembership({ issuer: "issuer", subject: "subject", tenantId }),
    /invalid membership result/
  );
});
