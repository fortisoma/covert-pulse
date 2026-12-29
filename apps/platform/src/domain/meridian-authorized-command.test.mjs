import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAuthorizedMeridianCommand } from './meridian-authorized-command.mjs';
const principal = { tenantId: 'tenant-a', userId: 'user-a' };
const payload = { tenantId: 'tenant-b', actorId: 'attacker', enquiryId: 'e1', expectedVersion: 2, idempotencyKey: 'k1', action: 'contact' };

test('uses authenticated identity, not payload identity', async () => {
  const result = await buildAuthorizedMeridianCommand({ principal, payload, authorize: async ({tenantId}) => tenantId === 'tenant-a' });
  assert.equal(result.tenantId, 'tenant-a');
  assert.equal(result.actorId, 'user-a');
});
test('fails closed for denied, indeterminate or unavailable authorization', async () => {
  for (const authorize of [async () => false, async () => undefined, async () => { throw new Error('unavailable'); }]) {
    await assert.rejects(buildAuthorizedMeridianCommand({ principal, payload, authorize }));
  }
  await assert.rejects(buildAuthorizedMeridianCommand({ principal: null, payload, authorize: async () => true }));
  await assert.rejects(buildAuthorizedMeridianCommand({ principal, payload }));
});

test('does not enumerate or read caller-controlled identity or unrelated fields', async () => {
  const hostile = { enquiryId: 'e1', expectedVersion: 2, idempotencyKey: 'k1', action: 'contact' };
  for (const key of ['tenantId', 'actorId', 'unrelated']) {
    Object.defineProperty(hostile, key, { enumerable: true, get() { throw new Error('unexpected read: ' + key); } });
  }
  const result = await buildAuthorizedMeridianCommand({ principal, payload: hostile, authorize: async () => true });
  assert.equal(result.tenantId, principal.tenantId);
  assert.equal(result.actorId, principal.userId);
  assert.equal('unrelated' in result, false);
});
