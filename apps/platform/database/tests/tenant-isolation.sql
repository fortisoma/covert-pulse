-- Run after migrations 001 through 006 as a database administrator.
-- This script creates a disposable role and fixture rows in the CI database.
\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'covert_pulse_test_runtime') THEN
    CREATE ROLE covert_pulse_test_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO covert_pulse_test_runtime;
GRANT EXECUTE ON FUNCTION public.resolve_active_tenant_membership(text, text, uuid) TO covert_pulse_test_runtime;
GRANT SELECT ON tenants, app_users, tenant_memberships TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON enquiries TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON follow_up_tasks TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON enquiry_activities TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_events TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON quotes TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON invoices TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice_payments TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON invoice_payment_idempotency TO covert_pulse_test_runtime;


-- Separate LOGIN role mirrors the production runtime privilege contract.
-- The broader NOLOGIN fixture role above exists only for isolation and
-- append-only negative tests; it is not evidence of production grant parity.
DO $runtime_role$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles WHERE rolname = 'covert_pulse_test_runtime_guard'
  ) THEN
    CREATE ROLE covert_pulse_test_runtime_guard
      LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END
$runtime_role$;

GRANT USAGE ON SCHEMA public TO covert_pulse_test_runtime_guard;
GRANT EXECUTE ON FUNCTION public.resolve_active_tenant_membership(text, text, uuid)
  TO covert_pulse_test_runtime_guard;
GRANT SELECT ON tenants, tenant_memberships TO covert_pulse_test_runtime_guard;
GRANT SELECT, INSERT, UPDATE ON enquiries, follow_up_tasks, quotes, invoices
  TO covert_pulse_test_runtime_guard;
GRANT SELECT, INSERT ON enquiry_activities TO covert_pulse_test_runtime_guard;
GRANT INSERT ON audit_events TO covert_pulse_test_runtime_guard;
GRANT SELECT, INSERT ON invoice_payments TO covert_pulse_test_runtime_guard;
GRANT SELECT, INSERT, UPDATE ON invoice_payment_idempotency
  TO covert_pulse_test_runtime_guard;

-- Assert the exact table-privilege shape expected by assertPostgresRuntimeRole.
DO $runtime_role_check$
DECLARE
  role_oid oid;
  privilege_row record;
BEGIN
  SELECT oid INTO role_oid
  FROM pg_roles
  WHERE rolname = 'covert_pulse_test_runtime_guard';

  IF role_oid IS NULL THEN
    RAISE EXCEPTION 'runtime guard fixture role is missing';
  END IF;

  IF NOT (SELECT rolcanlogin AND NOT rolsuper AND NOT rolbypassrls
                 AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication
          FROM pg_roles WHERE oid = role_oid) THEN
    RAISE EXCEPTION 'runtime guard fixture role attributes are unsafe';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = role_oid) THEN
    RAISE EXCEPTION 'runtime guard fixture role has inherited role memberships';
  END IF;

  IF NOT has_schema_privilege(role_oid, 'public', 'USAGE')
     OR has_schema_privilege(role_oid, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'runtime guard fixture schema privileges are incorrect';
  END IF;

  IF NOT has_function_privilege(
    role_oid, 'public.resolve_active_tenant_membership(text,text,uuid)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'runtime guard fixture cannot execute the identity lookup';
  END IF;

  FOR privilege_row IN
    SELECT * FROM (VALUES
      ('app_users','SELECT',false), ('app_users','INSERT',false),
      ('app_users','UPDATE',false), ('app_users','DELETE',false),
      ('tenant_memberships','SELECT',true), ('tenant_memberships','INSERT',false),
      ('tenant_memberships','UPDATE',false), ('tenant_memberships','DELETE',false),
      ('tenants','SELECT',true), ('tenants','INSERT',false),
      ('tenants','UPDATE',false), ('tenants','DELETE',false),
      ('enquiries','SELECT',true), ('enquiries','INSERT',true),
      ('enquiries','UPDATE',true), ('enquiries','DELETE',false),
      ('follow_up_tasks','SELECT',true), ('follow_up_tasks','INSERT',true),
      ('follow_up_tasks','UPDATE',true), ('follow_up_tasks','DELETE',false),
      ('enquiry_activities','SELECT',true), ('enquiry_activities','INSERT',true),
      ('enquiry_activities','UPDATE',false), ('enquiry_activities','DELETE',false),
      ('audit_events','SELECT',false), ('audit_events','INSERT',true),
      ('audit_events','UPDATE',false), ('audit_events','DELETE',false),
      ('quotes','SELECT',true), ('quotes','INSERT',true),
      ('quotes','UPDATE',true), ('quotes','DELETE',false),
      ('invoices','SELECT',true), ('invoices','INSERT',true),
      ('invoices','UPDATE',true), ('invoices','DELETE',false),
      ('invoice_payments','SELECT',true), ('invoice_payments','INSERT',true),
      ('invoice_payments','UPDATE',false), ('invoice_payments','DELETE',false),
      ('invoice_payment_idempotency','SELECT',true),
      ('invoice_payment_idempotency','INSERT',true),
      ('invoice_payment_idempotency','UPDATE',true),
      ('invoice_payment_idempotency','DELETE',false)
    ) AS expected(table_name, privilege_name, expected_value)
  LOOP
    IF has_table_privilege(
      role_oid,
      format('public.%I', privilege_row.table_name),
      privilege_row.privilege_name
    ) IS DISTINCT FROM privilege_row.expected_value THEN
      RAISE EXCEPTION 'runtime privilege mismatch: %.%',
        privilege_row.table_name, privilege_row.privilege_name;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM (VALUES
      ('app_users'), ('tenant_memberships'), ('tenants'), ('enquiries'),
      ('follow_up_tasks'), ('enquiry_activities'), ('audit_events'), ('quotes'),
      ('invoices'), ('invoice_payments'), ('invoice_payment_idempotency')
    ) AS protected(table_name)
    WHERE has_table_privilege(role_oid, format('public.%I', table_name), 'TRUNCATE')
       OR has_table_privilege(role_oid, format('public.%I', table_name), 'REFERENCES')
       OR has_table_privilege(role_oid, format('public.%I', table_name), 'TRIGGER')
  ) THEN
    RAISE EXCEPTION 'runtime role has an elevated protected-table privilege';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_class AS relation
    JOIN pg_namespace AS schema ON schema.oid = relation.relnamespace
    WHERE schema.nspname = 'public'
      AND relation.relname = ANY(ARRAY[
        'app_users','tenant_memberships','tenants','enquiries',
        'follow_up_tasks','enquiry_activities','audit_events','quotes',
        'invoices','invoice_payments','invoice_payment_idempotency'
      ])
      AND pg_has_role(role_oid, relation.relowner, 'MEMBER')
  ) THEN
    RAISE EXCEPTION 'runtime role owns or inherits ownership of a protected table';
  END IF;
END
$runtime_role_check$;

INSERT INTO tenants (id, name) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Tenant A'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Tenant B');

INSERT INTO app_users (id, auth_issuer, auth_subject, email) VALUES
  ('11111111-1111-4111-8111-111111111111', 'https://identity.example.test', 'test-user-a', 'a@example.test'),
  ('22222222-2222-4222-8222-222222222222', 'https://identity.example.test', 'test-user-b', 'b@example.test');

INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'tenant_owner'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'tenant_owner');

-- Retained but revoked membership: foreign keys alone must not make this a valid assignee.
INSERT INTO tenant_memberships (tenant_id, user_id, role, status)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        '22222222-2222-4222-8222-222222222222', 'team_member', 'revoked');

INSERT INTO enquiries (id, tenant_id, contact_name, email, created_by) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A Contact', 'a-contact@example.test', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B Contact', 'b-contact@example.test', '22222222-2222-4222-8222-222222222222');
 
INSERT INTO quotes
  (id,tenant_id,enquiry_id,reference,description,amount_minor,status,issued_at,decided_at,created_by)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000010','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-0000-4000-8000-000000000001','A-Q-001','Office cleaning',12500,'accepted','2026-12-27T11:00:00Z','2026-12-27T11:30:00Z','11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000010','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'bbbbbbbb-0000-4000-8000-000000000001','B-Q-001','Office cleaning',25000,'accepted','2026-12-27T11:00:00Z','2026-12-27T11:30:00Z','22222222-2222-4222-8222-222222222222');

BEGIN;

INSERT INTO invoices
  (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,status,issued_at,created_by)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000020','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-0000-4000-8000-000000000001','aaaaaaaa-0000-4000-8000-000000000010',
   'A-INV-001','Office cleaning',12500,'issued','2026-12-27T12:00:00Z','11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000020','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'bbbbbbbb-0000-4000-8000-000000000001','bbbbbbbb-0000-4000-8000-000000000010',
   'B-INV-001','Office cleaning',25000,'issued','2026-12-27T12:00:00Z','22222222-2222-4222-8222-222222222222');

INSERT INTO invoice_payments
  (id,tenant_id,invoice_id,entry_type,amount_minor,reference,recorded_by,received_at)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000030','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-0000-4000-8000-000000000020','receipt',5000,'BANK-A-001',
   '11111111-1111-4111-8111-111111111111','2026-12-27T13:00:00Z'),
  ('bbbbbbbb-0000-4000-8000-000000000030','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'bbbbbbbb-0000-4000-8000-000000000020','receipt',10000,'BANK-B-001',
   '22222222-2222-4222-8222-222222222222','2026-12-27T13:00:00Z');

-- Keep invoice lifecycle state aligned with the committed receipt ledger.
UPDATE invoices
SET status='partially_paid', version=version+1
WHERE id IN (
  'aaaaaaaa-0000-4000-8000-000000000020',
  'bbbbbbbb-0000-4000-8000-000000000020'
);

COMMIT;

INSERT INTO invoice_payment_idempotency
  (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','receipt-a-001',repeat('a',64),'aaaaaaaa-0000-4000-8000-000000000020','receipt','11111111-1111-4111-8111-111111111111'),
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','refund-a-001',repeat('d',64),'aaaaaaaa-0000-4000-8000-000000000020','refund','11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','receipt-b-001',repeat('b',64),'bbbbbbbb-0000-4000-8000-000000000020','receipt','22222222-2222-4222-8222-222222222222');

INSERT INTO follow_up_tasks
  (id, tenant_id, enquiry_id, title, assigned_to_user_id, due_at, created_by)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000002', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-0000-4000-8000-000000000001', 'Call customer',
   '11111111-1111-4111-8111-111111111111', '2026-12-27T09:00:00Z',
   '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'bbbbbbbb-0000-4000-8000-000000000001', 'Call customer',
   '22222222-2222-4222-8222-222222222222', '2026-12-27T09:00:00Z',
   '22222222-2222-4222-8222-222222222222');

INSERT INTO enquiry_activities
  (id, tenant_id, enquiry_id, actor_user_id, activity_type, summary)
VALUES
  ('aaaaaaaa-0000-4000-8000-000000000003', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
   'aaaaaaaa-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111',
   'note.added', 'Initial contact recorded'),
  ('bbbbbbbb-0000-4000-8000-000000000003', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
   'bbbbbbbb-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222',
   'note.added', 'Initial contact recorded');


-- The production-shaped runtime role cannot grant, revoke or suspend authority.
-- Authority changes belong to a separately governed administrative path.
SET ROLE covert_pulse_test_runtime_guard;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
DO $runtime_authority_write_check$
BEGIN
  BEGIN
    UPDATE tenant_memberships
    SET status = 'revoked'
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      AND user_id = '11111111-1111-4111-8111-111111111111';
    RAISE EXCEPTION 'runtime role unexpectedly revoked a membership';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE tenant_memberships
    SET role = 'team_member'
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      AND user_id = '11111111-1111-4111-8111-111111111111';
    RAISE EXCEPTION 'runtime role unexpectedly changed a membership role';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    UPDATE tenants
    SET status = 'suspended'
    WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    RAISE EXCEPTION 'runtime role unexpectedly suspended a tenant';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO tenant_memberships (tenant_id, user_id, role)
    VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '22222222-2222-4222-8222-222222222222',
      'team_member'
    );
    RAISE EXCEPTION 'runtime role unexpectedly created a membership';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$runtime_authority_write_check$;
ROLLBACK;
RESET ROLE;

-- The application role can resolve only the requested active identity membership
-- through the fixed, read-only SECURITY DEFINER function; it cannot bypass RLS.
DO $identity_check$
BEGIN
  IF (SELECT rolcanlogin OR rolsuper OR NOT rolbypassrls
      FROM pg_roles WHERE rolname = 'covert_pulse_identity_lookup_owner') THEN
    RAISE EXCEPTION 'identity lookup owner must be NOLOGIN, non-superuser and BYPASSRLS';
  END IF;
  IF (SELECT rolcanlogin OR rolsuper OR rolbypassrls
      FROM pg_roles WHERE rolname = 'covert_pulse_test_runtime') THEN
    RAISE EXCEPTION 'application runtime role must be NOLOGIN, non-superuser and NOBYPASSRLS';
  END IF;
  IF has_table_privilege('covert_pulse_identity_lookup_owner', 'public.app_users', 'INSERT')
     OR has_table_privilege('covert_pulse_identity_lookup_owner', 'public.tenant_memberships', 'UPDATE')
     OR has_table_privilege('covert_pulse_identity_lookup_owner', 'public.tenants', 'DELETE') THEN
    RAISE EXCEPTION 'identity lookup owner has unexpected write privileges';
  END IF;
  IF has_schema_privilege('covert_pulse_identity_lookup_owner', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'identity lookup owner must not retain schema CREATE';
  END IF;
END
$identity_check$;

SET ROLE covert_pulse_test_runtime;
DO $identity_check$
DECLARE resolved record;
BEGIN
  SELECT * INTO resolved FROM public.resolve_active_tenant_membership(
    'https://identity.example.test', 'test-user-a',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  );
  IF NOT FOUND
     OR resolved.user_id IS DISTINCT FROM '11111111-1111-4111-8111-111111111111'::uuid
     OR resolved.tenant_id IS DISTINCT FROM 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid
     OR resolved.role IS DISTINCT FROM 'tenant_owner' THEN
    RAISE EXCEPTION 'identity lookup did not return the expected active membership';
  END IF;

  IF EXISTS (SELECT 1 FROM public.resolve_active_tenant_membership(
    'https://identity.example.test', 'test-user-b',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  )) THEN
    RAISE EXCEPTION 'identity lookup exposed a revoked membership';
  END IF;

  IF EXISTS (SELECT 1 FROM public.resolve_active_tenant_membership(
    'https://identity.example.test', 'test-user-a',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  )) THEN
    RAISE EXCEPTION 'identity lookup exposed a tenant without an active membership';
  END IF;
  SELECT * INTO resolved FROM public.resolve_active_tenant_membership(
    'https://identity.example.test', 'test-user-b',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  );
  IF NOT FOUND
     OR resolved.user_id IS DISTINCT FROM '22222222-2222-4222-8222-222222222222'::uuid
     OR resolved.tenant_id IS DISTINCT FROM 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'::uuid
     OR resolved.role IS DISTINCT FROM 'tenant_owner' THEN
    RAISE EXCEPTION 'identity lookup failed for the users own active tenant';
  END IF;

  IF EXISTS (SELECT 1 FROM public.resolve_active_tenant_membership(
    'https://wrong-issuer.example.test', 'test-user-a',
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  )) THEN
    RAISE EXCEPTION 'identity lookup ignored the issuer';
  END IF;
END
$identity_check$;
RESET ROLE;

SET ROLE covert_pulse_test_runtime;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);

DO $$
DECLARE visible_count integer;
BEGIN
  SELECT count(*) INTO visible_count FROM enquiries;
  IF visible_count <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 enquiry, saw %', visible_count;
  END IF;

  IF (SELECT count(*) FROM follow_up_tasks) <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 follow-up task';
  END IF;
  IF (SELECT count(*) FROM quotes) <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 quotation';
  END IF;
  IF (SELECT count(*) FROM invoices) <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 invoice';
  END IF;
  IF (SELECT count(*) FROM invoice_payments) <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 payment ledger entry';
  END IF;
  IF (SELECT count(*) FROM invoice_payment_idempotency) <> 2 THEN
    RAISE EXCEPTION 'tenant A expected 2 payment idempotency claims';
  END IF;
  IF (SELECT count(*) FROM enquiry_activities) <> 1 THEN
    RAISE EXCEPTION 'tenant A expected 1 enquiry activity';
  END IF;

  IF (SELECT count(*) FROM tenants) <> 1 THEN
    RAISE EXCEPTION 'tenant A must see only its own tenant metadata';
  END IF;

  IF (SELECT count(*) FROM app_users) <> 1 THEN
    RAISE EXCEPTION 'a user must see only their own identity record';
  END IF;

  IF EXISTS (
    SELECT 1 FROM enquiries
    WHERE id = 'bbbbbbbb-0000-4000-8000-000000000001'
  ) THEN
    RAISE EXCEPTION 'tenant A can read tenant B enquiry';
  END IF;

  BEGIN
    INSERT INTO follow_up_tasks
      (tenant_id, enquiry_id, title, assigned_to_user_id, due_at, created_by)
    VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000001',
      'Assign to revoked member',
      '22222222-2222-4222-8222-222222222222',
      '2026-12-27T09:00:00Z',
      '11111111-1111-4111-8111-111111111111'
    );
    RAISE EXCEPTION 'task assignment to revoked member unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO follow_up_tasks
      (tenant_id, enquiry_id, title, assigned_to_user_id, due_at, created_by)
    VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000001',
      'Spoof creator',
      '11111111-1111-4111-8111-111111111111',
      '2026-12-27T09:00:00Z',
      '22222222-2222-4222-8222-222222222222'
    );
    RAISE EXCEPTION 'task creation with spoofed creator unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO enquiry_activities
      (tenant_id, enquiry_id, actor_user_id, activity_type, summary)
    VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000001',
      '22222222-2222-4222-8222-222222222222',
      'note.added',
      'Spoof actor'
    );
    RAISE EXCEPTION 'activity insert with spoofed actor unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO invoice_payments
      (tenant_id, invoice_id, entry_type, amount_minor, recorded_by, received_at)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000020','receipt',7501,
      '11111111-1111-4111-8111-111111111111','2026-12-27T14:00:00Z');
    RAISE EXCEPTION 'overpayment ledger insert unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  BEGIN
    INSERT INTO invoice_payments
      (tenant_id, invoice_id, entry_type, amount_minor, reversal_of_payment_id, recorded_by, received_at)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000020','refund',5001,
      'aaaaaaaa-0000-4000-8000-000000000030',
      '11111111-1111-4111-8111-111111111111','2026-12-27T14:00:00Z');
    RAISE EXCEPTION 'refund above original receipt unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  BEGIN
    INSERT INTO invoice_payments
      (tenant_id, invoice_id, entry_type, amount_minor, reversal_of_payment_id, recorded_by, received_at)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000020','refund',100,
      'bbbbbbbb-0000-4000-8000-000000000030',
      '11111111-1111-4111-8111-111111111111','2026-12-27T14:00:00Z');
    RAISE EXCEPTION 'cross-invoice refund unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '23514' THEN
    NULL;
  END;

  BEGIN
    INSERT INTO invoice_payments
      (tenant_id, invoice_id, entry_type, amount_minor, recorded_by, received_at)
    VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'aaaaaaaa-0000-4000-8000-000000000020','receipt',100,
      '22222222-2222-4222-8222-222222222222','2026-12-27T14:00:00Z');
    RAISE EXCEPTION 'payment insert with spoofed recorder unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO enquiries (tenant_id, contact_name, email, created_by)
    VALUES (
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      'Cross tenant write',
      'bad@example.test',
      '11111111-1111-4111-8111-111111111111'
    );
    RAISE EXCEPTION 'cross-tenant insert unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
END
$$;
ROLLBACK;
RESET ROLE;

-- Audit events reject mutation even when the caller is tenant-scoped.
INSERT INTO audit_events (tenant_id, actor_user_id, entity_type, entity_id, action)
VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '11111111-1111-4111-8111-111111111111',
  'enquiry',
  'aaaaaaaa-0000-4000-8000-000000000001',
  'test.created'
);

SET ROLE covert_pulse_test_runtime;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
DO $$
BEGIN
  BEGIN
    UPDATE invoice_payments SET amount_minor = 1
    WHERE id = 'aaaaaaaa-0000-4000-8000-000000000030';
    RAISE EXCEPTION 'payment ledger update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
  UPDATE invoice_payment_idempotency SET payment_id = 'aaaaaaaa-0000-4000-8000-000000000030'
  WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND idempotency_key = 'receipt-a-001';
  BEGIN
    UPDATE invoice_payment_idempotency SET payment_id = 'aaaaaaaa-0000-4000-8000-000000000030'
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND idempotency_key = 'refund-a-001';
    RAISE EXCEPTION 'receipt was incorrectly accepted for a refund idempotency claim';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
  BEGIN
    UPDATE invoice_payment_idempotency SET request_hash = repeat('c',64)
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND idempotency_key = 'receipt-a-001';
    RAISE EXCEPTION 'payment idempotency payload mutation unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
  BEGIN
    DELETE FROM invoice_payment_idempotency
    WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' AND idempotency_key = 'receipt-a-001';
    RAISE EXCEPTION 'payment idempotency deletion unexpectedly succeeded';
  EXCEPTION WHEN insufficient_privilege OR SQLSTATE '55000' THEN
    NULL;
  END;
  BEGIN
    UPDATE audit_events SET action = 'tampered' WHERE action = 'test.created';
    RAISE EXCEPTION 'audit update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END
$$;
ROLLBACK;
RESET ROLE;


-- A mismatched tenant/user pair must not reveal tenant or membership metadata.
SET ROLE covert_pulse_test_runtime;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '22222222-2222-4222-8222-222222222222', true);
DO $$
BEGIN
  IF (SELECT count(*) FROM tenants) <> 0 THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed tenant metadata';
  END IF;
  IF (SELECT count(*) FROM tenant_memberships) <> 0 THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed membership metadata';
  END IF;
  IF (SELECT count(*) FROM app_users) <> 1 THEN
    RAISE EXCEPTION 'identity RLS must expose only the current user identity';
  END IF;
  IF EXISTS (SELECT 1 FROM enquiries) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed enquiry records';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_events) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed audit records';
  END IF;
  IF EXISTS (SELECT 1 FROM follow_up_tasks) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed follow-up tasks';
  END IF;
  IF EXISTS (SELECT 1 FROM enquiry_activities) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed enquiry activities';
  END IF;
  IF EXISTS (SELECT 1 FROM quotes) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed quotations';
  END IF;
  IF EXISTS (SELECT 1 FROM invoices) OR EXISTS (SELECT 1 FROM invoice_payments)
     OR EXISTS (SELECT 1 FROM invoice_payment_idempotency) THEN
    RAISE EXCEPTION 'mismatched tenant/user context exposed commercial records';
  END IF;
END
$$;
ROLLBACK;
RESET ROLE;

-- Missing transaction-local context must fail closed for every protected table.
SET ROLE covert_pulse_test_runtime;
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM tenants) THEN
    RAISE EXCEPTION 'tenant metadata visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM app_users) THEN
    RAISE EXCEPTION 'identity visible without user context';
  END IF;
  IF EXISTS (SELECT 1 FROM tenant_memberships) THEN
    RAISE EXCEPTION 'membership visible without tenant/user context';
  END IF;
  IF EXISTS (SELECT 1 FROM enquiries) THEN
    RAISE EXCEPTION 'enquiries visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_events) THEN
    RAISE EXCEPTION 'audit events visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM follow_up_tasks) THEN
    RAISE EXCEPTION 'follow-up tasks visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM enquiry_activities) THEN
    RAISE EXCEPTION 'enquiry activities visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM quotes) THEN
    RAISE EXCEPTION 'quotations visible without tenant context';
  END IF;
  IF EXISTS (SELECT 1 FROM invoices) OR EXISTS (SELECT 1 FROM invoice_payments)
     OR EXISTS (SELECT 1 FROM invoice_payment_idempotency) THEN
    RAISE EXCEPTION 'commercial records visible without tenant context';
  END IF;
END
$$;
ROLLBACK;
RESET ROLE;


-- A revoked membership loses access immediately, even with a matching tenant id.
UPDATE tenant_memberships
SET status = 'revoked'
WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  AND user_id = '11111111-1111-4111-8111-111111111111';

SET ROLE covert_pulse_test_runtime;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM enquiries) THEN
    RAISE EXCEPTION 'revoked member can still read enquiries';
  END IF;
  IF EXISTS (SELECT 1 FROM audit_events) THEN
    RAISE EXCEPTION 'revoked member can still read audit history';
  END IF;
  IF EXISTS (SELECT 1 FROM tenants) THEN
    RAISE EXCEPTION 'revoked member can still read tenant metadata';
  END IF;
  IF EXISTS (SELECT 1 FROM follow_up_tasks) THEN
    RAISE EXCEPTION 'revoked member can still read follow-up tasks';
  END IF;
  IF EXISTS (SELECT 1 FROM enquiry_activities) THEN
    RAISE EXCEPTION 'revoked member can still read enquiry activities';
  END IF;
  IF EXISTS (SELECT 1 FROM quotes) THEN
    RAISE EXCEPTION 'revoked member can still read quotations';
  END IF;
  IF EXISTS (SELECT 1 FROM invoices) OR EXISTS (SELECT 1 FROM invoice_payments)
     OR EXISTS (SELECT 1 FROM invoice_payment_idempotency) THEN
    RAISE EXCEPTION 'revoked member can still read commercial records';
  END IF;
END
$$;
ROLLBACK;
RESET ROLE;

-- Enquiry activity is immutable even for a tenant-scoped active member.
UPDATE tenant_memberships SET status = 'active'
WHERE tenant_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  AND user_id = '11111111-1111-4111-8111-111111111111';
SET ROLE covert_pulse_test_runtime;
BEGIN;
SELECT set_config('app.tenant_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
SELECT set_config('app.user_id', '11111111-1111-4111-8111-111111111111', true);
DO $$
BEGIN
  BEGIN
    UPDATE enquiry_activities SET summary = 'tampered'
    WHERE id = 'aaaaaaaa-0000-4000-8000-000000000003';
    RAISE EXCEPTION 'activity update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END
$$;
ROLLBACK;
RESET ROLE;
