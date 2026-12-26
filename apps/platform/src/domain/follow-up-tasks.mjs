/**
 * Tenant-scoped follow-up tasks and immutable enquiry activity timeline.
 * A verified server-side principal and tenant-bound transactional repository are required.
 */
import { DomainError } from "./enquiries.mjs";

const WRITE_ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member"]);
const READ_ROLES = new Set([...WRITE_ROLES, "read_only"]);

function principal(principal, roles) {
  if (!principal || typeof principal.userId !== "string" ||
      typeof principal.tenantId !== "string" || typeof principal.role !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
  }
  if (!roles.has(principal.role)) throw new DomainError("FORBIDDEN", "Your role cannot perform this action.", 403);
}
function text(value, field, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}
function timestamp(value, field) {
  const date = new Date(value);
  if (value === undefined || value === null || value === "" || Number.isNaN(date.valueOf())) {
    throw new DomainError("VALIDATION_ERROR", field + " must be a valid date and time.");
  }
  return date.toISOString();
}
function frozen(value) { return Object.freeze({ ...value }); }

export function createFollowUpService({ repository, clock = () => new Date(), idFactory }) {
  if (typeof repository?.withTenantTransaction !== "function") throw new TypeError("A tenant transaction repository is required.");
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required.");

  return Object.freeze({
    async create(principalContext, input = {}) {
      principal(principalContext, WRITE_ROLES);
      const enquiryId = text(input.enquiryId, "enquiryId", 128);
      const title = text(input.title, "title", 200);
      const description = input.description == null || input.description === "" ? null : text(input.description, "description", 2000);
      const dueAt = timestamp(input.dueAt, "dueAt");
      const assignedToUserId = input.assignedToUserId == null || input.assignedToUserId === ""
        ? principalContext.userId : text(input.assignedToUserId, "assignedToUserId", 128);
      if (assignedToUserId !== principalContext.userId) {
        throw new DomainError("ASSIGNMENT_NOT_AVAILABLE", "Tasks can currently be assigned only to the signed-in member.");
      }
      const now = clock().toISOString();
      const task = {
        id: idFactory(), tenantId: principalContext.tenantId, enquiryId, title, description,
        assignedToUserId, dueAt, status: "pending", completedAt: null,
        createdBy: principalContext.userId, createdAt: now, updatedAt: now, version: 1
      };
      return repository.withTenantTransaction(principalContext, async tx => {
        const enquiry = await tx.getEnquiry(enquiryId);
        if (!enquiry) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        await tx.insertFollowUpTask(task);
        const activity = {
          id: idFactory(), tenantId: principalContext.tenantId, enquiryId,
          actorUserId: principalContext.userId, activityType: "follow_up_task.created",
          summary: "Follow-up task created: " + title, metadata: { taskId: task.id, dueAt, assignedToUserId },
          occurredAt: now
        };
        await tx.appendActivity({
          id: activity.id, tenantId: activity.tenantId, enquiryId: activity.enquiryId,
          actorUserId: activity.actorUserId, eventType: activity.activityType,
          summary: activity.summary, metadata: activity.metadata, occurredAt: activity.occurredAt
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principalContext.tenantId, actorUserId: principalContext.userId,
          entityType: "follow_up_task", entityId: task.id, action: "follow_up_task.created",
          occurredAt: now, metadata: { enquiryId, dueAt, assignedToUserId }
        });
        return frozen(task);
      });
    },

    async list(principalContext, filters = {}) {
      principal(principalContext, READ_ROLES);
      const enquiryId = filters.enquiryId == null ? null : text(filters.enquiryId, "enquiryId", 128);
      const status = filters.status ?? null;
      if (status !== null && !["pending", "completed", "cancelled"].includes(status)) {
        throw new DomainError("INVALID_TASK_STATUS", "The requested task status is not recognised.");
      }
      const limit = filters.limit ?? 50;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 100.");
      }
      return repository.withTenantTransaction(principalContext, async tx =>
        (await tx.listFollowUpTasks({ enquiryId, status, limit })).map(frozen));
    },

    async complete(principalContext, { taskId, expectedVersion } = {}) {
      principal(principalContext, WRITE_ROLES);
      const id = text(taskId, "taskId", 128);
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw new DomainError("VERSION_REQUIRED", "expectedVersion is required for safe updates.");
      }
      return repository.withTenantTransaction(principalContext, async tx => {
        const current = await tx.getFollowUpTask(id);
        if (!current) throw new DomainError("NOT_FOUND", "Follow-up task not found.", 404);
        if (current.status !== "pending") throw new DomainError("INVALID_TASK_STATE", "Only pending tasks can be completed.");
        if (current.version !== expectedVersion) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        const now = clock().toISOString();
        const updated = await tx.completeFollowUpTask(id, expectedVersion, {
          status: "completed", completedAt: now, updatedAt: now, version: expectedVersion + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), tenantId: principalContext.tenantId, enquiryId: current.enquiryId,
          actorUserId: principalContext.userId, eventType: "follow_up_task.completed",
          summary: "Follow-up task completed: " + current.title,
          metadata: { taskId: id, version: updated.version }, occurredAt: now
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principalContext.tenantId, actorUserId: principalContext.userId,
          entityType: "follow_up_task", entityId: id, action: "follow_up_task.completed",
          occurredAt: now, metadata: { enquiryId: current.enquiryId, version: updated.version }
        });
        return frozen(updated);
      });
    },

    async timeline(principalContext, enquiryId, limit = 100) {
      principal(principalContext, READ_ROLES);
      const id = text(enquiryId, "enquiryId", 128);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 200.");
      }
      return repository.withTenantTransaction(principalContext, async tx => {
        if (!(await tx.getEnquiry(id))) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        return (await tx.listActivity({ enquiryId: id, limit })).map(frozen);
      });
    }
  });
}
