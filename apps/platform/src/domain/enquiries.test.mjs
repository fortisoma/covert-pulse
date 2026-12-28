import test from "node:test";
import assert from "node:assert/strict";
import { createEnquiryService, DomainError } from "./enquiries.mjs";

function fixture() {
  const records = new Map();
  const audit = [];
  const activity = [];
  const repository = {
    async withTenantTransaction(principal, work) {
      const tenantId = principal.tenantId;
      const tx = {
        async insertEnquiry(record) {
          assert.equal(record.tenantId, tenantId);
          records.set(record.id, { ...record });
        },
        async getEnquiry(id) {
          const record = records.get(id);
          return record?.tenantId === tenantId ? { ...record } : null;
        },
        async listEnquiries({ status, limit }) {
          return [...records.values()]
            .filter(record => record.tenantId === tenantId && (!status || record.status === status))
            .slice(0, limit).map(record => ({ ...record }));
        },
        async updateEnquiry(id, expectedVersion, patch) {
          const record = records.get(id);
          if (!record || record.tenantId !== tenantId || record.version !== expectedVersion) return null;
          const updated = { ...record, ...patch };
          records.set(id, updated);
          return { ...updated };
        },
        async appendActivity(event) {
          assert.equal(event.tenantId, tenantId);
          activity.push({ ...event });
        },
        async appendAudit(event) {
          assert.equal(event.tenantId, tenantId);
          audit.push({ ...event });
        }
      };
      return work(tx);
    }
  };
  let id = 0;
  const service = createEnquiryService({
    repository,
    clock: () => new Date("2026-12-26T12:00:00.000Z"),
    idFactory: () => "id-" + (++id)
  });
  return { service, records, audit, activity };
}

const ownerA = { userId: "user-a", tenantId: "tenant-a", role: "tenant_owner" };
const ownerB = { userId: "user-b", tenantId: "tenant-b", role: "tenant_owner" };

test("creates an enquiry in the principal tenant and writes an audit event", async () => {
  const { service, audit, activity } = fixture();
  const created = await service.create(ownerA, {
    contactName: "Alex Morgan", email: "alex@example.test", source: "website"
  });
  assert.equal(created.tenantId, "tenant-a");
  assert.equal(created.status, "new");
  assert.equal(created.version, 1);
  assert.equal(activity[0].eventType, "enquiry.created");
  assert.equal(activity[0].actorUserId, ownerA.userId);
  assert.equal(activity[0].summary, "Enquiry created");
  assert.equal(activity[0].summary.includes(created.contactName), false);
  assert.equal(activity[0].metadata.source, "website");
  assert.equal(audit[0].action, "enquiry.created");
  assert.equal(audit[0].tenantId, "tenant-a");
});

test("requires a contact method and validates user input", async () => {
  const { service } = fixture();
  await assert.rejects(
    service.create(ownerA, { contactName: "Alex Morgan" }),
    error => error instanceof DomainError && error.code === "CONTACT_METHOD_REQUIRED"
  );
  await assert.rejects(
    service.create(ownerA, { contactName: "  ", email: "a@example.test" }),
    error => error.code === "VALIDATION_ERROR"
  );
});

test("tenant B cannot read, list or change tenant A enquiries", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  await assert.rejects(service.get(ownerB, created.id), error => error.code === "NOT_FOUND");
  assert.deepEqual(await service.list(ownerB), []);
  await assert.rejects(
    service.transition(ownerB, { enquiryId: created.id, toStatus: "contacted", expectedVersion: 1 }),
    error => error.code === "NOT_FOUND"
  );
});

test("read-only members can read but cannot create or transition", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  const reader = { userId: "reader", tenantId: "tenant-a", role: "read_only" };
  assert.equal((await service.get(reader, created.id)).id, created.id);
  await assert.rejects(
    service.create(reader, { contactName: "Sam", email: "s@example.test" }),
    error => error.code === "FORBIDDEN"
  );
  await assert.rejects(
    service.transition(reader, { enquiryId: created.id, toStatus: "contacted", expectedVersion: 1 }),
    error => error.code === "FORBIDDEN"
  );
});

test("status transitions are constrained, versioned and audited", async () => {
  const { service, audit, activity } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  const updated = await service.transition(ownerA, {
    enquiryId: created.id, toStatus: "contacted", expectedVersion: 1, nextAction: "Arrange a survey"
  });
  assert.equal(updated.status, "contacted");
  assert.equal(updated.version, 2);
  assert.equal(updated.nextAction, "Arrange a survey");
  assert.equal(audit.at(-1).metadata.from, "new");
  assert.equal(audit.at(-1).metadata.to, "contacted");
  assert.equal(activity.at(-1).eventType, "enquiry.status_changed");
  await assert.rejects(
    service.transition(ownerA, { enquiryId: created.id, toStatus: "new", expectedVersion: 2 }),
    error => error.code === "INVALID_TRANSITION"
  );
});

test("optimistic concurrency rejects stale writes", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  await service.transition(ownerA, { enquiryId: created.id, toStatus: "contacted", expectedVersion: 1 });
  await assert.rejects(
    service.transition(ownerA, { enquiryId: created.id, toStatus: "survey_required", expectedVersion: 1 }),
    error => error.code === "VERSION_CONFLICT"
  );
});

test("terminal outcomes clear next action and cannot be silently reopened", async () => {
  const { service } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  await service.transition(ownerA, { enquiryId: created.id, toStatus: "contacted", expectedVersion: 1 });
  await service.transition(ownerA, { enquiryId: created.id, toStatus: "won", expectedVersion: 2 });
  const won = await service.get(ownerA, created.id);
  assert.equal(won.nextAction, null);
  await assert.rejects(
    service.transition(ownerA, { enquiryId: created.id, toStatus: "new", expectedVersion: 3 }),
    error => error.code === "INVALID_TRANSITION"
  );
});


test("explicit null clears obsolete follow-up while omitted fields preserve it", async () => {
  const { service, audit, activity } = fixture();
  const created = await service.create(ownerA, { contactName: "Alex", email: "a@example.test" });
  const contacted = await service.transition(ownerA, {
    enquiryId: created.id, toStatus: "contacted", expectedVersion: 1,
    nextAction: "Chase quote", nextActionAt: "2026-12-29T10:00:00Z"
  });
  const quoted = await service.transition(ownerA, {
    enquiryId: created.id, toStatus: "quoted", expectedVersion: contacted.version
  });
  assert.equal(quoted.nextAction, "Chase quote");
  assert.equal(quoted.nextActionAt, "2026-12-29T10:00:00.000Z");
  const updated = await service.transition(ownerA, {
    enquiryId: created.id, toStatus: "follow_up", expectedVersion: quoted.version,
    nextAction: "Await customer reply", nextActionAt: null
  });
  assert.equal(updated.nextAction, "Await customer reply");
  assert.equal(updated.nextActionAt, null);
  assert.equal(updated.version, 4);
  assert.equal(audit.at(-1).metadata.version, 4);
  assert.equal(activity.at(-1).metadata.version, 4);
  const cleared = await service.transition(ownerA, {
    enquiryId: created.id, toStatus: "quoted", expectedVersion: updated.version,
    nextAction: null
  });
  assert.equal(cleared.nextAction, null);
  assert.equal(cleared.nextActionAt, null);
});
