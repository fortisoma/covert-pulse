-- COVERT PULSE commercial reporting covering indexes.
-- Apply after 010_invoice_creation_idempotency.sql.
--
-- Tenant-leading partial/covering indexes target the large reporting inputs.
-- Index-only scans remain dependent on visibility-map coverage and planner costing.

BEGIN;

CREATE INDEX quotes_reporting_accepted_cover_idx
  ON quotes (tenant_id)
  INCLUDE (enquiry_id, amount_minor)
  WHERE status = 'accepted';

CREATE INDEX invoices_reporting_active_cover_idx
  ON invoices (tenant_id)
  INCLUDE (amount_minor)
  WHERE status IN ('issued', 'partially_paid', 'paid');

CREATE INDEX invoice_payments_reporting_cover_idx
  ON invoice_payments (tenant_id, invoice_id)
  INCLUDE (entry_type, amount_minor);

COMMIT;
