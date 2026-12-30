-- COVERT PULSE invoice-to-quotation integrity.
-- Apply after 007_quote_lifecycle_integrity.sql.
-- Invoice linkage is a commercial invariant, not merely an application check.

BEGIN;

-- Do not silently bless existing invoices whose linked quotation is not an
-- accepted, amount-matching quotation for the same enquiry.
DO $invoice_quote_preflight$
DECLARE
  violations text;
BEGIN
  SELECT string_agg(i.id::text, ', ' ORDER BY i.id)
    INTO violations
  FROM invoices i
  LEFT JOIN quotes q
    ON q.tenant_id = i.tenant_id
   AND q.id = i.quote_id
  WHERE i.quote_id IS NOT NULL
    AND (
      q.id IS NULL
      OR q.status <> 'accepted'
      OR q.enquiry_id <> i.enquiry_id
      OR q.amount_minor <> i.amount_minor
    );

  IF violations IS NOT NULL THEN
    RAISE EXCEPTION
      'Migration 008 blocked: invoices have invalid quotation links: %',
      violations
      USING ERRCODE = '23514';
  END IF;
END;
$invoice_quote_preflight$;

CREATE OR REPLACE FUNCTION enforce_invoice_accepted_quote()
RETURNS trigger
LANGUAGE plpgsql
AS $invoice_quote_guard$
DECLARE
  linked_quote quotes%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.quote_id IS NOT NULL
     AND NEW.quote_id IS DISTINCT FROM OLD.quote_id THEN
    RAISE EXCEPTION 'an invoice quotation link cannot be detached or replaced'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.quote_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE serialises invoice creation against every update to the
  -- quotation, including non-key commercial fields such as status and amount.
  SELECT *
    INTO linked_quote
  FROM quotes
  WHERE tenant_id = NEW.tenant_id
    AND id = NEW.quote_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invoice quotation does not exist for this tenant'
      USING ERRCODE = '23503';
  END IF;

  IF linked_quote.status <> 'accepted' THEN
    RAISE EXCEPTION 'only an accepted quotation can be invoiced'
      USING ERRCODE = '23514';
  END IF;

  IF linked_quote.enquiry_id <> NEW.enquiry_id THEN
    RAISE EXCEPTION 'invoice enquiry must match its accepted quotation'
      USING ERRCODE = '23514';
  END IF;

  IF linked_quote.amount_minor <> NEW.amount_minor THEN
    RAISE EXCEPTION 'invoice amount must match its accepted quotation'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$invoice_quote_guard$;

CREATE TRIGGER invoices_accepted_quote_guard
  BEFORE INSERT OR UPDATE OF tenant_id, enquiry_id, quote_id, amount_minor
  ON invoices
  FOR EACH ROW
  EXECUTE FUNCTION enforce_invoice_accepted_quote();

-- Once an invoice exists, the accepted quotation is its immutable commercial
-- basis. Prevent later direct SQL changes from invalidating that relationship.
CREATE OR REPLACE FUNCTION prevent_invoiced_quote_basis_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $invoiced_quote_basis$
BEGIN
  IF (
    NEW.status IS DISTINCT FROM OLD.status
    OR NEW.enquiry_id IS DISTINCT FROM OLD.enquiry_id
    OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
  ) AND EXISTS (
    SELECT 1
    FROM invoices i
    WHERE i.tenant_id = OLD.tenant_id
      AND i.quote_id = OLD.id
  ) THEN
    RAISE EXCEPTION 'quotation is the commercial basis of an invoice and cannot be changed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$invoiced_quote_basis$;

CREATE TRIGGER quotes_invoiced_basis_immutable
  BEFORE UPDATE OF status, enquiry_id, amount_minor
  ON quotes
  FOR EACH ROW
  EXECUTE FUNCTION prevent_invoiced_quote_basis_mutation();

COMMIT;
