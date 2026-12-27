-- B8 disposable PostgreSQL database-API boundary prototype.
-- Uses synthetic rows and disposable NOLOGIN roles in the CI service database.
-- This proves privilege-boundary behaviour only; GUC provenance remains a
-- deliberately reproduced negative control, not an authenticated identity.

\set ON_ERROR_STOP on

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'b8_api_owner') THEN
    CREATE ROLE b8_api_owner NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'b8_runtime') THEN
    CREATE ROLE b8_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$roles$;

GRANT USAGE ON SCHEMA public TO b8_api_owner, b8_runtime;
GRANT SELECT ON public.enquiries, public.tenant_memberships TO b8_api_owner;

INSERT INTO public.tenants (id, name, status)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'B8 synthetic tenant A', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B8 synthetic tenant B', 'active')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, status = EXCLUDED.status;

INSERT INTO public.app_users (id, auth_subject, email, display_name)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'b8-user-a', 'b8-a@example.invalid', 'B8 User A'),
  ('22222222-2222-4222-8222-222222222222', 'b8-user-b', 'b8-b@example.invalid', 'B8 User B')
ON CONFLICT (id) DO UPDATE SET auth_subject = EXCLUDED.auth_subject,
  email = EXCLUDED.email, display_name = EXCLUDED.display_name;

INSERT INTO public.tenant_memberships (tenant_id, user_id, role, status)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'tenant_owner', 'active'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'tenant_owner', 'active')
ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status;

INSERT INTO public.enquiries (id, tenant_id, contact_name, phone, created_by)
VALUES
  ('eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'B8 Enquiry A', '00000000001', '11111111-1111-4111-8111-111111111111'),
  ('ebbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B8 Enquiry B', '00000000002', '22222222-2222-4222-8222-222222222222')
ON CONFLICT (id) DO UPDATE SET tenant_id = EXCLUDED.tenant_id,
  contact_name = EXCLUDED.contact_name, phone = EXCLUDED.phone, created_by = EXCLUDED.created_by;

CREATE OR REPLACE FUNCTION public.b8_read_enquiry(p_id uuid)
RETURNS TABLE (id uuid, tenant_id uuid, contact_name text)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET row_security = on
AS $function$
  SELECT e.id, e.tenant_id, e.contact_name
  FROM public.enquiries AS e
  WHERE e.id = p_id
$function$;

ALTER FUNCTION public.b8_read_enquiry(uuid) OWNER TO b8_api_owner;
REVOKE ALL ON FUNCTION public.b8_read_enquiry(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.b8_read_enquiry(uuid) TO b8_runtime;
REVOKE ALL PRIVILEGES ON TABLE public.enquiries FROM b8_runtime;
REVOKE ALL PRIVILEGES ON TABLE public.tenant_memberships FROM b8_runtime;
REVOKE ALL PRIVILEGES ON TABLE public.tenants FROM b8_runtime;
REVOKE ALL PRIVILEGES ON TABLE public.app_users FROM b8_runtime;

SET ROLE b8_runtime;
SET app.tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
SET app.user_id = '11111111-1111-4111-8111-111111111111';

DO $direct_sql_denied$
BEGIN
  BEGIN
    EXECUTE 'SELECT count(*) FROM public.enquiries';
    RAISE EXCEPTION 'B8 failure: direct SELECT unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B8 PASS: direct SELECT denied';
  END;
  BEGIN
    EXECUTE 'UPDATE public.enquiries SET contact_name = contact_name WHERE id = ''eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa''';
    RAISE EXCEPTION 'B8 failure: direct UPDATE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B8 PASS: direct UPDATE denied';
  END;
  BEGIN
    EXECUTE 'DELETE FROM public.enquiries WHERE id = ''eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa''';
    RAISE EXCEPTION 'B8 failure: direct DELETE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B8 PASS: direct DELETE denied';
  END;
  BEGIN
    EXECUTE 'TRUNCATE public.enquiries';
    RAISE EXCEPTION 'B8 failure: direct TRUNCATE unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'B8 PASS: direct TRUNCATE denied';
  END;
END
$direct_sql_denied$;

DO $api_positive$
DECLARE
  visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count
  FROM public.b8_read_enquiry('eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'B8 failure: granted database API did not return the caller tenant row';
  END IF;
  RAISE NOTICE 'B8 PASS: granted API function returned the tenant-scoped row';
END
$api_positive$;

-- Expected negative control: the API still trusts caller-settable GUCs.
-- This proves the procedure boundary is not, by itself, identity provenance.
SET app.tenant_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
SET app.user_id = '22222222-2222-4222-8222-222222222222';

DO $guc_negative_control$
DECLARE
  visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count
  FROM public.b8_read_enquiry('ebbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'B8 diagnostic changed: expected GUC substitution to reproduce the known identity gap';
  END IF;
  RAISE NOTICE 'B8 EXPECTED NEGATIVE CONTROL: direct table SQL is blocked, but GUC substitution still changes API visibility';
END
$guc_negative_control$;

RESET ROLE;
DROP FUNCTION public.b8_read_enquiry(uuid);
REVOKE SELECT ON public.enquiries, public.tenant_memberships FROM b8_api_owner;
DROP ROLE b8_runtime;
DROP ROLE b8_api_owner;
DELETE FROM public.enquiries WHERE id IN (
  'eaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'ebbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
);
DELETE FROM public.tenant_memberships WHERE user_id IN (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222'
);
DELETE FROM public.app_users WHERE id IN (
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222'
);
DELETE FROM public.tenants WHERE id IN (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
);

DO $complete$ BEGIN RAISE NOTICE 'B8 disposable database-API boundary prototype completed'; END $complete$;
