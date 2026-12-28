import test from 'node:test';
import assert from 'node:assert/strict';
import { createMeridianEnquiryCommand } from './meridian-contract.mjs';

const command = Object.freeze({ tenantId: 'tenant-a', actorId: 'actor-a', enquiryId: 'enquiry-a', expectedVersion: 7, idempotencyKey: 'request-a', action: 'contact' });

test('preserves concurrency and idempotency identifiers without mutating input', () => {
  const output = createMeridianEnquiryCommand(command);
  assert.equal(output.expectedVersion, 7);
  assert.equal(output.idempotencyKey, 'request-a');
  assert.equal(command.expectedVersion, 7);
  assert.throws(() => { output.expectedVersion = 8; }, TypeError);
});

test('rejects role and tenant escalation through unapproved fields', () => {
  const output = createMeridianEnquiryCommand({ ...command, role: 'admin', targetTenantId: 'tenant-b' });
  assert.equal(output.tenantId, 'tenant-a');
  assert.equal(Object.hasOwn(output, 'role'), false);
  assert.equal(Object.hasOwn(output, 'targetTenantId'), false);
});

test('accepts only the explicitly enumerated commercial actions', () => {
  for (const action of ['contact', 'follow_up', 'quote']) {
    assert.equal(createMeridianEnquiryCommand({ ...command, action }).action, action);
  }
  for (const action of ['Contact', ' contact ', '', null, undefined]) {
    assert.throws(() => createMeridianEnquiryCommand({ ...command, action }), TypeError);
  }
});

test('normalizes identifiers but does not treat them as authorization', () => {
  const output = createMeridianEnquiryCommand({ ...command, tenantId: ' tenant-a ', actorId: ' actor-a ' });
  assert.equal(output.tenantId, 'tenant-a');
  assert.equal(output.actorId, 'actor-a');
  assert.equal(Object.hasOwn(output, 'authorized'), false);
});
