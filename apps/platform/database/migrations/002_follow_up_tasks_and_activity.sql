-- COVERT PULSE follow-up tasks and enquiry activity timeline.
-- Apply after 001_initial_tenant_schema.sql.

BEGIN;

CREATE TABLE follow_up_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  enquiry_id uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description text CHECK (description IS NULL OR length(description) <= 2000),
  assigned_to_user_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
  completed_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, enquiry_id) REFERENCES enquiries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, assigned_to_user_id) REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by) REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK ((status = 'completed' AND completed_at IS NOT NULL) OR (status <> 'completed' AND completed_at IS NULL))
);

CREATE INDEX follow_up_tasks_tenant_due_idx
  ON follow_up_tasks (tenant_id, status, due_at, assigned_to_user_id);

CREATE TABLE enquiry_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  enquiry_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  activity_type text NOT NULL CHECK (length(activity_type) BETWEEN 1 AND 80),
  summary text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, enquiry_id) REFERENCES enquiries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, actor_user_id) REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX enquiry_activities_tenant_timeline_idx
  ON enquiry_activities (tenant_id, enquiry_id, occurred_at DESC, id DESC);

ALTER TABLE follow_up_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE follow_up_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY follow_up_tasks_active_membership_isolation ON follow_up_tasks
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = follow_up_tasks.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = follow_up_tasks.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
    AND assigned_to_user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid
  );

ALTER TABLE enquiry_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE enquiry_activities FORCE ROW LEVEL SECURITY;
CREATE POLICY enquiry_activities_active_membership_isolation ON enquiry_activities
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = enquiry_activities.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND actor_user_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships membership
      WHERE membership.tenant_id = enquiry_activities.tenant_id
        AND membership.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND membership.status = 'active'
    )
  );

CREATE FUNCTION reject_enquiry_activity_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'enquiry activities are append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER enquiry_activities_no_update
  BEFORE UPDATE OR DELETE ON enquiry_activities
  FOR EACH ROW EXECUTE FUNCTION reject_enquiry_activity_mutation();

COMMIT;
