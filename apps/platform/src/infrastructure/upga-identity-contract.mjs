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

/**
 * Server-only composition gate for a separately governed UPGA identity resolver.
 *
 * This module validates the resolver's output and binds it to a COVERT PULSE
 * principal already verified by tenant-principal.mjs. It does not authenticate
 * a provider session, create identity mappings, derive authority, or issue a
 * PREMA database token. The injected resolver remains the trust authority and
 * must obtain its answer from the approved canonical identity source.
 */
export function createUpgaIdentityContractGate({ trustedResolver, clock = Date.now } = {}) {
  if (typeof trustedResolver?.resolveForPrincipal !== "function") {
    throw new TypeError("An approved trusted UPGA identity resolver is required.");
  }
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");

  return Object.freeze({
    async resolve({ principal, operation, requireHumanActor = false } = {}) {
      if (!isVerifiedTenantPrincipal(principal)) {
        throw fail("UPGA_IDENTITY_PRINCIPAL_UNVERIFIED", "A verified COVERT PULSE principal is required.");
      }
      if (typeof operation !== "string" || !operation.trim() || operation.length > 128) {
        throw fail("UPGA_IDENTITY_OPERATION_INVALID", "A controlled operation name is required.");
      }

      let result;
      try {
        result = await trustedResolver.resolveForPrincipal({
          principal,
          operation: operation.trim()
        });
      } catch {
        throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "The trusted identity authority is unavailable.");
      }

      if (!result || typeof result !== "object" || Array.isArray(result)) {
        throw fail("UPGA_IDENTITY_INVALID", "The trusted identity authority returned no valid mapping.");
      }
      if (result.mappingStatus !== "active" ||
          result.productTenantId !== principal.tenantId ||
          result.productUserId !== principal.userId) {
        throw fail("UPGA_IDENTITY_MAPPING_REJECTED", "The identity mapping is not active for this principal.");
      }

      const identity = {};
      for (const field of IDENTITY_FIELDS) {
        identity[field] = requiredOpaqueRef(result[field], field);
      }
      if (result.actorKind !== "human" && result.actorKind !== "agent" && result.actorKind !== "service") {
        throw fail("UPGA_IDENTITY_INVALID", "Trusted actor classification is invalid.");
      }
      if (requireHumanActor && result.actorKind !== "human") {
        throw fail("UPGA_HUMAN_ACTOR_REQUIRED", "This operation requires an authenticated human actor.");
      }
      if (typeof result.mappingVersion !== "string" || !result.mappingVersion.trim() ||
          typeof result.provenanceRef !== "string" || !result.provenanceRef.trim()) {
        throw fail("UPGA_IDENTITY_INVALID", "Mapping version and provenance are required.");
      }

      const now = clock();
      if (typeof now !== "number" || !Number.isFinite(now) || now < 0) {
        throw fail("IDENTITY_AUTHORITY_UNAVAILABLE", "Trusted time is unavailable.");
      }
      const effectiveAt = timestamp(result.effectiveAt, "effectiveAt");
      const expiresAt = timestamp(result.expiresAt, "expiresAt");
      if (effectiveAt > now || expiresAt <= now || expiresAt <= effectiveAt) {
        throw fail("UPGA_IDENTITY_MAPPING_STALE", "The identity mapping is not currently effective.");
      }

      const decision = result.authorityDecision;
      if (!decision || decision.allowed !== true ||
          decision.operation !== operation.trim() ||
          decision.authorityRef !== identity.authorityRef ||
          decision.scopeRef !== identity.scopeRef) {
        throw fail("UPGA_IDENTITY_AUTHORITY_REJECTED", "The canonical authority does not permit this operation.");
      }

      const context = Object.freeze({
        ...identity,
        actorKind: result.actorKind,
        operation: operation.trim(),
        mappingVersion: result.mappingVersion.trim(),
        provenanceRef: result.provenanceRef.trim(),
        effectiveAt,
        expiresAt
      });
      trustedContexts.add(context);
      return context;
    }
  });
}

export function isVerifiedUpgaIdentityContext(value) {
  return Boolean(value && typeof value === "object" && trustedContexts.has(value));
}
