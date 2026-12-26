-- Run after 001_initial_tenant_schema.sql as a database administrator.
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
GRANT SELECT ON tenants, app_users, tenant_memberships TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE ON enquiries TO covert_pulse_test_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON audit_events TO covert_pulse_test_runtime;

INSERT INTO tenants (id, name) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Tenant A'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Tenant B');

INSERT INTO app_users (id, auth_subject, email) VALUES
  ('11111111-1111-4111-8111-111111111111', 'test-user-a', 'a@example.test'),
  ('22222222-2222-4222-8222-222222222222', 'test-user-b', 'b@example.test');

INSERT INTO tenant_memberships (tenant_id, user_id, role) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111', 'tenant_owner'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222', 'tenant_owner');

INSERT INTO enquiries (id, tenant_id, contact_name, email, created_by) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'A Contact', 'a-contact@example.test', '11111111-1111-4111-8111-111111111111'),
  ('bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'B Contact', 'b-contact@example.test', '22222222-2222-4222-8222-222222222222');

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
    UPDATE audit_events SET action = 'tampered' WHERE action = 'test.created';
    RAISE EXCEPTION 'audit update unexpectedly succeeded';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    NULL;
  END;
END
$$;
ROLLBACK;
RESET ROLE;
