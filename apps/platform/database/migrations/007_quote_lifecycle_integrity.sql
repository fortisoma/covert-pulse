-- COVERT PULSE quotation lifecycle integrity.
-- Apply after 006_invoice_payment_idempotency.sql.
-- Requires the quotation schema established by 004_quotes.sql.

BEGIN;

ALTER TABLE quotes
  ADD COLUMN superseded_at timestamptz;

-- Refuse to conceal historical violations of the accepted-quote invariant.
DO $migration_preflight$
DECLARE
  duplicate_enquiries text;
BEGIN
  SELECT string_agg(
    enquiry_id::text || ' (' || accepted_count || ')',
    ', ' ORDER BY enquiry_id
  )
  INTO duplicate_enquiries
  FROM (
    SELECT enquiry_id, COUNT(*) AS accepted_count
    FROM quotes
    WHERE status = 'accepted'
    GROUP BY enquiry_id
    HAVING COUNT(*) > 1
  ) duplicates;

  IF duplicate_enquiries IS NOT NULL THEN
    RAISE EXCEPTION
      'Migration 007 blocked: multiple accepted quotations exist: %',
      duplicate_enquiries
      USING ERRCODE = '23514';
  END IF;
END;
$migration_preflight$;

ALTER TABLE quotes
  DROP CONSTRAINT IF EXISTS quotes_status_check,
  DROP CONSTRAINT IF EXISTS quotes_check;

ALTER TABLE quotes
  ADD CONSTRAINT quotes_status_check
    CHECK (status IN (
      'draft', 'issued', 'accepted', 'rejected',
      'expired', 'withdrawn', 'superseded'
    )),
  ADD CONSTRAINT quotes_lifecycle_timestamps_check
    CHECK (
      (status = 'draft'
        AND issued_at IS NULL
        AND decided_at IS NULL
        AND superseded_at IS NULL)
      OR (status = 'issued'
        AND issued_at IS NOT NULL
        AND decided_at IS NULL
        AND superseded_at IS NULL)
      OR (status IN ('accepted', 'rejected')
        AND issued_at IS NOT NULL
        AND decided_at IS NOT NULL
        AND superseded_at IS NULL)
      OR (status IN ('expired', 'withdrawn')
        AND issued_at IS NOT NULL
        AND decided_at IS NULL
        AND superseded_at IS NULL)
      OR (status = 'superseded'
        AND issued_at IS NULL
        AND decided_at IS NULL
        AND superseded_at IS NOT NULL)
      OR (status = 'superseded'
        AND issued_at IS NOT NULL
        AND decided_at IS NULL
        AND superseded_at IS NOT NULL)
    );

CREATE UNIQUE INDEX quotes_one_accepted_per_enquiry_idx
  ON quotes (tenant_id, enquiry_id)
  WHERE status = 'accepted';

CREATE INDEX quotes_unresolved_enquiry_idx
  ON quotes (tenant_id, enquiry_id, id)
  WHERE status IN ('draft', 'issued');

CREATE OR REPLACE FUNCTION enforce_quote_enquiry_eligibility()
RETURNS trigger
LANGUAGE plpgsql
AS $quote_enquiry_eligibility$
DECLARE
  parent_status text;
BEGIN
  IF NEW.status NOT IN ('draft', 'issued') THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE conflicts with the row lock taken by enquiry status updates.
  -- This serialises quote creation/progression against enquiry closure.
  SELECT status
    INTO parent_status
  FROM enquiries
  WHERE tenant_id = NEW.tenant_id
    AND id = NEW.enquiry_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quotation parent enquiry is unavailable'
      USING ERRCODE = '23503';
  END IF;

  IF parent_status IN ('won', 'lost', 'deferred', 'disqualified') THEN
    RAISE EXCEPTION 'Cannot maintain an open quotation against a closed enquiry'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'issued' AND parent_status = 'new' THEN
    RAISE EXCEPTION 'An enquiry must be qualified before quotation issuance'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$quote_enquiry_eligibility$;

CREATE TRIGGER quotes_enquiry_eligibility_guard
  BEFORE INSERT OR UPDATE OF status, enquiry_id
  ON quotes
  FOR EACH ROW
  EXECUTE FUNCTION enforce_quote_enquiry_eligibility();

CREATE OR REPLACE FUNCTION prevent_enquiry_closure_with_open_quotes()
RETURNS trigger
LANGUAGE plpgsql
AS $enquiry_quote_closure$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('won', 'lost', 'deferred', 'disqualified')
     AND EXISTS (
       SELECT 1
       FROM quotes
       WHERE tenant_id = NEW.tenant_id
         AND enquiry_id = NEW.id
         AND status IN ('draft', 'issued')
     )
  THEN
    RAISE EXCEPTION 'Resolve open quotations before closing an enquiry'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$enquiry_quote_closure$;

CREATE TRIGGER enquiries_open_quote_closure_guard
  BEFORE UPDATE OF status
  ON enquiries
  FOR EACH ROW
  EXECUTE FUNCTION prevent_enquiry_closure_with_open_quotes();

COMMIT;
