-- Trusted, read-only identity-to-membership lookup before tenant RLS context exists.
-- The function owner is a NOLOGIN, BYPASSRLS role with SELECT on only the
-- three identity/membership columns needed by this function. Application
-- connections receive EXECUTE on the function, never membership-table bypass.

BEGIN;

ALTER TABLE app_users
  ADD COLUMN auth_issuer text NOT NULL DEFAULT 'legacy-unconfigured'
  CHECK (length(btrim(auth_issuer)) BETWEEN 1 AND 500);

ALTER TABLE app_users
  DROP CONSTRAINT app_users_auth_subject_key;

ALTER TABLE app_users
  ADD CONSTRAINT app_users_auth_identity_unique UNIQUE (auth_issuer, auth_subject);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'covert_pulse_identity_lookup_owner') THEN
    CREATE ROLE covert_pulse_identity_lookup_owner
      NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    ALTER ROLE covert_pulse_identity_lookup_owner BYPASSRLS;
  ELSE
    IF (SELECT rolcanlogin OR rolsuper OR NOT rolbypassrls
        FROM pg_roles WHERE rolname = 'covert_pulse_identity_lookup_owner') THEN
      RAISE EXCEPTION 'covert_pulse_identity_lookup_owner has unsafe role attributes';
    END IF;
  END IF;
END
$$;

GRANT USAGE, CREATE ON SCHEMA public TO covert_pulse_identity_lookup_owner;
GRANT SELECT (id, auth_issuer, auth_subject) ON app_users TO covert_pulse_identity_lookup_owner;
GRANT SELECT (tenant_id, user_id, role, status) ON tenant_memberships TO covert_pulse_identity_lookup_owner;
GRANT SELECT (id, status) ON tenants TO covert_pulse_identity_lookup_owner;

CREATE FUNCTION public.resolve_active_tenant_membership(
  p_issuer text,
  p_subject text,
  p_tenant_id uuid
)
RETURNS TABLE (user_id uuid, tenant_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
SET row_security = off
AS $function$
  SELECT identity.id, membership.tenant_id, membership.role
  FROM public.app_users AS identity
  JOIN public.tenant_memberships AS membership
    ON membership.user_id = identity.id
  JOIN public.tenants AS tenant
    ON tenant.id = membership.tenant_id
  WHERE identity.auth_issuer = p_issuer
    AND identity.auth_subject = p_subject
    AND membership.tenant_id = p_tenant_id
    AND membership.status = 'active'
    AND tenant.status = 'active'
  LIMIT 1
$function$;

ALTER FUNCTION public.resolve_active_tenant_membership(text, text, uuid)
  OWNER TO covert_pulse_identity_lookup_owner;
REVOKE CREATE ON SCHEMA public FROM covert_pulse_identity_lookup_owner;

REVOKE ALL ON FUNCTION public.resolve_active_tenant_membership(text, text, uuid) FROM PUBLIC;

COMMIT;
