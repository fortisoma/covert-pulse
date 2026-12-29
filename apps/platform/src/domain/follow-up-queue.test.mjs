import test from "node:test";
import assert from "node:assert/strict";
import { buildFollowUpQueue } from "./follow-up-queue.mjs";

const tenantId = "tenant-a";
const asOf = new Date("2026-12-28T12:00:00Z");
const record = (id, status, nextActionAt, nextAction = "Contact customer") =>
  ({ id, tenantId, status, nextActionAt, nextAction });
const build = (enquiries, extra = {}) => buildFollowUpQueue({ tenantId, asOf, enquiries, ...extra });

test("returns overdue and exactly due active enquiries in deterministic order", () => {
  const input = [
    record("b", "quoted", "2026-12-28T12:00:00Z"),
    record("future", "follow_up", "2026-12-29T12:00:00Z"),
    record("old", "new", "2026-12-27T10:00:00Z"),
    record("a", "contacted", "2026-12-28T12:00:00.000Z"),
    record("won", "won", null),
    record("deferred", "deferred", null)
  ];
  const before = structuredClone(input);
  const result = build(input, { limit: 2 });
  assert.equal(result.totalDue, 3);
  assert.deepEqual(result.items.map(x => x.enquiryId), ["old", "a"]);
  assert.deepEqual(input, before);
  assert.ok(Object.isFrozen(result.items));
});

test("rejects foreign tenants and duplicate IDs even when records are not due", () => {
  assert.throws(() => build([{ ...record("x", "won", null), tenantId: "tenant-b" }]), /Cross-tenant/);
  assert.throws(() => build([record("x", "won", null), record("x", "lost", null)]), /duplicate/);
});

test("rejects malformed dates, missing actions and unknown statuses", () => {
  for (const value of ["", "2026-02-30T12:00:00Z", "2026-12-28T12:00:00+01:00", undefined]) {
    assert.throws(() => build([record("x", "quoted", value)]), /timestamp/);
  }
  assert.throws(() => build([record("x", "quoted", "2026-12-27T12:00:00Z", "")]), /actionable/);
  assert.throws(() => build([record("x", "unknown", null)]), /status/);
});

test("requires an explicit valid clock and bounded result size", () => {
  assert.throws(() => build([], { asOf: "2026-12-28T12:00:00Z" }), /asOf/);
  assert.throws(() => build([], { limit: 101 }), /limit/);
  assert.deepEqual(build([]), { totalDue: 0, items: [] });
});
