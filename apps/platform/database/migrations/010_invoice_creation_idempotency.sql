-- Durable idempotency for accepted-quotation to invoice conversion.
-- A claim and its invoice are created and settled in one tenant transaction.
-- A retry after an uncertain COMMIT reads the original invoice by this key.

BEGIN;

CREATE TABLE invoice_creation_idempotency (
  tenant_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  enquiry_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  invoice_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, enquiry_id)
    REFERENCES enquiries(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, quote_id)
    REFERENCES quotes(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT,
  UNIQUE (tenant_id, invoice_id)
);

CREATE INDEX invoice_creation_idempotency_quote_idx
  ON invoice_creation_idempotency (tenant_id, quote_id, created_at DESC);

ALTER TABLE invoice_creation_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_creation_idempotency FORCE ROW LEVEL SECURITY;

CREATE POLICY invoice_creation_idempotency_active_membership_isolation
  ON invoice_creation_idempotency
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_creation_idempotency.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_creation_idempotency.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  );

CREATE FUNCTION guard_invoice_creation_idempotency_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $invoice_creation_idempotency_guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_id IS NOT NULL THEN
      RAISE EXCEPTION 'invoice creation claims must begin unsettled' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'invoice creation idempotency claims are append-only' USING ERRCODE = '55000';
  END IF;

  IF OLD.invoice_id IS NOT NULL
     OR NEW.invoice_id IS NULL
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.enquiry_id IS DISTINCT FROM OLD.enquiry_id
     OR NEW.quote_id IS DISTINCT FROM OLD.quote_id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NOT EXISTS (
       SELECT 1 FROM invoices i
       WHERE i.tenant_id = NEW.tenant_id
         AND i.id = NEW.invoice_id
         AND i.enquiry_id = NEW.enquiry_id
         AND i.quote_id = NEW.quote_id
     ) THEN
    RAISE EXCEPTION 'only a one-time settlement to the matching invoice is permitted'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$invoice_creation_idempotency_guard$;

CREATE TRIGGER invoice_creation_idempotency_mutation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON invoice_creation_idempotency
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_creation_idempotency_mutation();

CREATE FUNCTION require_settled_invoice_creation_idempotency()
RETURNS trigger
LANGUAGE plpgsql
AS $invoice_creation_idempotency_settlement$
DECLARE
  settled_invoice_id uuid;
BEGIN
  SELECT invoice_id INTO settled_invoice_id
  FROM invoice_creation_idempotency
  WHERE tenant_id = NEW.tenant_id
    AND idempotency_key = NEW.idempotency_key;

  IF settled_invoice_id IS NULL THEN
    RAISE EXCEPTION 'invoice creation idempotency claim must settle before commit'
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$invoice_creation_idempotency_settlement$;

CREATE CONSTRAINT TRIGGER invoice_creation_idempotency_must_settle
  AFTER INSERT OR UPDATE ON invoice_creation_idempotency
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_settled_invoice_creation_idempotency();

COMMIT;
