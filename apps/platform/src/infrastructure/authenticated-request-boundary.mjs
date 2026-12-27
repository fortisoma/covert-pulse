import { createPostgresMembershipDirectory } from "./postgres-membership-directory.mjs";
import { createTenantPrincipalResolver } from "./tenant-principal.mjs";

export const SESSION_COOKIE_NAME = "__Host-cp_session";
export const SESSION_COOKIE_OPTIONS = Object.freeze({
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/"
});
export const WORKSPACE_SELECTION_HEADER = "x-cp-workspace-id";
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const SESSION_VALUE = /^[A-Za-z0-9._~+/=-]{1,4096}$/;
const PROTECTED_TABLES = [
  "app_users", "tenant_memberships", "tenants", "enquiries",
  "follow_up_tasks", "enquiry_activities", "audit_events", "quotes", "invoices", "invoice_payments", "invoice_payment_idempotency"
];

function boundaryError(message, code, status) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function readUniqueCookie(request, cookieName) {
  const header = request.headers.get("cookie") ?? "";
  let value;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== cookieName) continue;
    if (value !== undefined) {
      throw boundaryError("The session cookie is ambiguous.", "AUTHENTICATION_REQUIRED", 401);
    }
    value = part.slice(separator + 1).trim();
  }
  if (typeof value !== "string" || !SESSION_VALUE.test(value)) {
    throw boundaryError("A valid server session is required.", "AUTHENTICATION_REQUIRED", 401);
  }
  return value;
}

function assertSameOriginMutation(request, expectedOrigin) {
  const method = String(request.method ?? "GET").toUpperCase();
  if (SAFE_METHODS.has(method)) return;

  if (request.headers.get("origin") !== expectedOrigin) {
    throw boundaryError("The request origin is not trusted.", "CSRF_REJECTED", 403);
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    throw boundaryError("Cross-site state changes are not permitted.", "CSRF_REJECTED", 403);
  }
}

/**
 * Provider-neutral Next.js Request boundary.
 *
 * The session verifier is supplied by the eventual identity-provider adapter.
 * The browser may select a workspace using x-cp-workspace-id, but that value
 * is only a lookup hint: the verified issuer/subject and active PostgreSQL
 * membership determine the returned user, tenant and role.
 */
export function createPostgresAuthenticatedRequestBoundary({
  pool,
  sessionVerifier,
  expectedOrigin,
  cookieName = SESSION_COOKIE_NAME,
  clock = Date.now
} = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required.");
  }
  if (typeof sessionVerifier?.verify !== "function") {
    throw new TypeError("A provider-specific verified-session adapter is required.");
  }
  if (typeof expectedOrigin !== "string") {
    throw new TypeError("A trusted application origin is required.");
  }
  let trustedOrigin;
  try {
    const parsed = new URL(expectedOrigin);
    if (parsed.origin !== expectedOrigin || !["https:", "http:"].includes(parsed.protocol)) {
      throw new Error("non-canonical origin");
    }
    trustedOrigin = parsed.origin;
  } catch {
    throw new TypeError("expectedOrigin must be a canonical HTTP(S) origin without a path.");
  }
  if (typeof cookieName !== "string" || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(cookieName)) {
    throw new TypeError("cookieName is invalid.");
  }

  const membershipDirectory = createPostgresMembershipDirectory({ pool });
  const resolver = createTenantPrincipalResolver({ sessionVerifier, membershipDirectory, clock });

  return Object.freeze({
    async authenticate(request) {
      if (!request?.headers || typeof request.headers.get !== "function") {
        throw new TypeError("A server Request with headers is required.");
      }
      assertSameOriginMutation(request, trustedOrigin);
      const sessionToken = readUniqueCookie(request, cookieName);
      const requestedTenantId = request.headers.get(WORKSPACE_SELECTION_HEADER);
      return resolver.resolve({ sessionToken, requestedTenantId });
    }
  });
}

/**
 * Fail-closed startup/readiness check for the application database identity.
 * This verifies existing grants and role attributes; it does not provision
 * roles, change grants, or replace deployment-time database review.
 */
export async function assertPostgresRuntimeRole({ pool } = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required.");
  }
  const result = await pool.query(
    `SELECT
       role.rolname AS role_name,
       role.rolcanlogin AS can_login,
       role.rolsuper AS is_superuser,
       role.rolbypassrls AS bypasses_rls,
       role.rolcreatedb AS can_create_database,
       role.rolcreaterole AS can_create_roles,
       role.rolreplication AS can_replicate,
       EXISTS (
         SELECT 1 FROM pg_auth_members AS membership
         WHERE membership.member = role.oid
       ) AS has_any_role_membership,
       pg_has_role(role.oid, 'covert_pulse_identity_lookup_owner', 'MEMBER')
         AS member_of_identity_lookup_owner,
       has_schema_privilege(role.oid, 'public', 'USAGE') AS can_use_public_schema,
       has_schema_privilege(role.oid, 'public', 'CREATE') AS can_create_in_public_schema,
       has_function_privilege(
         role.oid,
         'public.resolve_active_tenant_membership(text,text,uuid)',
         'EXECUTE'
       ) AS can_resolve_membership,
       (
         WITH expected_privileges(table_name, privilege_name, expected) AS (
           VALUES
             ('app_users', 'SELECT', false),
             ('app_users', 'INSERT', false),
             ('app_users', 'UPDATE', false),
             ('app_users', 'DELETE', false),
             ('tenant_memberships', 'SELECT', true),
             ('tenant_memberships', 'INSERT', false),
             ('tenant_memberships', 'UPDATE', false),
             ('tenant_memberships', 'DELETE', false),
             ('tenants', 'SELECT', true),
             ('tenants', 'INSERT', false),
             ('tenants', 'UPDATE', false),
             ('tenants', 'DELETE', false),
             ('enquiries', 'SELECT', true),
             ('enquiries', 'INSERT', true),
             ('enquiries', 'UPDATE', true),
             ('enquiries', 'DELETE', false),
             ('follow_up_tasks', 'SELECT', true),
             ('follow_up_tasks', 'INSERT', true),
             ('follow_up_tasks', 'UPDATE', true),
             ('follow_up_tasks', 'DELETE', false),
             ('enquiry_activities', 'SELECT', true),
             ('enquiry_activities', 'INSERT', true),
             ('enquiry_activities', 'UPDATE', false),
             ('enquiry_activities', 'DELETE', false),
             ('audit_events', 'SELECT', false),
             ('audit_events', 'INSERT', true),
             ('audit_events', 'UPDATE', false),
             ('audit_events', 'DELETE', false),
             ('quotes', 'SELECT', true), ('quotes', 'INSERT', true),
             ('quotes', 'UPDATE', true), ('quotes', 'DELETE', false),
             ('invoices', 'SELECT', true), ('invoices', 'INSERT', true),
             ('invoices', 'UPDATE', true), ('invoices', 'DELETE', false),
             ('invoice_payments', 'SELECT', true), ('invoice_payments', 'INSERT', true),
             ('invoice_payments', 'UPDATE', false), ('invoice_payments', 'DELETE', false),
             ('invoice_payment_idempotency', 'SELECT', true), ('invoice_payment_idempotency', 'INSERT', true),
             ('invoice_payment_idempotency', 'UPDATE', true), ('invoice_payment_idempotency', 'DELETE', false)
         )
         SELECT bool_and(
           has_table_privilege(
             role.oid,
             format('public.%I', table_name),
             privilege_name
           ) = expected
         )
         FROM expected_privileges
       ) AS table_privileges_match,
       (
         WITH protected_tables(table_name) AS (
           VALUES
             ('app_users'), ('tenant_memberships'), ('tenants'), ('enquiries'),
             ('follow_up_tasks'), ('enquiry_activities'), ('audit_events'), ('quotes'),
             ('invoices'), ('invoice_payments'), ('invoice_payment_idempotency')
         )
         SELECT bool_and(
           NOT has_table_privilege(role.oid, format('public.%I', table_name), 'TRUNCATE')
           AND NOT has_table_privilege(role.oid, format('public.%I', table_name), 'REFERENCES')
           AND NOT has_table_privilege(role.oid, format('public.%I', table_name), 'TRIGGER')
         )
         FROM protected_tables
       ) AS no_elevated_table_privileges,
       EXISTS (
         SELECT 1
         FROM pg_class AS relation
         JOIN pg_namespace AS schema ON schema.oid = relation.relnamespace
         WHERE schema.nspname = 'public'
           AND relation.relname = ANY($1::text[])
           AND pg_has_role(role.oid, relation.relowner, 'MEMBER')
       ) AS owns_or_inherits_protected_tables
     FROM pg_roles AS role
     WHERE role.rolname = current_user`,
    [PROTECTED_TABLES]
  );
  const role = result?.rows?.[0];
  const safe = role &&
    role.can_login === true &&
    role.is_superuser === false &&
    role.bypasses_rls === false &&
    role.can_create_database === false &&
    role.can_create_roles === false &&
    role.can_replicate === false &&
    role.has_any_role_membership === false &&
    role.member_of_identity_lookup_owner === false &&
    role.can_use_public_schema === true &&
    role.can_create_in_public_schema === false &&
    role.can_resolve_membership === true &&
    role.table_privileges_match === true &&
    role.no_elevated_table_privileges === true &&
    role.owns_or_inherits_protected_tables === false;
  if (!safe) {
    throw boundaryError(
      "The PostgreSQL runtime identity does not satisfy the least-privilege contract.",
      "DATABASE_RUNTIME_ROLE_UNSAFE",
      503
    );
  }
  return Object.freeze({ roleName: role.role_name, verified: true });
}
