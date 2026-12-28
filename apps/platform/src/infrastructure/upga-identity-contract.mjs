import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

const IDENTITY_FIELDS = Object.freeze([
  "tenantId",
  "ownerRef",
  "principalRef",
  "actorRef",
  "authorityRef",
  "scopeRef"
]);
const trustedContexts = new WeakSet();

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  error.status = code === "IDENTITY_AUTHORITY_UNAVAILABLE" ? 503 : 403;
  return error;
}

function requiredOpaqueRef(value, field) {
  if (typeof value !== "string" || value.length > 512 || !value.trim()) {
    throw fail("UPGA_IDENTITY_INVALID", `Trusted identity ${field} is invalid.`);
  }
  return value.trim();
}

function timestamp(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw fail("UPGA_IDENTITY_INVALID", `Trusted identity ${field} is invalid.`);
  }
  return value;
}

function validateResult(result, principal, operation, requireHumanActor, clock, maxAgeMs) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw fail("UPGA_IDENTITY_INVALID", "The trusted identity authority returned no valid mapping.");
  }
  if (result.mappingStatus !== "active" ||
      result.productTenantId !== principal.tenantId ||
      result.productUserId !== principal.userId) {
    throw fail("UPGA_IDENTITY_MAPPING_REJECTED", "The identity mapping is not active for this principal.");
  }

  const identity = {};
  for (const field of IDENTITY_FIELDS) identity[field] = requiredOpaqueRef(result[field], field);

  if (!["human", "agent", "service"].includes(result.actorKind)) {
    throw fail("UPGA_IDENTITY_INVALID", "Trusted actor classification is invalid.");
  }
  if (requireHumanActor && result.actorKind !== "human") {
    throw fail("UPGA_HUMAN_ACTOR_REQUIRED", "This operation requires an authenticated human actor.");
  }

  const mappingVersion = requiredOpaqueRef(result.mappingVersion, "mappingVersion");
  const membershipVersion = requiredOpaqueRef(result.membershipVersion, "membershipVersion");
  const authorityVersion = requiredOpaqueRef(result.authorityVersion, "authorityVersion");
  const provenanceRef = requiredOpaqueRef(result.provenanceRef, "provenanceRef");

  const now = clock();
  if (typeof now !== "number" || !Number.isFinite(now) || now < 0) {
    throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "Trusted time is unavailable.");
  }
  const effectiveAt = timestamp(result.effectiveAt, "effectiveAt");
  const expiresAt = timestamp(result.expiresAt, "expiresAt");
  const checkedAt = timestamp(result.checkedAt, "checkedAt");
  if (effectiveAt > now || expiresAt <= now || expiresAt <= effectiveAt) {
    throw fail("UPGA_IDENTITY_MAPPING_STALE", "The identity mapping is not currently effective.");
  }
  if (checkedAt > now || now - checkedAt > maxAgeMs) {
    throw fail("UPGA_IDENTITY_MAPPING_STALE", "The identity or authority check is too old.");
  }

  const decision = result.authorityDecision;
  if (!decision || decision.allowed !== true ||
      decision.operation !== operation ||
      decision.authorityRef !== identity.authorityRef ||
      decision.scopeRef !== identity.scopeRef ||
      decision.version !== authorityVersion) {
    throw fail("UPGA_IDENTITY_AUTHORITY_REJECTED", "The canonical authority does not permit this operation.");
  }

  return Object.freeze({
    ...identity,
    actorKind: result.actorKind,
    operation,
    mappingVersion,
    membershipVersion,
    authorityVersion,
    provenanceRef,
    effectiveAt,
    expiresAt,
    checkedAt
  });
}

function sameAuthoritySnapshot(left, right) {
  return IDENTITY_FIELDS.every(field => left[field] === right[field]) &&
    left.actorKind === right.actorKind &&
    left.operation === right.operation &&
    left.mappingVersion === right.mappingVersion &&
    left.membershipVersion === right.membershipVersion &&
    left.authorityVersion === right.authorityVersion &&
    left.provenanceRef === right.provenanceRef;
}

/**
 * Server-only composition gate for a separately governed UPGA identity resolver.
 *
 * resolve() supplies a short-lived preflight context. Protected work must call
 * revalidateInTransaction() immediately after opening its tenant transaction.
 * The injected adapter must read and lock/version-guard authoritative mapping,
 * membership and authority records through that exact transaction so revocation
 * or downgrade cannot race the protected write. This module does not provide
 * that database guarantee or issue a PREMA database token.
 */
export function createUpgaIdentityContractGate({
  trustedResolver,
  clock = Date.now,
  maxAgeMs = 5_000
} = {}) {
  if (typeof trustedResolver?.resolveForPrincipal !== "function") {
    throw new TypeError("An approved trusted UPGA identity resolver is required.");
  }
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");
  if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) {
    throw new TypeError("maxAgeMs must be a non-negative safe integer.");
  }

  return Object.freeze({
    async resolve({ principal, operation, requireHumanActor = false } = {}) {
      if (!isVerifiedTenantPrincipal(principal)) {
        throw fail("UPGA_IDENTITY_PRINCIPAL_UNVERIFIED", "A verified COVERT PULSE principal is required.");
      }
      if (typeof operation !== "string" || !operation.trim() || operation.length > 128) {
        throw fail("UPGA_IDENTITY_OPERATION_INVALID", "A controlled operation name is required.");
      }
      const canonicalOperation = operation.trim();
      let result;
      try {
        result = await trustedResolver.resolveForPrincipal({
          principal,
          operation: canonicalOperation
        });
      } catch {
        throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "The trusted identity authority is unavailable.");
      }
      const context = validateResult(
        result, principal, canonicalOperation, requireHumanActor, clock, maxAgeMs
      );
      trustedContexts.add(context);
      return context;
    },

    async revalidateInTransaction({ principal, context, tx } = {}) {
      if (!isVerifiedTenantPrincipal(principal) || !trustedContexts.has(context)) {
        throw fail("UPGA_IDENTITY_CONTEXT_UNVERIFIED", "A verified principal and UPGA context are required.");
      }
      if (!tx || typeof tx !== "object") {
        throw fail("UPGA_IDENTITY_TRANSACTION_REQUIRED", "An active trusted transaction is required.");
      }
      if (typeof trustedResolver.revalidateInTransaction !== "function") {
        throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "Transaction-bound identity revalidation is not configured.");
      }

      let result;
      try {
        result = await trustedResolver.revalidateInTransaction({
          principal,
          context,
          tx,
          operation: context.operation
        });
      } catch {
        throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "Transaction-bound identity revalidation failed.");
      }

      const current = validateResult(
        result, principal, context.operation, context.actorKind === "human", clock, maxAgeMs
      );
      if (!sameAuthoritySnapshot(context, current)) {
        throw fail("UPGA_IDENTITY_CONTEXT_STALE", "Membership, mapping or authority changed after preflight.");
      }
      return context;
    }
  });
}

export function isVerifiedUpgaIdentityContext(value) {
  return Boolean(value && typeof value === "object" && trustedContexts.has(value));
}
