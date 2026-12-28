/**
 * Tenant-scoped follow-up task and enquiry activity domain service.
 * The principal must come from a verified server-side session and membership.
 */
import { DomainError } from "./enquiries.mjs";

const READ_ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member", "read_only"]);
const WRITE_ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member"]);

function principalFor(principal, roles) {
  if (!principal || typeof principal.userId !== "string" ||
      typeof principal.tenantId !== "string" || typeof principal.role !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
  }
  if (!roles.has(principal.role)) throw new DomainError("FORBIDDEN", "Your role cannot perform this action.", 403);
}

function text(value, field, max = 240) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return value.trim();
}

function timestamp(value, field) {
  const isoDateTime = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/;
  if (typeof value !== "string") {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO 8601 date-time with an explicit timezone.");
  }
  const match = isoDateTime.exec(value);
  if (!match) {
    throw new DomainError("VALIDATION_ERROR", field + " must be an ISO 8601 date-time with an explicit timezone.");
  }
  const [, year, month, day, hour, minute, second, zone] = match;
  const calendarDate = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  const validCalendarDate = calendarDate.getUTCFullYear() === Number(year) &&
    calendarDate.getUTCMonth() === Number(month) - 1 &&
    calendarDate.getUTCDate() === Number(day);
  const validClockTime = Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59;
  const validOffset = zone === "Z" ||
    (Number(zone.slice(1, 3)) <= 23 && Number(zone.slice(4, 6)) <= 59);
  const parsed = new Date(value);
  if (!validCalendarDate || !validClockTime || !validOffset || Number.isNaN(parsed.valueOf())) {
    throw new DomainError("VALIDATION_ERROR", field + " must be a valid ISO 8601 date-time.");
  }
  return parsed.toISOString();
}

function immutable(value) { return Object.freeze({ ...value }); }

export function createFollowUpService({ repository, clock = () => new Date(), idFactory }) {
  if (typeof repository?.withTenantTransaction !== "function") throw new TypeError("A tenant transaction repository is required.");
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required.");

  return Object.freeze({
    async createTask(principal, input = {}) {
      principalFor(principal, WRITE_ROLES);
      const enquiryId = text(input.enquiryId, "enquiryId", 128);
      const title = text(input.title, "title", 200);
      const dueAt = timestamp(input.dueAt, "dueAt");
      const description = input.description == null ? null : text(input.description, "description", 2000);
      const assignedToUserId = input.assignedToUserId == null ? principal.userId : text(input.assignedToUserId, "assignedToUserId", 128);
      if (assignedToUserId !== principal.userId) {
        throw new DomainError("FORBIDDEN", "Tasks can only be assigned to the active member creating them in this release.", 403);
      }
      const now = clock().toISOString();
      const task = {
        id: idFactory(), tenantId: principal.tenantId, enquiryId, title, description,
        assignedToUserId, dueAt, status: "pending", createdBy: principal.userId,
        createdAt: now, updatedAt: now, completedAt: null, version: 1
      };
      return repository.withTenantTransaction(principal, async tx => {
        const enquiry = await tx.getEnquiry(enquiryId);
        if (!enquiry) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        await tx.insertFollowUpTask(task);
        await tx.appendActivity({
          id: idFactory(), tenantId: principal.tenantId, enquiryId, actorUserId: principal.userId,
          eventType: "follow_up_task.created", summary: "Follow-up task created: " + title,
          occurredAt: now, metadata: { taskId: task.id, assignedToUserId, dueAt }
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principal.tenantId, actorUserId: principal.userId,
          entityType: "follow_up_task", entityId: task.id, action: "follow_up_task.created",
          occurredAt: now, metadata: { enquiryId, assignedToUserId, dueAt }
        });
        return immutable(task);
      });
    },

    async listTasks(principal, { enquiryId, status, limit = 50 } = {}) {
      principalFor(principal, READ_ROLES);
      const id = enquiryId == null ? null : text(enquiryId, "enquiryId", 128);
      if (status !== undefined && !["pending", "completed", "cancelled"].includes(status)) {
        throw new DomainError("VALIDATION_ERROR", "Task status is not recognised.");
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 100.");
      }
      return repository.withTenantTransaction(principal, async tx => {
        if (id && !await tx.getEnquiry(id)) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        return (await tx.listFollowUpTasks({ enquiryId: id, status, limit })).map(immutable);
      });
    },

    async completeTask(principal, { taskId, expectedVersion } = {}) {
      principalFor(principal, WRITE_ROLES);
      const id = text(taskId, "taskId", 128);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion === Number.MAX_SAFE_INTEGER) {
        throw new DomainError("VERSION_REQUIRED", "expectedVersion is required for safe updates.");
      }
      return repository.withTenantTransaction(principal, async tx => {
        const current = await tx.getFollowUpTask(id);
        if (!current) throw new DomainError("NOT_FOUND", "Follow-up task not found.", 404);
        if (current.status !== "pending") throw new DomainError("TASK_NOT_OPEN", "Only open tasks can be completed.");
        if (current.version !== expectedVersion) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        if (current.assignedToUserId !== principal.userId) {
          throw new DomainError("FORBIDDEN", "Tasks can only be completed by their assigned member in this release.", 403);
        }
        const now = clock().toISOString();
        const updated = await tx.completeFollowUpTask(id, expectedVersion, {
          status: "completed", completedAt: now,
          updatedAt: now, version: expectedVersion + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), tenantId: principal.tenantId, enquiryId: current.enquiryId,
          actorUserId: principal.userId, eventType: "follow_up_task.completed",
          summary: "Follow-up task completed: " + current.title, occurredAt: now,
          metadata: { taskId: id, version: updated.version }
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principal.tenantId, actorUserId: principal.userId,
          entityType: "follow_up_task", entityId: id, action: "follow_up_task.completed",
          occurredAt: now, metadata: { enquiryId: current.enquiryId, version: updated.version }
        });
        return immutable(updated);
      });
    },

    async cancelTask(principal, { taskId, expectedVersion } = {}) {
      principalFor(principal, WRITE_ROLES);
      const id = text(taskId, "taskId", 128);
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1 || expectedVersion === Number.MAX_SAFE_INTEGER) {
        throw new DomainError("VERSION_REQUIRED", "expectedVersion is required for safe updates.");
      }
      return repository.withTenantTransaction(principal, async tx => {
        const current = await tx.getFollowUpTask(id);
        if (!current) throw new DomainError("NOT_FOUND", "Follow-up task not found.", 404);
        if (current.status !== "pending") throw new DomainError("TASK_NOT_OPEN", "Only open tasks can be cancelled.");
        if (current.version !== expectedVersion) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        if (current.assignedToUserId !== principal.userId) {
          throw new DomainError("FORBIDDEN", "Tasks can only be cancelled by their assigned member in this release.", 403);
        }
        const now = clock().toISOString();
        const updated = await tx.cancelFollowUpTask(id, expectedVersion, {
          status: "cancelled", completedAt: null,
          updatedAt: now, version: expectedVersion + 1
        });
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This task changed elsewhere. Refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), tenantId: principal.tenantId, enquiryId: current.enquiryId,
          actorUserId: principal.userId, eventType: "follow_up_task.cancelled",
          summary: "Follow-up task cancelled: " + current.title, occurredAt: now,
          metadata: { taskId: id, version: updated.version }
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principal.tenantId, actorUserId: principal.userId,
          entityType: "follow_up_task", entityId: id, action: "follow_up_task.cancelled",
          occurredAt: now, metadata: { enquiryId: current.enquiryId, version: updated.version }
        });
        return immutable(updated);
      });
    },

    async listActivity(principal, { enquiryId, limit = 100 } = {}) {
      principalFor(principal, READ_ROLES);
      const id = text(enquiryId, "enquiryId", 128);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 200.");
      }
      return repository.withTenantTransaction(principal, async tx => {
        if (!await tx.getEnquiry(id)) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        return (await tx.listActivity({ enquiryId: id, limit })).map(immutable);
      });
    }
  });
}
