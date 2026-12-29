const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireText(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(field + " must be a non-empty string.");
  }
  return value.trim();
}

/**
 * Creates the provider-neutral identity directory adapter.
 *
 * The supplied pool must connect with an application role that has EXECUTE
 * on public.resolve_active_tenant_membership(text,text,uuid). It must not
 * connect as a superuser, table owner or BYPASSRLS role.
 */
export function createPostgresMembershipDirectory({ pool }) {
  if (typeof pool?.query !== "function") {
    throw new TypeError("A PostgreSQL pool with query() is required.");
  }

  return Object.freeze({
    async resolveActiveMembership({ issuer, subject, tenantId } = {}) {
      const trustedIssuer = requireText(issuer, "issuer");
      const trustedSubject = requireText(subject, "subject");
      const selectedTenantId = requireText(tenantId, "tenantId");
      if (trustedIssuer.length > 500 || trustedSubject.length > 500 || !UUID.test(selectedTenantId)) {
        throw new TypeError("Identity or tenant lookup parameters are invalid.");
      }

      const result = await pool.query(
        "SELECT user_id, tenant_id, role FROM public.resolve_active_tenant_membership($1, $2, $3)",
        [trustedIssuer, trustedSubject, selectedTenantId]
      );
      if (!Array.isArray(result?.rows) || result.rows.length > 1) {
        throw new Error("Identity directory returned an invalid membership result.");
      }
      const row = result.rows[0];
      if (!row) return null;
      return { userId: row.user_id, tenantId: row.tenant_id, role: row.role };
    }
  });
}
