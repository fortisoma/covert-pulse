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

function mapTask(row) {
  if (!row) return null;
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    title: row.title, description: row.description,
    assignedToUserId: row.assigned_to_user_id, dueAt: iso(row.due_at),
    status: row.status, createdBy: row.created_by,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    completedAt: iso(row.completed_at), completedBy: row.completed_by,
    version: row.version
  };
}

function mapActivity(row) {
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    actorUserId: row.actor_user_id, eventType: row.event_type,
    summary: row.summary, occurredAt: iso(row.occurred_at), metadata: row.metadata
  };
}

const TASK_COLUMNS = `id, tenant_id, enquiry_id, title, description,
  assigned_to_user_id, due_at, status, created_by, created_at, updated_at,
  completed_at, completed_by, version`;
function mapTask(row) {
  if (!row) return null;
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    title: row.title, description: row.description, assignedToUserId: row.assigned_to_user_id,
    dueAt: iso(row.due_at), status: row.status, completedAt: iso(row.completed_at),
    createdBy: row.created_by, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
    version: row.version
  };
}
function mapActivity(row) {
  if (!row) return null;
  return {
    id: row.id, tenantId: row.tenant_id, enquiryId: row.enquiry_id,
    actorUserId: row.actor_user_id, activityType: row.activity_type, summary: row.summary,
    metadata: row.metadata, occurredAt: iso(row.occurred_at)
  };
}
const TASK_COLUMNS = `id, tenant_id, enquiry_id, title, description, assigned_to_user_id,
  due_at, status, completed_at, created_by, created_at, updated_at, version`;
const ACTIVITY_COLUMNS = `id, tenant_id, enquiry_id, actor_user_id, activity_type,
  summary, metadata, occurred_at`;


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


          async insertTask(record) {
            const result = await client.query(
              `INSERT INTO follow_up_tasks
                (id, tenant_id, enquiry_id, title, description, assigned_to_user_id,
                 due_at, status, completed_at, created_by, created_at, updated_at, version)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
               RETURNING ${TASK_COLUMNS}`,
              [record.id, tenantId, requireUuid(record.enquiryId, "task.enquiryId"),
                record.title, record.description, requireUuid(record.assignedToUserId, "task.assignedToUserId"),
                record.dueAt, record.status, record.completedAt, userId,
                record.createdAt, record.updatedAt, record.version]
            );
            return mapTask(result.rows[0]);
          },

          async getTask(id) {
            const result = await client.query(
              `SELECT ${TASK_COLUMNS} FROM follow_up_tasks WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
              [tenantId, requireUuid(id, "taskId")]
            );
            return mapTask(result.rows[0]);
          },

          async listTasks({ enquiryId, status, limit }) {
            const result = await client.query(
              `SELECT ${TASK_COLUMNS} FROM follow_up_tasks
               WHERE tenant_id = $1
                 AND ($2::uuid IS NULL OR enquiry_id = $2)
                 AND ($3::text IS NULL OR status = $3)
               ORDER BY due_at ASC, id ASC LIMIT $4`,
              [tenantId, enquiryId ? requireUuid(enquiryId, "enquiryId") : null, status ?? null, limit]
            );
            return result.rows.map(mapTask);
          },

          async completeTask(id, expectedVersion, patch) {
            const result = await client.query(
              `UPDATE follow_up_tasks
               SET status = $4, completed_at = $5, updated_at = $6, version = $7
               WHERE tenant_id = $1 AND id = $2 AND version = $3 AND status = 'pending'
               RETURNING ${TASK_COLUMNS}`,
              [tenantId, requireUuid(id, "taskId"), expectedVersion,
                patch.status, patch.completedAt, patch.updatedAt, patch.version]
            );
            return mapTask(result.rows[0]);
          },

          async insertActivity(record) {
            const result = await client.query(
              `INSERT INTO enquiry_activities
                (id, tenant_id, enquiry_id, actor_user_id, activity_type, summary, metadata, occurred_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
               RETURNING ${ACTIVITY_COLUMNS}`,
              [record.id, tenantId, requireUuid(record.enquiryId, "activity.enquiryId"),
                userId, record.activityType, record.summary,
                JSON.stringify(record.metadata ?? {}), record.occurredAt]
            );
            return mapActivity(result.rows[0]);
          },

          async listActivities({ enquiryId, limit }) {
            const result = await client.query(
              `SELECT ${ACTIVITY_COLUMNS} FROM enquiry_activities
               WHERE tenant_id = $1 AND enquiry_id = $2
               ORDER BY occurred_at DESC, id DESC LIMIT $3`,
              [tenantId, requireUuid(enquiryId, "enquiryId"), limit]
            );
            return result.rows.map(mapActivity);
          },

          async insertFollowUpTask(task) {
            const result = await client.query(
              `INSERT INTO follow_up_tasks
                (id, tenant_id, enquiry_id, title, description, assigned_to_user_id,
                 due_at, status, created_by, created_at, updated_at, version)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,1)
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
               WHERE tenant_id = $1 AND enquiry_id = $2
                 AND ($3::text IS NULL OR status = $3)
               ORDER BY due_at ASC, id ASC LIMIT $4`,
              [tenantId, requireUuid(enquiryId, "enquiryId"), status ?? null, limit]
            );
            return result.rows.map(mapTask);
          },

          async completeFollowUpTask(id, expectedVersion, patch) {
            const result = await client.query(
              `UPDATE follow_up_tasks
               SET status = 'completed', completed_at = $4, completed_by = $5,
                   updated_at = $6, version = $7
               WHERE tenant_id = $1 AND id = $2 AND version = $3 AND status = 'open'
               RETURNING ${TASK_COLUMNS}`,
              [tenantId, requireUuid(id, "taskId"), expectedVersion,
                patch.completedAt, userId, patch.updatedAt, patch.version]
            );
            return mapTask(result.rows[0]);
          },

          async appendActivity(event) {
            await client.query(
              `INSERT INTO enquiry_activity
                (id, tenant_id, enquiry_id, actor_user_id, event_type, summary, occurred_at, metadata)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
              [requireUuid(event.id, "activity.id"), tenantId,
                requireUuid(event.enquiryId, "activity.enquiryId"), userId,
                event.eventType, event.summary, event.occurredAt,
                JSON.stringify(event.metadata ?? {})]
            );
          },

          async listActivity({ enquiryId, limit }) {
            const result = await client.query(
              `SELECT id, tenant_id, enquiry_id, actor_user_id, event_type,
                      summary, occurred_at, metadata
               FROM enquiry_activity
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
