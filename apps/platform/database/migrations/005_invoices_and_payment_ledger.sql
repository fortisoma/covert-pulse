-- COVERT PULSE invoices and append-only payment ledger.
-- Apply after 004_quotes.sql. Amounts are GBP integer pence throughout.

BEGIN;

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  enquiry_id uuid NOT NULL,
  quote_id uuid,
  reference text NOT NULL CHECK (length(btrim(reference)) BETWEEN 1 AND 64),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 2000),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999),
  currency text NOT NULL DEFAULT 'GBP' CHECK (currency = 'GBP'),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'void')),
  issued_at timestamptz,
  due_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, enquiry_id)
    REFERENCES enquiries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, quote_id)
    REFERENCES quotes(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  CHECK ((status = 'draft' AND issued_at IS NULL)
      OR (status IN ('issued', 'partially_paid', 'paid', 'void') AND issued_at IS NOT NULL))
);

CREATE INDEX invoices_tenant_enquiry_created_idx
  ON invoices (tenant_id, enquiry_id, created_at DESC, id ASC);
CREATE INDEX invoices_tenant_status_due_idx
  ON invoices (tenant_id, status, due_at, id);

ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY invoices_active_membership_isolation ON invoices
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoices.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoices.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  );

-- Payment ledger rows represent either a receipt or a refund. Refunds point
-- to the original receipt; application logic locks the invoice and original
-- receipt and enforces cumulative refunds <= the original receipt amount.
-- Rows are immutable: corrections are represented by further ledger entries.
CREATE TABLE invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  invoice_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('receipt', 'refund')),
  amount_minor bigint NOT NULL CHECK (amount_minor BETWEEN 1 AND 999999999999),
  reference text CHECK (reference IS NULL OR length(reference) <= 160),
  payment_method text CHECK (payment_method IS NULL OR length(payment_method) <= 40),
  reversal_of_payment_id uuid,
  recorded_by uuid NOT NULL,
  received_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, recorded_by)
    REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, reversal_of_payment_id)
    REFERENCES invoice_payments(tenant_id, id) ON DELETE RESTRICT,
  CHECK (
    (entry_type = 'receipt' AND reversal_of_payment_id IS NULL)
    OR (entry_type = 'refund' AND reversal_of_payment_id IS NOT NULL
        AND reversal_of_payment_id <> id AND payment_method IS NULL)
  )
);

CREATE INDEX invoice_payments_tenant_invoice_time_idx
  ON invoice_payments (tenant_id, invoice_id, received_at, id);
CREATE INDEX invoice_payments_tenant_reversal_idx
  ON invoice_payments (tenant_id, reversal_of_payment_id)
  WHERE reversal_of_payment_id IS NOT NULL;

ALTER TABLE invoice_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payments FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_payments_active_membership_isolation ON invoice_payments
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_payments.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND recorded_by = nullif(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_payments.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  );

CREATE FUNCTION reject_invoice_payment_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'invoice payment ledger is append-only' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER invoice_payments_no_update_or_delete
  BEFORE UPDATE OR DELETE ON invoice_payments
  FOR EACH ROW EXECUTE FUNCTION reject_invoice_payment_mutation();

COMMIT;
