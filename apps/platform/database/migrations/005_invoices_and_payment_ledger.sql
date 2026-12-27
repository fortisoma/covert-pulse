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
CREATE UNIQUE INDEX invoices_one_per_accepted_quote_idx
  ON invoices (tenant_id, quote_id) WHERE quote_id IS NOT NULL;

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


-- Enforce ledger arithmetic in PostgreSQL as well as the application service.
-- The invoice row lock serialises concurrent receipts/refunds, including writes
-- made by any future trusted application path.
CREATE FUNCTION enforce_invoice_payment_invariants() RETURNS trigger
LANGUAGE plpgsql AS $invoice_payment_guard$
DECLARE
  invoice_amount bigint;
  net_received numeric;
  original_amount bigint;
  already_refunded numeric;
BEGIN
  SELECT amount_minor INTO invoice_amount
  FROM invoices
  WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id
  FOR UPDATE;

  IF invoice_amount IS NULL THEN
    RAISE EXCEPTION 'invoice not found for payment ledger entry' USING ERRCODE = '23503';
  END IF;

  SELECT COALESCE(SUM(CASE WHEN entry_type = 'receipt' THEN amount_minor ELSE -amount_minor END), 0)
  INTO net_received
  FROM invoice_payments
  WHERE tenant_id = NEW.tenant_id AND invoice_id = NEW.invoice_id;

  IF NEW.entry_type = 'receipt' THEN
    IF NEW.amount_minor > invoice_amount - net_received THEN
      RAISE EXCEPTION 'receipt exceeds outstanding invoice balance' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT amount_minor INTO original_amount
    FROM invoice_payments
    WHERE tenant_id = NEW.tenant_id
      AND invoice_id = NEW.invoice_id
      AND id = NEW.reversal_of_payment_id
      AND entry_type = 'receipt';

    IF original_amount IS NULL THEN
      RAISE EXCEPTION 'refund must reference a receipt on the same invoice' USING ERRCODE = '23514';
    END IF;

    SELECT COALESCE(SUM(amount_minor), 0) INTO already_refunded
    FROM invoice_payments
    WHERE tenant_id = NEW.tenant_id
      AND invoice_id = NEW.invoice_id
      AND entry_type = 'refund'
      AND reversal_of_payment_id = NEW.reversal_of_payment_id;

    IF NEW.amount_minor > original_amount - already_refunded THEN
      RAISE EXCEPTION 'refund exceeds unrefunded original receipt' USING ERRCODE = '23514';
    END IF;
    IF NEW.amount_minor > net_received THEN
      RAISE EXCEPTION 'refund exceeds net amount collected' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$invoice_payment_guard$;

CREATE TRIGGER invoice_payments_validate_insert
  BEFORE INSERT ON invoice_payments
  FOR EACH ROW EXECUTE FUNCTION enforce_invoice_payment_invariants();

CREATE TRIGGER invoice_payments_no_update_or_delete
  BEFORE UPDATE OR DELETE ON invoice_payments
  FOR EACH ROW EXECUTE FUNCTION reject_invoice_payment_mutation();

COMMIT;
