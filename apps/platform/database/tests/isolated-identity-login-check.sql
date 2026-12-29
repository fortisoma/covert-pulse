-- Executed through a real PostgreSQL login by the isolated-identity prototype.
SELECT set_config('cp_test.expected_role', :'expected_role', false);
SELECT set_config('cp_test.other_role', :'other_role', false);
SELECT set_config('cp_test.expected_tenant', :'expected_tenant', false);
SELECT set_config('cp_test.other_tenant', :'other_tenant', false);
SELECT set_config('cp_test.own_record_id', :'own_record_id', false);
SELECT set_config('cp_test.other_record_id', :'other_record_id', false);

DO $identity_check$
DECLARE
  expected_role text := current_setting('cp_test.expected_role');
  other_role text := current_setting('cp_test.other_role');
  expected_tenant text := current_setting('cp_test.expected_tenant');
  other_tenant text := current_setting('cp_test.other_tenant');
  own_record_id integer := current_setting('cp_test.own_record_id')::integer;
  other_record_id integer := current_setting('cp_test.other_record_id')::integer;
  visible_count integer;
BEGIN
  IF session_user <> expected_role OR current_user <> expected_role THEN
    RAISE EXCEPTION 'authenticated identity mismatch: session_user=%, current_user=%',
      session_user, current_user;
  END IF;

  SELECT count(*) INTO visible_count FROM cp_identity_login_proto.records;
  IF visible_count <> 1 OR NOT EXISTS (
    SELECT 1 FROM cp_identity_login_proto.records WHERE id = own_record_id
  ) OR EXISTS (
    SELECT 1 FROM cp_identity_login_proto.records WHERE id = other_record_id
  ) THEN
    RAISE EXCEPTION 'login identity did not see exactly its own tenant row';
  END IF;

  -- Caller-controlled custom settings must not change authenticated identity.
  PERFORM set_config('app.tenant_id', other_tenant, true);
  PERFORM set_config('app.user_id', 'forged-user-context', true);
  SELECT count(*) INTO visible_count FROM cp_identity_login_proto.records;
  IF visible_count <> 1 OR NOT EXISTS (
    SELECT 1 FROM cp_identity_login_proto.records WHERE id = own_record_id
  ) OR EXISTS (
    SELECT 1 FROM cp_identity_login_proto.records WHERE id = other_record_id
  ) THEN
    RAISE EXCEPTION 'GUC substitution changed authenticated database identity';
  END IF;

  -- The authenticated login must not be able to assume the other tenant role.
  BEGIN
    EXECUTE format('SET ROLE %I', other_role);
    RAISE EXCEPTION 'login % unexpectedly assumed role %', expected_role, other_role;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  UPDATE cp_identity_login_proto.records
    SET value = expected_tenant || ' authenticated update'
    WHERE id = own_record_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'own-tenant positive-control update was denied';
  END IF;

  UPDATE cp_identity_login_proto.records
    SET value = 'cross-tenant update must not occur'
    WHERE id = other_record_id;
  IF FOUND THEN
    RAISE EXCEPTION 'cross-tenant update unexpectedly succeeded';
  END IF;
END
$identity_check$;
