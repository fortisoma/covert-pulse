/**
 * Provider-neutral trust boundary between a verified identity session and a
 * tenant-scoped application principal.
 *
 * The session verifier is the only provider-specific adapter. It must verify
 * signature, issuer, audience, expiry and revocation/session state before
 * returning claims. The membership directory must resolve the external
 * (issuer, subject) pair to an internal user and an active tenant membership.
 *
 * A requested tenant ID is only a workspace-selection hint: it never grants
 * access. The active membership lookup is authoritative for user, tenant and
 * role. Never call this module with browser-provided identity claims.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member", "read_only"]);
const verifiedPrincipals = new WeakSet();

function requiredString(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw authenticationError(field + " is required.");
  }
  return value.trim();
}

function authenticationError(message, code = "AUTHENTICATION_REQUIRED") {
  const error = new Error(message);
  error.code = code;
  error.status = code === "FORBIDDEN" ? 403 : code === "SESSION_SERVICE_UNAVAILABLE" ? 503 : 401;
  return error;
}

export function isVerifiedTenantPrincipal(value) {
  return Boolean(value && typeof value === "object" && verifiedPrincipals.has(value));
}

/**
 * @param {{
 *   sessionVerifier: { verify(token: string): Promise<{issuer: string, subject: string, expiresAt: number}> }, // expiresAt is Unix epoch milliseconds
 *   membershipDirectory: { resolveActiveMembership(input: {issuer: string, subject: string, tenantId: string}): Promise<{userId: string, tenantId: string, role: string} | null> },
 *   clock?: () => number
 * }} options
 */
export function createTenantPrincipalResolver({ sessionVerifier, membershipDirectory, clock = Date.now }) {
  if (typeof sessionVerifier?.verify !== "function") {
    throw new TypeError("A verified-session adapter is required.");
  }
  if (typeof membershipDirectory?.resolveActiveMembership !== "function") {
    throw new TypeError("An active-membership directory is required.");
  }
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");

  return Object.freeze({
    async resolve({ sessionToken, requestedTenantId } = {}) {
      const token = requiredString(sessionToken, "sessionToken");
      const tenantId = requiredString(requestedTenantId, "requestedTenantId");
      if (!UUID.test(tenantId)) {
        throw authenticationError("A valid workspace selection is required.");
      }

      let claims;
      try {
        claims = await sessionVerifier.verify(token);
      } catch (error) {
        if (error?.code === "SESSION_STORE_UNAVAILABLE") {
          throw authenticationError(
            "The authentication service is temporarily unavailable.",
            "SESSION_SERVICE_UNAVAILABLE"
          );
        }
        throw authenticationError("The session is invalid or has expired.");
      }

      const issuer = claims?.issuer;
      const subject = claims?.subject;
      const expiresAt = claims?.expiresAt;
      const readTrustedTime = () => {
        let value;
        try {
          value = clock();
        } catch {
          throw authenticationError(
            "Authentication time validation is temporarily unavailable.",
            "SESSION_SERVICE_UNAVAILABLE"
          );
        }
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
          throw authenticationError(
            "Authentication time validation is temporarily unavailable.",
            "SESSION_SERVICE_UNAVAILABLE"
          );
        }
        return value;
      };
      const now = readTrustedTime();
      if (typeof issuer !== "string" || !issuer.trim() ||
          typeof subject !== "string" || !subject.trim() ||
          typeof expiresAt !== "number" || !Number.isFinite(expiresAt) ||
          expiresAt <= now) {
        throw authenticationError("The session is invalid or has expired.");
      }

      let membership;
      try {
        membership = await membershipDirectory.resolveActiveMembership({
          issuer: issuer.trim(),
          subject: subject.trim(),
          tenantId
        });
      } catch {
        throw authenticationError(
          "The authentication service is temporarily unavailable.",
          "SESSION_SERVICE_UNAVAILABLE"
        );
      }
      // Membership lookup can be slow. Re-check expiry immediately before
      // issuing the principal so a session that expires during that lookup
      // cannot reach the protected route.
      const finalNow = readTrustedTime();
      if (finalNow < now) {
        throw authenticationError(
          "Authentication time validation is temporarily unavailable.",
          "SESSION_SERVICE_UNAVAILABLE"
        );
      }
      if (expiresAt <= finalNow) {
        throw authenticationError("The session is invalid or has expired.");
      }
      if (!membership) {
        throw authenticationError("An active membership is required for this workspace.", "FORBIDDEN");
      }
      if (membership.tenantId !== tenantId ||
          typeof membership.userId !== "string" || !UUID.test(membership.userId) ||
          !ROLES.has(membership.role)) {
        throw authenticationError("The workspace membership could not be verified.", "FORBIDDEN");
      }

      const principal = Object.freeze({
        userId: membership.userId,
        tenantId: membership.tenantId,
        role: membership.role
      });
      verifiedPrincipals.add(principal);
      return principal;
    }
  });
}
