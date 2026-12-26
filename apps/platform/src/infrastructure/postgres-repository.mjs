const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireUuid(value, field) {
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new TypeError(field + " must be a valid UUID.");
  }
  return value;
}

function iso(value) {
  return value instanceof Date ? value.toISOString() : value;
}

function mapEnquiry(row) {
  if (!row) return null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    contactName: row.contact_name,
    businessName: row.business_name,
    email: row.email,
    phone: row.phone,
    source: row.source,
    summary: row.summary,
    status: row.status,
    ownerUserId: row.owner_user_id,
    nextAction: row.next_action,
    nextActionAt: iso(row.next_action_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    createdBy: row.created_by,
    version: row.version
  };
}

const ENQUIRY_COLUMNS = `id, tenant_id, contact_name, business_name, email, phone,
  source, summary, status, owner_user_id, next_action, next_action_at,
  created_at, updated_at, created_by, version`;

export function createPostgresRepository({ pool }) {
  if (!pool || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL-compatible pool with connect() is required.");
  }

  return Object.freeze({
    async withTenantTransaction(principal, work) {
      const tenantId = requireUuid(principal?.tenantId, "principal.tenantId");
      const userId = requireUuid(principal?.userId, "principal.userId");
      if (typeof work !== "function") throw new TypeError("Transaction work callback is required.");

      const client = await pool.connect();
      let begun = false;
      try {
        await client.query("BEGIN");
        begun = true;
        // Transaction-local settings are cleared automatically at COMMIT/ROLLBACK.
        // Values are parameters, never interpolated into SQL.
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
          "SELECT status FROM tenants WHERE id = $1 AND status = 'active' LIMIT 1",
          [tenantId]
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

          async getEnquiry(id) {
            const result = await client.query(
              `SELECT ${ENQUIRY_COLUMNS} FROM enquiries WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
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
              `UPDATE enquiries
               SET status = $4, next_action = $5, next_action_at = $6,
                   updated_at = $7, version = $8
               WHERE tenant_id = $1 AND id = $2 AND version = $3
               RETURNING ${ENQUIRY_COLUMNS}`,
              [tenantId, requireUuid(id, "enquiryId"), expectedVersion, patch.status,
                patch.nextAction, patch.nextActionAt, patch.updatedAt, patch.version]
            );
            return mapEnquiry(result.rows[0]);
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
        await client.query("COMMIT");
        begun = false;
        return result;
      } catch (error) {
        if (begun) {
          try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
        }
        throw error;
      } finally {
        client.release();
      }
    }
  });
}
