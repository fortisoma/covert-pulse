BEGIN;
CREATE TABLE quotes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL,
 enquiry_id uuid NOT NULL,
 reference text NOT NULL CHECK(length(btrim(reference)) BETWEEN 1 AND 64),
 description text NOT NULL CHECK(length(btrim(description)) BETWEEN 1 AND 2000),
 amount_minor bigint NOT NULL CHECK(amount_minor BETWEEN 1 AND 999999999999),
 currency text NOT NULL DEFAULT 'GBP' CHECK(currency='GBP'),
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','issued','accepted','rejected','expired','withdrawn')),
 issued_at timestamptz, expires_at timestamptz, decided_at timestamptz,
 created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), version integer NOT NULL DEFAULT 1 CHECK(version>0),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,reference),
 FOREIGN KEY(tenant_id,enquiry_id) REFERENCES enquiries(tenant_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,created_by) REFERENCES tenant_memberships(tenant_id,user_id) ON DELETE RESTRICT,
 CHECK((status='draft' AND issued_at IS NULL AND decided_at IS NULL)
 OR (status='issued' AND issued_at IS NOT NULL AND decided_at IS NULL)
 OR (status IN ('accepted','rejected') AND issued_at IS NOT NULL AND decided_at IS NOT NULL)
 OR (status IN ('expired','withdrawn') AND issued_at IS NOT NULL AND decided_at IS NULL)),
 CHECK(expires_at IS NULL OR issued_at IS NULL OR expires_at>issued_at)
);
CREATE INDEX quotes_tenant_enquiry_created_idx ON quotes(tenant_id,enquiry_id,created_at DESC,id ASC);
CREATE INDEX quotes_tenant_status_expiry_idx ON quotes(tenant_id,status,expires_at);
ALTER TABLE quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE quotes FORCE ROW LEVEL SECURITY;
CREATE POLICY quotes_active_membership_isolation ON quotes
 USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid AND EXISTS(
 SELECT 1 FROM tenant_memberships m WHERE m.tenant_id=quotes.tenant_id
 AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.status='active'))
 WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid
 AND created_by=nullif(current_setting('app.user_id',true),'')::uuid AND EXISTS(
 SELECT 1 FROM tenant_memberships m WHERE m.tenant_id=quotes.tenant_id
 AND m.user_id=nullif(current_setting('app.user_id',true),'')::uuid AND m.status='active'));
COMMIT;
