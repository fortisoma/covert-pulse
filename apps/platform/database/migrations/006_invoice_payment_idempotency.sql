-- Durable idempotency claims for invoice receipt/refund writes.
-- Claims and ledger entries commit in the same tenant transaction.

BEGIN;

CREATE TABLE invoice_payment_idempotency (
  tenant_id uuid NOT NULL,
  idempotency_key text NOT NULL CHECK (length(btrim(idempotency_key)) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  invoice_id uuid NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('receipt', 'refund')),
  payment_id uuid,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, invoice_id)
    REFERENCES invoices(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, payment_id)
    REFERENCES invoice_payments(tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES tenant_memberships(tenant_id, user_id) ON DELETE RESTRICT
);

CREATE INDEX invoice_payment_idempotency_invoice_idx
  ON invoice_payment_idempotency (tenant_id, invoice_id, created_at DESC);

CREATE UNIQUE INDEX invoice_payment_idempotency_payment_unique
  ON invoice_payment_idempotency (tenant_id, payment_id)
  WHERE payment_id IS NOT NULL;

ALTER TABLE invoice_payment_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_payment_idempotency FORCE ROW LEVEL SECURITY;
CREATE POLICY invoice_payment_idempotency_active_membership_isolation
  ON invoice_payment_idempotency
  USING (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_payment_idempotency.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  )
  WITH CHECK (
    tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid
    AND created_by = nullif(current_setting('app.user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM tenant_memberships m
      WHERE m.tenant_id = invoice_payment_idempotency.tenant_id
        AND m.user_id = nullif(current_setting('app.user_id', true), '')::uuid
        AND m.status = 'active'
    )
  );

CREATE FUNCTION guard_invoice_payment_idempotency_mutation() RETURNS trigger
LANGUAGE plpgsql AS $payment_idempotency_guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.payment_id IS NOT NULL THEN
      RAISE EXCEPTION 'payment idempotency claims must begin unsettled' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment idempotency claims are append-only' USING ERRCODE = '55000';
  END IF;
  IF OLD.payment_id IS NOT NULL OR NEW.payment_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM invoice_payments p
       WHERE p.tenant_id = NEW.tenant_id AND p.invoice_id = NEW.invoice_id
         AND p.id = NEW.payment_id AND p.entry_type = NEW.entry_type)
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.entry_type IS DISTINCT FROM OLD.entry_type
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'only a one-time payment idempotency settlement is permitted'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$payment_idempotency_guard$;

CREATE TRIGGER invoice_payment_idempotency_guard
  BEFORE INSERT OR UPDATE OR DELETE ON invoice_payment_idempotency
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_payment_idempotency_mutation();

COMMIT;
