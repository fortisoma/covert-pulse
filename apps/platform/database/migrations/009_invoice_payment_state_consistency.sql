-- Invoice/payment ledger state consistency and financial-basis protection.
-- Apply after 008_invoice_quote_integrity.sql.

BEGIN;

DO $preflight$
DECLARE invalid_invoice uuid;
BEGIN
  SELECT i.id INTO invalid_invoice
  FROM invoices i
  JOIN invoice_payments p
    ON p.tenant_id = i.tenant_id AND p.invoice_id = i.id
  GROUP BY i.id, i.status, i.amount_minor
  HAVING SUM(CASE WHEN p.entry_type = 'receipt' THEN p.amount_minor ELSE -p.amount_minor END) < 0
      OR SUM(CASE WHEN p.entry_type = 'receipt' THEN p.amount_minor ELSE -p.amount_minor END) > i.amount_minor
      OR i.status <> CASE
          WHEN SUM(CASE WHEN p.entry_type = 'receipt' THEN p.amount_minor ELSE -p.amount_minor END) = 0 THEN 'issued'
          WHEN SUM(CASE WHEN p.entry_type = 'receipt' THEN p.amount_minor ELSE -p.amount_minor END) = i.amount_minor THEN 'paid'
          ELSE 'partially_paid'
        END
  LIMIT 1;

  IF invalid_invoice IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 blocked: invoice % has payment-ledger/status inconsistency; reconcile explicitly before applying', invalid_invoice;
  END IF;

  SELECT id INTO invalid_invoice
  FROM invoices
  WHERE status IN ('paid', 'partially_paid')
    AND NOT EXISTS (
      SELECT 1 FROM invoice_payments p
      WHERE p.tenant_id = invoices.tenant_id AND p.invoice_id = invoices.id
    )
  LIMIT 1;

  IF invalid_invoice IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 009 blocked: invoice % is marked paid/partially paid without ledger entries; reconcile explicitly before applying', invalid_invoice;
  END IF;
END;
$preflight$;

CREATE FUNCTION guard_invoiced_financial_basis_mutation() RETURNS trigger
LANGUAGE plpgsql AS $invoice_basis_guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM invoice_payments p
    WHERE p.tenant_id = OLD.tenant_id AND p.invoice_id = OLD.id
  ) AND (
    NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
    OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency
    OR NEW.enquiry_id IS DISTINCT FROM OLD.enquiry_id
    OR NEW.quote_id IS DISTINCT FROM OLD.quote_id
  ) THEN
    RAISE EXCEPTION 'invoice financial basis is immutable after payment activity'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$invoice_basis_guard$;

CREATE TRIGGER invoices_financial_basis_immutable
  BEFORE UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION guard_invoiced_financial_basis_mutation();

CREATE FUNCTION enforce_invoice_payment_status_eligibility() RETURNS trigger
LANGUAGE plpgsql AS $payment_status_guard$
DECLARE invoice_status text;
BEGIN
  SELECT status INTO invoice_status
  FROM invoices
  WHERE tenant_id = NEW.tenant_id AND id = NEW.invoice_id
  FOR UPDATE;

  IF invoice_status IS NULL THEN
    RAISE EXCEPTION 'invoice not found for payment entry' USING ERRCODE = '23503';
  END IF;

  IF NEW.entry_type = 'receipt' AND invoice_status NOT IN ('issued', 'partially_paid') THEN
    RAISE EXCEPTION 'receipts require an issued or partially paid invoice'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.entry_type = 'refund' AND invoice_status NOT IN ('issued', 'partially_paid', 'paid') THEN
    RAISE EXCEPTION 'refunds require an issued, partially paid or paid invoice'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$payment_status_guard$;

CREATE TRIGGER invoice_payments_status_eligibility
  BEFORE INSERT ON invoice_payments
  FOR EACH ROW EXECUTE FUNCTION enforce_invoice_payment_status_eligibility();

-- Deferred checks permit the application to append the immutable ledger row
-- and update invoice status in one transaction, while rejecting a transaction
-- that commits only one side of that state transition.
CREATE FUNCTION assert_invoice_payment_state_consistent() RETURNS trigger
LANGUAGE plpgsql AS $payment_state_consistency$
DECLARE
  target_tenant uuid;
  target_invoice uuid;
  current_status text;
  invoice_amount bigint;
  ledger_count bigint;
  net_received numeric;
  expected_status text;
BEGIN
  IF TG_TABLE_NAME = 'invoices' THEN
    target_tenant := NEW.tenant_id;
    target_invoice := NEW.id;
  ELSE
    target_tenant := NEW.tenant_id;
    target_invoice := NEW.invoice_id;
  END IF;

  SELECT status, amount_minor INTO current_status, invoice_amount
  FROM invoices
  WHERE tenant_id = target_tenant AND id = target_invoice;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*),
         COALESCE(SUM(CASE WHEN entry_type = 'receipt' THEN amount_minor ELSE -amount_minor END), 0)
    INTO ledger_count, net_received
  FROM invoice_payments
  WHERE tenant_id = target_tenant AND invoice_id = target_invoice;

  IF ledger_count = 0 THEN
    IF current_status IN ('paid', 'partially_paid') THEN
      RAISE EXCEPTION 'invoice status requires corresponding payment ledger entries'
        USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
  END IF;

  IF net_received < 0 OR net_received > invoice_amount THEN
    RAISE EXCEPTION 'invoice net payment ledger is outside the invoice amount'
      USING ERRCODE = '23514';
  END IF;

  expected_status := CASE
    WHEN net_received = 0 THEN 'issued'
    WHEN net_received = invoice_amount THEN 'paid'
    ELSE 'partially_paid'
  END;

  IF current_status IS DISTINCT FROM expected_status THEN
    RAISE EXCEPTION 'invoice status % does not match payment ledger state %',
      current_status, expected_status
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$payment_state_consistency$;

CREATE CONSTRAINT TRIGGER invoices_payment_state_consistency
  AFTER INSERT OR UPDATE ON invoices
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_invoice_payment_state_consistent();

CREATE CONSTRAINT TRIGGER invoice_payments_state_consistency
  AFTER INSERT ON invoice_payments
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION assert_invoice_payment_state_consistent();

COMMIT;
