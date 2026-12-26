import test from "node:test";
import assert from "node:assert/strict";
import { createPostgresRepository } from "./postgres-repository.mjs";

const principal = {
  tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  userId: "11111111-1111-4111-8111-111111111111",
  role: "tenant_owner"
};

function fakePool({ failOn, membershipRole = 'tenant_owner', tenantStatus = 'active' } = {}) {
  const calls = [];
  let released = false;
  const client = {
    async query(sql, values) {
      calls.push({ sql: sql.replace(/\s+/g, " ").trim(), values });
      if (sql === failOn) throw new Error("simulated database failure");
      if (sql.startsWith("SELECT set_config")) return { rows: [] };
      if (sql.startsWith("SELECT role FROM tenant_memberships")) {
        return { rows: membershipRole ? [{ role: membershipRole }] : [] };
      }
      if (sql.startsWith("SELECT status FROM tenants")) {
        return { rows: tenantStatus === "active" ? [{ status: "active" }] : [] };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { released = true; }
  };
  return {
    calls,
    get released() { return released; },
    pool: { async connect() { return client; } }
  };
}

test("starts a transaction and binds verified tenant and user context as parameters", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  const result = await repository.withTenantTransaction(principal, async tx => {
    assert.equal(typeof tx.getEnquiry, "function");
    return "committed";
  });
  assert.equal(result, "committed");
  assert.equal(fake.calls[0].sql, "BEGIN");
  assert.match(fake.calls[1].sql, /set_config\('app.tenant_id', \$1, true\)/);
  assert.deepEqual(fake.calls[1].values, [principal.tenantId, principal.userId]);
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
  assert.equal(fake.released, true);
});

test("rolls back and releases the connection when work fails", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => { throw new Error("domain failure"); }),
    /domain failure/
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects malformed principal identifiers before opening a connection", async () => {
  const fake = fakePool();
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction({ ...principal, tenantId: "tenant-from-browser" }, async () => {}),
    /valid UUID/
  );
  assert.equal(fake.calls.length, 0);
  assert.equal(fake.released, false);
});

test("rolls back database errors and preserves the original error", async () => {
  const fake = fakePool({ failOn: "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => {}),
    /simulated database failure/
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects a tenant without an active membership and rolls back", async () => {
  const fake = fakePool({ membershipRole: null });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async () => {}), error => error.code === "TENANT_MEMBERSHIP_REQUIRED");
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("rejects a stale role that differs from the database membership", async () => {
  const fake = fakePool({ membershipRole: "read_only" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async () => {}), error => error.code === "AUTHORITY_CONTEXT_STALE");
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
});

test("rejects suspended or closed tenants", async () => {
  const fake = fakePool({ tenantStatus: "suspended" });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(
    repository.withTenantTransaction(principal, async () => {}),
    error => error.code === "TENANT_UNAVAILABLE"
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("follow-up task and activity writes share one transaction and roll back together", async () => {
  const activityInsert = "INSERT INTO enquiry_activities";
  const fake = fakePool({ failOn: activityInsert });
  const repository = createPostgresRepository({ pool: fake.pool });
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.insertTask({
      id: "aaaaaaaa-0000-4000-8000-000000000002",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      title: "Call customer", description: null, assignedToUserId: principal.userId,
      dueAt: "2026-12-27T09:00:00.000Z", status: "pending", completedAt: null,
      createdAt: "2026-12-26T12:00:00.000Z", updatedAt: "2026-12-26T12:00:00.000Z", version: 1
    });
    await tx.insertActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000003",
      enquiryId: "aaaaaaaa-0000-4000-8000-000000000001",
      activityType: "follow_up_task.created", summary: "Task created",
      metadata: {}, occurredAt: "2026-12-26T12:00:00.000Z"
    });
  }), /simulated database failure/);
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO follow_up_tasks")));
  assert.ok(fake.calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});


test("task, activity and audit writes share one transaction and roll back together", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql: sql.replace(/\\s+/g, " ").trim(), values });
      if (sql.startsWith("SELECT set_config")) return { rows: [] };
      if (sql.startsWith("SELECT role FROM tenant_memberships")) return { rows: [{ role: "tenant_owner" }] };
      if (sql.startsWith("SELECT status FROM tenants")) return { rows: [{ status: "active" }] };
      if (sql.startsWith("INSERT INTO audit_events")) throw new Error("simulated audit insert failure");
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  const repository = createPostgresRepository({ pool: { async connect() { return client; } } });
  const taskId = "aaaaaaaa-0000-4000-8000-000000000002";
  const enquiryId = "aaaaaaaa-0000-4000-8000-000000000001";
  await assert.rejects(repository.withTenantTransaction(principal, async tx => {
    await tx.insertFollowUpTask({
      id: taskId, enquiryId, title: "Call customer", description: null,
      assignedToUserId: principal.userId, dueAt: "2026-12-27T09:00:00.000Z",
      createdAt: "2026-12-26T12:00:00.000Z", updatedAt: "2026-12-26T12:00:00.000Z"
    });
    await tx.appendActivity({
      id: "aaaaaaaa-0000-4000-8000-000000000003", enquiryId,
      eventType: "follow_up_task.created", summary: "Follow-up task created: Call customer",
      occurredAt: "2026-12-26T12:00:00.000Z", metadata: { taskId }
    });
    await tx.appendAudit({
      id: "aaaaaaaa-0000-4000-8000-000000000004", entityType: "follow_up_task",
      entityId: taskId, action: "follow_up_task.created",
      occurredAt: "2026-12-26T12:00:00.000Z", metadata: { enquiryId }
    });
  }), /simulated audit insert failure/);
  assert.ok(calls.some(call => call.sql.startsWith("INSERT INTO follow_up_tasks")));
  assert.ok(calls.some(call => call.sql.startsWith("INSERT INTO enquiry_activities")));
  assert.equal(calls.at(-2).sql, "ROLLBACK");
  assert.equal(calls.at(-1).sql, "RELEASE");
});
