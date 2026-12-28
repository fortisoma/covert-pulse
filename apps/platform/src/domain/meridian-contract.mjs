// Proposed COVERT PULSE boundary, not a canonical MERIDIAN protocol.
const required = (value, name) => {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(name + ' required');
  return value.trim();
};

// Opaque keys are never normalized: reject ambiguous surrounding whitespace.
const requireOpaqueKey = value => {
  if (typeof value !== 'string' || !value || value !== value.trim()) throw new TypeError('idempotencyKey invalid');
  return value;
};

export function createMeridianEnquiryCommand({ tenantId, actorId, enquiryId, expectedVersion, idempotencyKey, action }) {
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new TypeError('expectedVersion invalid');
  if (!['contact', 'follow_up', 'quote'].includes(action)) throw new TypeError('action invalid');
  return Object.freeze({ contractVersion: 1, tenantId: required(tenantId, 'tenantId'), actorId: required(actorId, 'actorId'), enquiryId: required(enquiryId, 'enquiryId'), expectedVersion, idempotencyKey: requireOpaqueKey(idempotencyKey), action });
}
