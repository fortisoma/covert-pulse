import { createMeridianEnquiryCommand } from './meridian-contract.mjs';

// Call only with the principal returned by the trusted authentication boundary.
// The verifier is injected so this module cannot mistake payload identity for authority.
export async function buildAuthorizedMeridianCommand({ principal, payload, authorize }) {
  if (typeof authorize !== 'function') throw new TypeError('authorize required');
  if (!principal || typeof principal.tenantId !== 'string' || !principal.tenantId.trim() || typeof principal.userId !== 'string' || !principal.userId.trim()) {
    throw new TypeError('verified principal required');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('payload required');
  const command = createMeridianEnquiryCommand({
    tenantId: principal.tenantId,
    actorId: principal.userId,
    enquiryId: payload.enquiryId,
    expectedVersion: payload.expectedVersion,
    idempotencyKey: payload.idempotencyKey,
    action: payload.action
  });
  const allowed = await authorize({ principal, tenantId: command.tenantId, enquiryId: command.enquiryId, action: command.action });
  if (allowed !== true) throw new Error('MERIDIAN_COMMAND_FORBIDDEN');
  return command;
}
