import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value, field) {
  if (typeof value !== "string" || !UUID.test(value)) throw new TypeError(field + " must be a valid UUID.");
  return value;
}
function iso(value) { return value instanceof Date ? value.toISOString() : value; }
// PostgreSQL server errors carry a five-character SQLSTATE. Transport and
// client-side failures do not; those leave the COMMIT outcome indeterminate.
function isPostgresServerError(error) {
  return typeof error?.code === "string" && /^[0-9A-Z]{5}$/.test(error.code) &&
    typeof error?.severity === "string" &&
    ["ERROR", "FATAL", "PANIC"].includes(error.severity);
}

function mapEnquiry(row) {
  if (!row) return null;
  return {
    id: row.id, tenantId: row.tenant_id, contactName: row.contact_name,
    businessName: row.business_name, email: row.email, phone: row.phone,
    source: row.source, summary: row.summary, status: row.status,
    ownerUserId: row.owner_user_id, nextAction: row.next_action,
    nextActionAt: iso(row.next_action_at), createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at), createdBy: row.created_by, version: row.version
  };
}
function mapTask(row) {
  if (!row) return null;
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    title: row.title, description: row.description,
    assignedToUserId: row.assigned_to_user_id, dueAt: iso(row.due_at),
    status: row.status, completedAt: iso(row.completed_at),
    createdBy: row.created_by, createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at), version: row.version
  };
}
function mapQuote(row) {
  if (!row) return null;
  return { id:row.id, tenantId:row.tenant_id, enquiryId:row.enquiry_id,
    reference:row.reference, description:row.description, amountMinor:Number(row.amount_minor),
    currency:row.currency, status:row.status, issuedAt:iso(row.issued_at),
    expiresAt:iso(row.expires_at), decidedAt:iso(row.decided_at), supersededAt:iso(row.superseded_at), createdBy:row.created_by,
    createdAt:iso(row.created_at), updatedAt:iso(row.updated_at), version:row.version };
}
function mapInvoice(row) {
  if (!row) return null;
  return { id:row.id, tenantId:row.tenant_id, enquiryId:row.enquiry_id, quoteId:row.quote_id,
    reference:row.reference, description:row.description, amountMinor:Number(row.amount_minor),
    currency:row.currency, status:row.status, issuedAt:iso(row.issued_at), dueAt:iso(row.due_at),
    createdBy:row.created_by, createdAt:iso(row.created_at), updatedAt:iso(row.updated_at), version:row.version };
}
function mapInvoicePayment(row) {
  if (!row) return null;
  return { id:row.id, tenantId:row.tenant_id, invoiceId:row.invoice_id, entryType:row.entry_type,
    amountMinor:Number(row.amount_minor), reference:row.reference, paymentMethod:row.payment_method,
    reversalOfPaymentId:row.reversal_of_payment_id, recordedBy:row.recorded_by,
    receivedAt:iso(row.received_at), createdAt:iso(row.created_at) };
}
function mapActivity(row) {
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    actorUserId: row.actor_user_id, eventType: row.activity_type,
    summary: row.summary, occurredAt: iso(row.occurred_at), metadata: row.metadata
  };
}

const ENQUIRY_COLUMNS = `id, tenant_id, contact_name, business_name, email, phone,
  source, summary, status, owner_user_id, next_action, next_action_at,
  created_at, updated_at, created_by, version`;
const TASK_COLUMNS = `id, tenant_id, enquiry_id, title, description, assigned_to_user_id,
  due_at, status, completed_at, created_by, created_at, updated_at, version`;
const ACTIVITY_COLUMNS = `id, tenant_id, enquiry_id, actor_user_id, activity_type,
  summary, metadata, occurred_at`;
const QUOTE_COLUMNS = `id, tenant_id, enquiry_id, reference, description, amount_minor,
  currency, status, issued_at, expires_at, decided_at, superseded_at, created_by, created_at,
  updated_at, version`;
const INVOICE_COLUMNS = `id, tenant_id, enquiry_id, quote_id, reference, description, amount_minor,
  currency, status, issued_at, due_at, created_by, created_at, updated_at, version`;
const INVOICE_PAYMENT_COLUMNS = `id, tenant_id, invoice_id, entry_type, amount_minor, reference,
  payment_method, reversal_of_payment_id, recorded_by, received_at, created_at`;

export function createPostgresRepository({ pool }) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL-compatible pool with connect() is required.");

  return Object.freeze({
    async withTenantTransaction(principal, work) {
      if (!isVerifiedTenantPrincipal(principal)) {
        const error = new Error("A verified tenant principal is required.");
        error.code = "UNVERIFIED_TENANT_PRINCIPAL";
        error.status = 401;
        throw error;
      }
      const tenantId = requireUuid(principal?.tenantId, "principal.tenantId");
      const userId = requireUuid(principal?.userId, "principal.userId");
      if (typeof work !== "function") throw new TypeError("Transaction work callback is required.");
      const client = await pool.connect();
      let begun = false;
      let commitAttempted = false;
      let discardClientError = null;
      try {
        await client.query("BEGIN");
        begun = true;
        await client.query(
          "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)",
          [tenantId, userId]
        );
        const membership = await client.query(
          "SELECT role FROM tenant_memberships WHERE tenant_id = $1 AND user_id = $2 AND status = 'active' LIMIT 1",
          [tenantId, userId]
        );
        if (!membership.rows[0]) {
          const error = new Error("An active membership is required for this tenant.");
          error.code = "TENANT_MEMBERSHIP_REQUIRED";
          throw error;
        }
        if (membership.rows[0].role !== principal.role) {
          const error = new Error("The tenant role changed; refresh the authenticated session.");
          error.code = "AUTHORITY_CONTEXT_STALE";
          throw error;
        }
        const tenant = await client.query(
          "SELECT status FROM tenants WHERE id = $1 AND status = 'active' LIMIT 1", [tenantId]
        );
        if (!tenant.rows[0]) {
          const error = new Error("This tenant is not active.");
          error.code = "TENANT_UNAVAILABLE";
          throw error;
        }

        const tx = Object.freeze({
          async insertEnquiry(record) {
            const result = await client.query(
              `INSERT INTO enquiries
                (id, tenant_id, contact_name, business_name, email, phone, source,
                 summary, status, owner_user_id, next_action, next_action_at,
                 created_at, updated_at, created_by, version)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
               RETURNING ${ENQUIRY_COLUMNS}`,
              [record.id, tenantId, record.contactName, record.businessName, record.email,
                record.phone, record.source, record.summary, record.status, record.ownerUserId,
                record.nextAction, record.nextActionAt, record.createdAt, record.updatedAt,
                userId, record.version]
            );
            return mapEnquiry(result.rows[0]);
          },
          async getEnquiry(id, { forUpdate = false } = {}) {
            const result = await client.query(
              `SELECT ${ENQUIRY_COLUMNS} FROM enquiries WHERE tenant_id = $1 AND id = $2 LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
              [tenantId, requireUuid(id, "enquiryId")]
            );
            return mapEnquiry(result.rows[0]);
          },
          async listEnquiries({ status, limit }) {
            const result = await client.query(
              `SELECT ${ENQUIRY_COLUMNS} FROM enquiries
               WHERE tenant_id = $1 AND ($2::text IS NULL OR status = $2)
               ORDER BY updated_at DESC, id ASC LIMIT $3`,
              [tenantId, status ?? null, limit]
            );
            return result.rows.map(mapEnquiry);
          },
          async updateEnquiry(id, expectedVersion, patch) {
            const result = await client.query(
              `UPDATE enquiries SET status = $4, next_action = $5, next_action_at = $6,
                updated_at = $7, version = $8
               WHERE tenant_id = $1 AND id = $2 AND version = $3
               RETURNING ${ENQUIRY_COLUMNS}`,
              [tenantId, requireUuid(id, "enquiryId"), expectedVersion, patch.status,
                patch.nextAction, patch.nextActionAt, patch.updatedAt, patch.version]
            );
            return mapEnquiry(result.rows[0]);
          },
          async insertFollowUpTask(task) {
            const result = await client.query(
              `INSERT INTO follow_up_tasks
                (id, tenant_id, enquiry_id, title, description, assigned_to_user_id,
                 due_at, status, created_by, created_at, updated_at, version)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,1)
               RETURNING ${TASK_COLUMNS}`,
              [requireUuid(task.id, "task.id"), tenantId,
                requireUuid(task.enquiryId, "task.enquiryId"), task.title, task.description,
                requireUuid(task.assignedToUserId, "task.assignedToUserId"), task.dueAt,
                userId, task.createdAt, task.updatedAt]
            );
            return mapTask(result.rows[0]);
          },
          async getFollowUpTask(id) {
            const result = await client.query(
              `SELECT ${TASK_COLUMNS} FROM follow_up_tasks
               WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
              [tenantId, requireUuid(id, "taskId")]
            );
            return mapTask(result.rows[0]);
          },
          async listFollowUpTasks({ enquiryId, status, limit }) {
            const result = await client.query(
              `SELECT ${TASK_COLUMNS} FROM follow_up_tasks
               WHERE tenant_id = $1 AND ($2::uuid IS NULL OR enquiry_id = $2)
                 AND ($3::text IS NULL OR status = $3)
               ORDER BY due_at ASC, id ASC LIMIT $4`,
              [tenantId, enquiryId ? requireUuid(enquiryId, "enquiryId") : null, status ?? null, limit]
            );
            return result.rows.map(mapTask);
          },
          async completeFollowUpTask(id, expectedVersion, patch) {
            const result = await client.query(
              `UPDATE follow_up_tasks SET status = 'completed', completed_at = $4,
                updated_at = $5, version = $6
               WHERE tenant_id = $1 AND id = $2 AND version = $3 AND status = 'pending'
               RETURNING ${TASK_COLUMNS}`,
              [tenantId, requireUuid(id, "taskId"), expectedVersion,
                patch.completedAt, patch.updatedAt, patch.version]
            );
            return mapTask(result.rows[0]);
          },
          async cancelFollowUpTask(id, expectedVersion, patch) {
            const result = await client.query(
              `UPDATE follow_up_tasks SET status = 'cancelled', completed_at = NULL,
                updated_at = $4, version = $5
               WHERE tenant_id = $1 AND id = $2 AND version = $3 AND status = 'pending'
               RETURNING ${TASK_COLUMNS}`,
              [tenantId, requireUuid(id, "taskId"), expectedVersion,
                patch.updatedAt, patch.version]
            );
            return mapTask(result.rows[0]);
          },
          async insertQuote(q) {
            const r = await client.query(`INSERT INTO quotes
              (id,tenant_id,enquiry_id,reference,description,amount_minor,currency,status,expires_at,created_by,created_at,updated_at,version)
              VALUES ($1,$2,$3,$4,$5,$6,'GBP','draft',$7,$8,$9,$10,1) RETURNING ${QUOTE_COLUMNS}`,
              [requireUuid(q.id,"quote.id"),tenantId,requireUuid(q.enquiryId,"quote.enquiryId"),q.reference,q.description,q.amountMinor,q.expiresAt,userId,q.createdAt,q.updatedAt]);
            return mapQuote(r.rows[0]);
          },
          async getQuote(id) {
            const r=await client.query(`SELECT ${QUOTE_COLUMNS} FROM quotes WHERE tenant_id=$1 AND id=$2 LIMIT 1`,[tenantId,requireUuid(id,"quoteId")]);
            return mapQuote(r.rows[0]);
          },
          async listQuotes({enquiryId,status,limit}) {
            const r=await client.query(`SELECT ${QUOTE_COLUMNS} FROM quotes WHERE tenant_id=$1
              AND ($2::uuid IS NULL OR enquiry_id=$2) AND ($3::text IS NULL OR status=$3)
              ORDER BY created_at DESC,id ASC LIMIT $4`,
              [tenantId,enquiryId?requireUuid(enquiryId,"enquiryId"):null,status??null,limit]);
            return r.rows.map(mapQuote);
          },
          async listDueQuotes({asOf,limit}) {
            const r=await client.query(`SELECT ${QUOTE_COLUMNS} FROM quotes
              WHERE tenant_id=$1 AND status='issued' AND expires_at IS NOT NULL AND expires_at <= $2
              ORDER BY expires_at ASC,id ASC LIMIT $3 FOR UPDATE`,
              [tenantId,asOf,limit]);
            return r.rows.map(mapQuote);
          },
          async updateQuote(id,expectedVersion,patch) {
            const r=await client.query(`UPDATE quotes SET status=$4,issued_at=$5,decided_at=$6,superseded_at=$7,updated_at=$8,version=$9
              WHERE tenant_id=$1 AND id=$2 AND version=$3 RETURNING ${QUOTE_COLUMNS}`,
              [tenantId,requireUuid(id,"quoteId"),expectedVersion,patch.status,patch.issuedAt,patch.decidedAt,patch.supersededAt ?? null,patch.updatedAt,patch.version]);
            return mapQuote(r.rows[0]);
          },
          async insertInvoice(invoice) {
            const r = await client.query(`INSERT INTO invoices
              (id,tenant_id,enquiry_id,quote_id,reference,description,amount_minor,currency,status,issued_at,due_at,created_by,created_at,updated_at,version)
              VALUES ($1,$2,$3,$4,$5,$6,$7,'GBP','draft',NULL,$8,$9,$10,$11,1)
              RETURNING ${INVOICE_COLUMNS}`,
              [requireUuid(invoice.id,"invoice.id"),tenantId,requireUuid(invoice.enquiryId,"invoice.enquiryId"),
                invoice.quoteId ? requireUuid(invoice.quoteId,"invoice.quoteId") : null,invoice.reference,
                invoice.description,invoice.amountMinor,invoice.dueAt,userId,invoice.createdAt,invoice.updatedAt]);
            return mapInvoice(r.rows[0]);
          },
          async claimInvoiceCreationIdempotency({ idempotencyKey, requestHash, enquiryId, quoteId }) {
            await client.query(`INSERT INTO invoice_creation_idempotency
              (tenant_id,idempotency_key,request_hash,enquiry_id,quote_id,created_by)
              VALUES ($1,$2,$3,$4,$5,$6)
              ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
              [tenantId,idempotencyKey,requestHash,requireUuid(enquiryId,"idempotency.enquiryId"),
                requireUuid(quoteId,"idempotency.quoteId"),userId]);
            const r = await client.query(`SELECT request_hash,enquiry_id,quote_id,invoice_id
              FROM invoice_creation_idempotency
              WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`,[tenantId,idempotencyKey]);
            const row = r.rows[0];
            return row ? { requestHash:row.request_hash,enquiryId:row.enquiry_id,
              quoteId:row.quote_id,invoiceId:row.invoice_id } : null;
          },
          async completeInvoiceCreationIdempotency(idempotencyKey, invoiceId) {
            const r = await client.query(`UPDATE invoice_creation_idempotency SET invoice_id=$3
              WHERE tenant_id=$1 AND idempotency_key=$2 AND invoice_id IS NULL RETURNING invoice_id`,
              [tenantId,idempotencyKey,requireUuid(invoiceId,"invoiceId")]);
            return r.rows.length === 1;
          },
          async getInvoice(id, { forUpdate = false } = {}) {
            const r = await client.query(`SELECT ${INVOICE_COLUMNS} FROM invoices
              WHERE tenant_id=$1 AND id=$2 LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
              [tenantId,requireUuid(id,"invoiceId")]);
            return mapInvoice(r.rows[0]);
          },
          async listInvoices({ enquiryId, status, limit }) {
            const r = await client.query(`SELECT ${INVOICE_COLUMNS} FROM invoices WHERE tenant_id=$1
              AND ($2::uuid IS NULL OR enquiry_id=$2) AND ($3::text IS NULL OR status=$3)
              ORDER BY created_at DESC,id ASC LIMIT $4`,
              [tenantId,enquiryId ? requireUuid(enquiryId,"enquiryId") : null,status ?? null,limit]);
            return r.rows.map(mapInvoice);
          },
          async updateInvoice(id, expectedVersion, patch) {
            const r = await client.query(`UPDATE invoices SET status=$4,issued_at=$5,updated_at=$6,version=$7
              WHERE tenant_id=$1 AND id=$2 AND version=$3 RETURNING ${INVOICE_COLUMNS}`,
              [tenantId,requireUuid(id,"invoiceId"),expectedVersion,patch.status,patch.issuedAt,patch.updatedAt,patch.version]);
            return mapInvoice(r.rows[0]);
          },
          async getCommercialSummary() {
            const r = await client.query(`
              WITH payment_by_invoice AS (
                SELECT invoice_id,
                  COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='receipt'),0) AS gross_receipts_minor,
                  COALESCE(SUM(amount_minor) FILTER (WHERE entry_type='refund'),0) AS refunds_minor,
                  COALESCE(SUM(CASE WHEN entry_type='receipt' THEN amount_minor ELSE -amount_minor END),0) AS net_minor
                FROM invoice_payments
                WHERE tenant_id=$1
                GROUP BY invoice_id
              )
              SELECT
                (SELECT COUNT(*) FROM enquiries WHERE tenant_id=$1) AS enquiry_count,
                (SELECT COUNT(*) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_count,
                (SELECT COUNT(DISTINCT enquiry_id) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_enquiry_count,
                (SELECT COALESCE(SUM(amount_minor),0) FROM quotes WHERE tenant_id=$1 AND status='accepted') AS accepted_quote_value_minor,
                (SELECT COUNT(*) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoice_count,
                (SELECT COALESCE(SUM(amount_minor),0) FROM invoices WHERE tenant_id=$1 AND status IN ('issued','partially_paid','paid')) AS invoiced_value_minor,
                (SELECT COALESCE(SUM(gross_receipts_minor),0) FROM payment_by_invoice) AS gross_receipts_minor,
                (SELECT COALESCE(SUM(refunds_minor),0) FROM payment_by_invoice) AS refunds_minor,
                (SELECT COALESCE(SUM(net_minor),0) FROM payment_by_invoice) AS net_collected_minor,
                (SELECT COALESCE(SUM(i.amount_minor-COALESCE(p.net_minor,0)),0)
                   FROM invoices i
                   LEFT JOIN payment_by_invoice p ON p.invoice_id=i.id
                   WHERE i.tenant_id=$1 AND i.status IN ('issued','partially_paid','paid')
                ) AS outstanding_minor
            `, [tenantId]);
            return r.rows[0];
          },
          async claimInvoicePaymentIdempotency({ idempotencyKey, requestHash, invoiceId, entryType }) {
            await client.query(`INSERT INTO invoice_payment_idempotency
              (tenant_id,idempotency_key,request_hash,invoice_id,entry_type,created_by)
              VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
              [tenantId,idempotencyKey,requestHash,requireUuid(invoiceId,"idempotency.invoiceId"),entryType,userId]);
            const r=await client.query(`SELECT tenant_id,idempotency_key,request_hash,invoice_id,entry_type,payment_id
              FROM invoice_payment_idempotency WHERE tenant_id=$1 AND idempotency_key=$2 FOR UPDATE`,
              [tenantId,idempotencyKey]);
            const row=r.rows[0];
            return row ? { tenantId:row.tenant_id,idempotencyKey:row.idempotency_key,
              requestHash:row.request_hash,invoiceId:row.invoice_id,entryType:row.entry_type,paymentId:row.payment_id } : null;
          },
          async completeInvoicePaymentIdempotency(idempotencyKey, paymentId) {
            const r=await client.query(`UPDATE invoice_payment_idempotency SET payment_id=$3
              WHERE tenant_id=$1 AND idempotency_key=$2 AND payment_id IS NULL RETURNING payment_id`,
              [tenantId,idempotencyKey,requireUuid(paymentId,"paymentId")]);
            return r.rows.length===1;
          },
          async getInvoicePayment(paymentId) {
            const r=await client.query(`SELECT ${INVOICE_PAYMENT_COLUMNS} FROM invoice_payments
              WHERE tenant_id=$1 AND id=$2 LIMIT 1`,
              [tenantId,requireUuid(paymentId,"paymentId")]);
            return mapInvoicePayment(r.rows[0]);
          },
          async listInvoicePayments(invoiceId) {
            const r = await client.query(`SELECT ${INVOICE_PAYMENT_COLUMNS} FROM invoice_payments
              WHERE tenant_id=$1 AND invoice_id=$2 ORDER BY received_at ASC,id ASC`,
              [tenantId,requireUuid(invoiceId,"invoiceId")]);
            return r.rows.map(mapInvoicePayment);
          },
          async insertInvoicePayment(payment) {
            const r = await client.query(`INSERT INTO invoice_payments
              (id,tenant_id,invoice_id,entry_type,amount_minor,reference,payment_method,reversal_of_payment_id,recorded_by,received_at)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${INVOICE_PAYMENT_COLUMNS}`,
              [requireUuid(payment.id,"payment.id"),tenantId,requireUuid(payment.invoiceId,"payment.invoiceId"),
                payment.entryType,payment.amountMinor,payment.reference,payment.paymentMethod,
                payment.reversalOfPaymentId ? requireUuid(payment.reversalOfPaymentId,"payment.reversalOfPaymentId") : null,
                userId,payment.receivedAt]);
            return mapInvoicePayment(r.rows[0]);
          },
          async appendActivity(event) {
            await client.query(
              `INSERT INTO enquiry_activities
                (id, tenant_id, enquiry_id, actor_user_id, activity_type, summary, metadata, occurred_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
              [requireUuid(event.id, "activity.id"), tenantId,
                requireUuid(event.enquiryId, "activity.enquiryId"), userId,
                event.eventType, event.summary, JSON.stringify(event.metadata ?? {}), event.occurredAt]
            );
          },
          async listActivity({ enquiryId, limit }) {
            const result = await client.query(
              `SELECT ${ACTIVITY_COLUMNS} FROM enquiry_activities
               WHERE tenant_id = $1 AND enquiry_id = $2
               ORDER BY occurred_at DESC, id DESC LIMIT $3`,
              [tenantId, requireUuid(enquiryId, "enquiryId"), limit]
            );
            return result.rows.map(mapActivity);
          },
          async appendAudit(event) {
            await client.query(
              `INSERT INTO audit_events
                (id, tenant_id, actor_user_id, entity_type, entity_id, action, occurred_at, metadata)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
              [event.id, tenantId, userId, event.entityType,
                requireUuid(event.entityId, "audit.entityId"), event.action,
                event.occurredAt, JSON.stringify(event.metadata ?? {})]
            );
          }
        });

        const result = await work(tx);
        // Once COMMIT is sent, a transport failure cannot prove that PostgreSQL
        // rolled back. Never issue ROLLBACK or return this client to the pool.
        commitAttempted = true;
        await client.query("COMMIT");
        begun = false;
        commitAttempted = false;
        return result;
      } catch (error) {
        if (commitAttempted && !isPostgresServerError(error)) {
          discardClientError = error instanceof Error ? error : new Error("PostgreSQL commit acknowledgement was lost.");
          const unknown = new Error(
            "The PostgreSQL commit outcome is unknown; resolve using the original idempotency key.",
            { cause: error }
          );
          unknown.code = "POSTGRES_COMMIT_OUTCOME_UNKNOWN";
          throw unknown;
        }
        if (commitAttempted && isPostgresServerError(error)) {
          // A SQLSTATE is an explicit server response, unlike a dropped
          // connection. The commit was rejected; clean up the transaction.
          commitAttempted = false;
        }
        if (begun) {
          try {
            await client.query("ROLLBACK");
          } catch (rollbackError) {
            // A failed rollback leaves connection state uncertain. Preserve the
            // original operation error but destroy this connection on release.
            discardClientError = rollbackError instanceof Error
              ? rollbackError
              : new Error("PostgreSQL rollback acknowledgement was lost.");
          }
        }
        throw error;
      } finally {
        if (discardClientError) client.release(discardClientError);
        else client.release();
      }
    }
  });
}
