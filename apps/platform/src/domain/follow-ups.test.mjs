import test from "node:test";
import assert from "node:assert/strict";
import { createFollowUpService } from "./follow-ups.mjs";

function fixture() {
  const enquiries = new Map();
  const tasks = new Map();
  const activity = [];
  const audit = [];
  const calls = [];
  const repository = {
    async withTenantTransaction(principal, work) {
      const tenantId = principal.tenantId;
      const tx = {
        async getEnquiry(id) { const row = enquiries.get(id); return row?.tenantId === tenantId ? { ...row } : null; },
        async insertFollowUpTask(row) {
          assert.equal(row.tenantId, tenantId);
          tasks.set(row.id, { ...row });
          calls.push("task.insert");
        },
        async listFollowUpTasks({ enquiryId, status, limit }) {
          return [...tasks.values()].filter(row => row.tenantId === tenantId && row.enquiryId === enquiryId && (!status || row.status === status)).slice(0, limit).map(row => ({ ...row }));
        },
        async getFollowUpTask(id) { const row = tasks.get(id); return row?.tenantId === tenantId ? { ...row } : null; },
        async completeFollowUpTask(id, expectedVersion, patch) {
          const row = tasks.get(id);
          if (!row || row.tenantId !== tenantId || row.version !== expectedVersion) return null;
          const updated = { ...row, ...patch };
          tasks.set(id, updated);
          calls.push("task.complete");
          return { ...updated };
        },
        async cancelFollowUpTask(id, expectedVersion, patch) {
          const row = tasks.get(id);
          if (!row || row.tenantId !== tenantId || row.version !== expectedVersion || row.status !== "pending") return null;
          const updated = { ...row, ...patch };
          tasks.set(id, updated);
          calls.push("task.cancel");
          return { ...updated };
        },
        async appendActivity(row) { assert.equal(row.tenantId, tenantId); activity.push({ ...row }); calls.push("activity.append"); },
        async listActivity({ enquiryId, limit }) { return activity.filter(row => row.tenantId === tenantId && row.enquiryId === enquiryId).slice(-limit).reverse().map(row => ({ ...row })); },
        async appendAudit(row) { assert.equal(row.tenantId, tenantId); audit.push({ ...row }); calls.push("audit.append"); }
      };
      return work(tx);
    }
  };
  enquiries.set("enquiry-a", { id: "enquiry-a", tenantId: "tenant-a" });
  let id = 0;
  const service = createFollowUpService({
    repository, clock: () => new Date("2026-12-26T12:00:00.000Z"),
    idFactory: () => "generated-" + (++id)
  });
  return { service, tasks, activity, audit, calls };
}

const owner = { userId: "user-a", tenantId: "tenant-a", role: "tenant_owner" };
const teamMember = { userId: "user-b", tenantId: "tenant-a", role: "team_member" };
const otherTenant = { userId: "user-c", tenantId: "tenant-b", role: "tenant_owner" };

test("creates tenant-scoped follow-up task with owner, due date, activity and audit", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, { enquiryId: "enquiry-a", title: "Call customer", dueAt: "2026-12-27T09:00:00Z" });
  assert.equal(task.assignedToUserId, owner.userId);
  assert.equal(task.dueAt, "2026-12-27T09:00:00.000Z");
  assert.equal(task.status, "pending");
  assert.equal(f.activity[0].eventType, "follow_up_task.created");
  assert.equal(f.audit[0].action, "follow_up_task.created");
  assert.deepEqual(f.calls, ["task.insert", "activity.append", "audit.append"]);
});

test("does not allow assignment to an unverified different member", async () => {
  const { service } = fixture();
  await assert.rejects(
    service.createTask(owner, {
      enquiryId: "enquiry-a", title: "Assign task", dueAt: "2026-12-27T09:00:00Z",
      assignedToUserId: teamMember.userId
    }),
    error => error.code === "FORBIDDEN"
  );
});

test("rejects invalid due dates and missing enquiries", async () => {
  const { service } = fixture();
  await assert.rejects(service.createTask(owner, { enquiryId: "enquiry-a", title: "Call", dueAt: "tomorrow" }), error => error.code === "VALIDATION_ERROR");
  await assert.rejects(service.createTask(owner, { enquiryId: "missing", title: "Call", dueAt: "2026-12-27T09:00:00Z" }), error => error.code === "NOT_FOUND");
});

test("requires an explicit ISO 8601 timezone and rejects coerced or normalised dates", async () => {
  const { service } = fixture();
  for (const dueAt of [
    1798362000000,
    "2026-12-27",
    "12/27/2026 09:00",
    "2026-12-27T09:00:00",
    "2026-02-30T09:00:00Z",
    "2026-12-27T25:00:00Z",
    "2026-12-27T09:00:00+25:00"
  ]) {
    await assert.rejects(
      service.createTask(owner, { enquiryId: "enquiry-a", title: "Call", dueAt }),
      error => error.code === "VALIDATION_ERROR"
    );
  }
  const task = await service.createTask(owner, {
    enquiryId: "enquiry-a", title: "Call", dueAt: "2026-12-27T09:00:00.125+01:00"
  });
  assert.equal(task.dueAt, "2026-12-27T08:00:00.125Z");
});

test("team members can complete only tasks assigned to themselves", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, { enquiryId: "enquiry-a", title: "Call", dueAt: "2026-12-27T09:00:00Z" });
  await assert.rejects(f.service.completeTask(teamMember, { taskId: task.id, expectedVersion: 1 }), error => error.code === "FORBIDDEN");
  const manager = { userId: "manager-user", tenantId: "tenant-a", role: "manager" };
  await assert.rejects(f.service.completeTask(manager, { taskId: task.id, expectedVersion: 1 }), error => error.code === "FORBIDDEN");
  const ownTask = await f.service.createTask(teamMember, { enquiryId: "enquiry-a", title: "Email customer", dueAt: "2026-12-27T10:00:00Z" });
  const completed = await f.service.completeTask(teamMember, { taskId: ownTask.id, expectedVersion: 1 });
  assert.equal(completed.status, "completed");
  assert.equal(completed.version, 2);
  assert.equal(f.activity.at(-1).eventType, "follow_up_task.completed");
  assert.equal(f.audit.at(-1).action, "follow_up_task.completed");
});

test("enforces tenant isolation and read-only permissions", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, { enquiryId: "enquiry-a", title: "Call", dueAt: "2026-12-27T09:00:00Z" });
  await assert.rejects(f.service.listTasks(otherTenant, { enquiryId: "enquiry-a" }), error => error.code === "NOT_FOUND");
  await assert.rejects(f.service.completeTask(otherTenant, { taskId: task.id, expectedVersion: 1 }), error => error.code === "NOT_FOUND");
  const reader = { userId: "reader", tenantId: "tenant-a", role: "read_only" };
  await assert.rejects(f.service.createTask(reader, { enquiryId: "enquiry-a", title: "Call", dueAt: "2026-12-27T09:00:00Z" }), error => error.code === "FORBIDDEN");
  assert.equal((await f.service.listActivity(reader, { enquiryId: "enquiry-a" })).length, 1);
});

test("rejects stale completion versions and repeated completion", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, { enquiryId: "enquiry-a", title: "Call", dueAt: "2026-12-27T09:00:00Z" });
  await assert.rejects(f.service.completeTask(owner, { taskId: task.id, expectedVersion: 2 }), error => error.code === "VERSION_CONFLICT");
  await f.service.completeTask(owner, { taskId: task.id, expectedVersion: 1 });
  await assert.rejects(f.service.completeTask(owner, { taskId: task.id, expectedVersion: 2 }), error => error.code === "TASK_NOT_OPEN");
});

test("lists overdue tasks without rejecting past due dates", async () => {
  const f = fixture();
  await f.service.createTask(owner, { enquiryId: "enquiry-a", title: "Overdue call", dueAt: "2026-12-20T09:00:00Z" });
  const rows = await f.service.listTasks(owner, { enquiryId: "enquiry-a", status: "pending" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dueAt, "2026-12-20T09:00:00.000Z");
});


test("cancels an assigned pending task with optimistic concurrency, activity and audit", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, {
    enquiryId: "enquiry-a", title: "Call customer", dueAt: "2026-12-27T09:00:00Z"
  });
  const cancelled = await f.service.cancelTask(owner, { taskId: task.id, expectedVersion: 1 });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.completedAt, null);
  assert.equal(cancelled.version, 2);
  assert.equal(f.activity.at(-1).eventType, "follow_up_task.cancelled");
  assert.equal(f.audit.at(-1).action, "follow_up_task.cancelled");
  await assert.rejects(
    f.service.cancelTask(owner, { taskId: task.id, expectedVersion: 2 }),
    error => error.code === "TASK_NOT_OPEN"
  );
});

test("cancellation rejects stale versions, unassigned actors and cross-tenant access", async () => {
  const f = fixture();
  const task = await f.service.createTask(owner, {
    enquiryId: "enquiry-a", title: "Call customer", dueAt: "2026-12-27T09:00:00Z"
  });
  await assert.rejects(
    f.service.cancelTask(owner, { taskId: task.id, expectedVersion: 2 }),
    error => error.code === "VERSION_CONFLICT"
  );
  await assert.rejects(
    f.service.cancelTask(teamMember, { taskId: task.id, expectedVersion: 1 }),
    error => error.code === "FORBIDDEN"
  );
  await assert.rejects(
    f.service.cancelTask(otherTenant, { taskId: task.id, expectedVersion: 1 }),
    error => error.code === "NOT_FOUND"
  );
  assert.equal(f.activity.filter(row => row.eventType === "follow_up_task.cancelled").length, 0);
  assert.equal(f.audit.filter(row => row.action === "follow_up_task.cancelled").length, 0);
});

test('rejects unsafe task versions before completion or cancellation writes', async () => {
  const f = fixture();
  for (const expectedVersion of [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, 1.5, '1']) {
    for (const operation of ['completeTask', 'cancelTask']) {
      await assert.rejects(f.service[operation](owner, { taskId: 'generated-1', expectedVersion }), error => error.code === 'VERSION_REQUIRED');
    }
  }
  assert.deepEqual(f.calls, []);
});


test("activity and audit records never copy free-text task titles or descriptions", async () => {
  const f = fixture();
  const title = "PRIVATE CUSTOMER DETAILS — 07123 456789";
  const description = "Sensitive enquiry notes that must stay on the task record";
  const task = await f.service.createTask(owner, {
    enquiryId: "enquiry-a", title, description, dueAt: "2026-12-27T09:00:00Z"
  });
  assert.equal(task.title, title);
  assert.equal(task.description, description);
  assert.equal(f.activity[0].summary, "Follow-up task created");
  assert.equal(JSON.stringify(f.activity).includes(title), false);
  assert.equal(JSON.stringify(f.audit).includes(title), false);
  await f.service.completeTask(owner, { taskId: task.id, expectedVersion: 1 });
  assert.equal(f.activity.at(-1).summary, "Follow-up task completed");
  assert.equal(JSON.stringify(f.activity).includes(title), false);
  await f.service.cancelTask(owner, { taskId: (await f.service.createTask(owner, {
    enquiryId: "enquiry-a", title, dueAt: "2026-12-28T09:00:00Z"
  })).id, expectedVersion: 1 });
  assert.equal(f.activity.at(-1).summary, "Follow-up task cancelled");
  assert.equal(JSON.stringify(f.activity).includes(title), false);
});
