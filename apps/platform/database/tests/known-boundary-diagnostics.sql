-- COVERT PULSE known-boundary diagnostic (PostgreSQL 16).
--
-- PURPOSE: Reproduce two already-identified trust-boundary weaknesses against
-- the disposable fixtures created by tenant-isolation.sql. This is NOT a
-- security acceptance test and must NOT be interpreted as a passing security
-- proof. It intentionally succeeds only when the current weaknesses reproduce.
--
-- Run only in a disposable database after migrations 001-006 and
-- tenant-isolation.sql. The fixture IDs below are owned by that test script.
-- Example:
--   psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d covert_pulse_test \
--     -f apps/platform/database/tests/known-boundary-diagnostics.sql
--
-- No production credentials or customer data. All state changes are rolled
-- back. The script requires an administrative test connection and the
-- production-shaped fixture login role covert_pulse_test_runtime_guard.

BEGIN;

-- Diagnostic A: demonstrate that RLS currently permits direct business-table
-- access after tenant suspension, because the affected policies test active
-- membership but omit active parent-tenant status.
UPDATE public.tenants
SET status = 'suspended'
WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

SET LOCAL ROLE covert_pulse_test_runtime_guard;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);

DO $suspension_gap$
DECLARE
  relation_name text;
  visible_rows bigint;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'tenants',
    'tenant_memberships',
    'enquiries',
    'follow_up_tasks',
    'enquiry_activities',
    'audit_events',
    'quotes',
    'invoices',
    'invoice_payments',
    'invoice_payment_idempotency'
  ] LOOP
    -- A missing SQL grant is a separate, valid denial layer. In particular,
    -- the runtime role intentionally has no SELECT on audit_events.
    IF NOT has_table_privilege(current_user, format('public.%I', relation_name), 'SELECT') THEN
      RAISE NOTICE 'PRIVILEGE DENIAL: runtime role has no SELECT on %', relation_name;
      CONTINUE;
    END IF;

    EXECUTE format('SELECT count(*) FROM public.%I', relation_name)
      INTO visible_rows;
    IF visible_rows = 0 THEN
      RAISE EXCEPTION
        'suspension-gap reproduction did not occur for relation %; expected fixture rows to remain visible under current policies',
        relation_name;
    END IF;
    RAISE NOTICE 'KNOWN GAP REPRODUCED: suspended tenant can read % row(s) from %',
      visible_rows, relation_name;
  END LOOP;

  -- Read visibility is not the whole risk: prove a direct UPDATE also passes
  -- the current RLS policy for a suspended tenant. The outer transaction rolls
  -- this fixture mutation back.
  UPDATE public.enquiries
  SET summary = 'diagnostic: suspended-tenant write reproduction'
  WHERE id = 'aaaaaaaa-0000-4000-8000-000000000001';
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'suspension-gap write reproduction did not occur; expected suspended-tenant enquiry UPDATE to affect one fixture row';
  END IF;
  RAISE NOTICE
    'KNOWN GAP REPRODUCED: suspended tenant can UPDATE its enquiry through the runtime role';
END
$suspension_gap$;

-- Diagnostic B: isolate the two caller-controlled identity components.
-- Each one-sided substitution deliberately combines a tenant and user that
-- do not have an active membership together. The current membership predicate
-- should therefore return no business rows. This is a diagnostic control, not
-- proof that either GUC is authenticated.
SELECT set_config('app.tenant_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
DO $tenant_only_substitution$
DECLARE visible_rows bigint;
BEGIN
  SELECT count(*) INTO visible_rows FROM public.enquiries;
  IF visible_rows <> 0 THEN
    RAISE EXCEPTION
      'one-sided tenant substitution unexpectedly exposed % Tenant B enquiry row(s) for Tenant A user context',
      visible_rows;
  END IF;
  RAISE NOTICE
    'CONTROL CONFIRMED: changing only tenant context to Tenant B does not expose Tenant B enquiries for Tenant A user';
END
$tenant_only_substitution$;

SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);
DO $user_only_substitution$
DECLARE visible_rows bigint;
BEGIN
  SELECT count(*) INTO visible_rows FROM public.enquiries;
  IF visible_rows <> 0 THEN
    RAISE EXCEPTION
      'one-sided user substitution unexpectedly exposed % Tenant A enquiry row(s) for Tenant B user context',
      visible_rows;
  END IF;
  RAISE NOTICE
    'CONTROL CONFIRMED: changing only user context to Tenant B user does not expose Tenant A enquiries for Tenant A tenant';
END
$user_only_substitution$;

-- Replacing both components with a valid pair demonstrates the actual
-- weakness: the shared runtime role can choose a different valid principal
-- context when it controls both custom settings.
SELECT set_config('app.tenant_id', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
SELECT set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);

DO $identity_substitution$
DECLARE
  visible_enquiries bigint;
  visible_invoices bigint;
BEGIN
  SELECT count(*) INTO visible_enquiries FROM public.enquiries;
  SELECT count(*) INTO visible_invoices FROM public.invoices;

  IF visible_enquiries = 0 OR visible_invoices = 0 THEN
    RAISE EXCEPTION
      'identity-substitution reproduction did not occur; expected Tenant B fixture records to be visible after caller-set GUC replacement';
  END IF;

  RAISE NOTICE
    'KNOWN GAP REPRODUCED: runtime SQL role substituted a valid tenant/user pair and read % enquiry row(s), % invoice row(s)',
    visible_enquiries, visible_invoices;

  -- Prove that the same caller-controlled context also authorises a write
  -- against Tenant B while this connection originally represented Tenant A.
  UPDATE public.enquiries
  SET summary = 'diagnostic: cross-tenant context substitution write'
  WHERE id = 'bbbbbbbb-0000-4000-8000-000000000001';
  IF NOT FOUND THEN
    RAISE EXCEPTION
      'identity-substitution write reproduction did not occur; expected Tenant B enquiry UPDATE after caller-set GUC replacement';
  END IF;
  RAISE NOTICE
    'KNOWN GAP REPRODUCED: runtime SQL role substituted Tenant B context and UPDATEd a Tenant B enquiry';
END
$identity_substitution$;

ROLLBACK;
RESET ROLE;

\echo 'DIAGNOSTIC COMPLETE: known weaknesses were reproduced in a disposable database. This is not a security pass.'
