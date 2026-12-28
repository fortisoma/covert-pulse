import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeridianEnquiryCommand } from './meridian-contract.mjs';

const valid = { tenantId: 'tenant-1', actorId: 'actor-1', enquiryId: 'enquiry-1', expectedVersion: 1, idempotencyKey: 'request-1', action: 'follow_up' };

test('projects only approved fields and freezes command', () => {
  const result = createMeridianEnquiryCommand({ ...valid, role: 'admin', extra: true });
  assert.deepEqual(result, { contractVersion: 1, ...valid });
  assert.ok(Object.isFrozen(result));
});

test('rejects missing tenant, actor, enquiry and idempotency', () => {
  for (const field of ['tenantId', 'actorId', 'enquiryId', 'idempotencyKey']) {
    assert.throws(() => createMeridianEnquiryCommand({ ...valid, [field]: ' ' }), TypeError);
  }
});

test('rejects invalid versions and actions', () => {
  for (const expectedVersion of [0, -1, 1.5, '1', NaN]) {
    assert.throws(() => createMeridianEnquiryCommand({ ...valid, expectedVersion }), TypeError);
  }
  assert.throws(() => createMeridianEnquiryCommand({ ...valid, action: 'delete' }), TypeError);
});

test('preserves opaque idempotency keys and rejects ambiguous surrounding whitespace', () => {
  const key = 'request:Case-Sensitive/1';
  assert.equal(createMeridianEnquiryCommand({ ...valid, idempotencyKey: key }).idempotencyKey, key);
  for (const idempotencyKey of [' request-1', 'request-1 ', '\trequest-1', 'request-1\n', '']) {
    assert.throws(() => createMeridianEnquiryCommand({ ...valid, idempotencyKey }), TypeError);
  }
});
