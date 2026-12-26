-- COVERT PULSE initial PostgreSQL schema.
-- Apply with a migration owner. Runtime connections must use a separate,
-- non-superuser, NOBYPASSRLS role and set app.tenant_id/app.user_id only
-- from a verified server-side principal inside each transaction.

BEGIN;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_subject text NOT NULL UNIQUE,
  email text,
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NULL OR length(email) <= 254),
  CHECK (display_name IS NULL OR length(display_name) <= 160)
);

CREATE TABLE tenant_memberships (
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('tenant_owner', 'administrator', 'manager', 'team_member', 'read_only')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

CREATE TABLE enquiries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  contact_name text NOT NULL CHECK (length(btrim(contact_name)) BETWEEN 1 AND 160),
  business_name text CHECK (business_name IS NULL OR length(business_name) <= 160),
  email text CHECK (email IS NULL OR length(email) <= 254),
  phone text CHECK (phone IS NULL OR length(phone) <= 40),
  source text CHECK (source IS NULL OR length(source) <= 80),
  summary text CHECK (summary IS NULL OR length(summary) <= 2000),
  status text NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'contacted', 'survey_required', 'quoted', 'follow_up',
    'won', 'lost', 'deferred', 'disqualified'
  )),
  owner_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  next_action text CHECK (next_action IS NULL OR length(next_action) <= 240),
  next_action_at timestamptz,
  created_by uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (email IS NOT NULL OR phone IS NOT NULL),
  UNIQUE (tenant_id, id)
);

CREATE INDEX enquiries_tenant_status_updated_idx
  ON enquiries (tenant_id, status, updated_at DESC);
CREATE INDEX enquiries_tenant_owner_next_action_idx
  ON enquiries (tenant_id, owner_user_id, next_action_at)
  WHERE next_action_at IS NOT NULL;

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  actor_user_id uuid REFERENCES app_users(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (length(entity_type) BETWEEN 1 AND 80),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 120),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (tenant_id, id)
);

CREATE INDEX audit_events_tenant_entity_time_idx
  ON audit_events (tenant_id, entity_type, entity_id, occurred_at DESC);

-- Identity and tenant metadata are also restricted to the verified context.
ALTER TABLE app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_users FORCE ROW LEVEL SECURITY;
CREATE POLICY app_users_self_access ON app_users
  USING (id = nullif(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (id = nullif(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenants_active_membership_access ON tenants
  USING (
    id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = tenants.id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  );

-- The tenant context is supplied by trusted server code using SET LOCAL /
-- set_config(..., true). Missing context evaluates to NULL and denies access.
ALTER TABLE tenant_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_memberships_isolation ON tenant_memberships
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND status = 'active'
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND status = 'active'
  );

ALTER TABLE enquiries ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiries FORCE ROW LEVEL SECURITY;
CREATE POLICY enquiries_active_membership_isolation ON enquiries
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = enquiries.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = enquiries.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  );

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_events_active_membership_isolation ON audit_events
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = audit_events.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = audit_events.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  );

-- Audit history is append-only for normal application roles.
CREATE FUNCTION reject_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit events are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER audit_events_no_update
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_audit_mutation();

COMMIT;
