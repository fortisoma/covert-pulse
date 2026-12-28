/**
 * COVERT PULSE enquiry domain service.
 *
 * Security boundary: principal MUST be constructed server-side from a verified
 * session and active tenant membership. Never pass a browser-supplied principal.
 * Repository methods MUST enforce tenant scope in the database, not just here.
 */
export const ENQUIRY_STATUSES = Object.freeze([
  "new",
  "contacted",
  "survey_required",
  "quoted",
  "follow_up",
  "won",
  "lost",
  "deferred",
  "disqualified"
]);

const TERMINAL = new Set(["won", "lost", "deferred", "disqualified"]);
const TRANSITIONS = Object.freeze({
  new: new Set(["contacted", "survey_required", "disqualified"]),
  contacted: new Set(["survey_required", "quoted", "follow_up", "won", "lost", "deferred", "disqualified"]),
  survey_required: new Set(["contacted", "quoted", "deferred", "disqualified"]),
  quoted: new Set(["follow_up", "won", "lost", "deferred"]),
  follow_up: new Set(["quoted", "won", "lost", "deferred", "disqualified"]),
  won: new Set(),
  lost: new Set(["new"]),
  deferred: new Set(["new", "contacted"]),
  disqualified: new Set()
});

const WRITE_ROLES = new Set(["tenant_owner", "administrator", "manager", "team_member"]);
const READ_ROLES = new Set([...WRITE_ROLES, "read_only"]);

export class DomainError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
  }
}

function requirePrincipal(principal, roles) {
  if (!principal || typeof principal.userId !== "string" ||
      typeof principal.tenantId !== "string" || typeof principal.role !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
  }
  if (!roles.has(principal.role)) {
    throw new DomainError("FORBIDDEN", "Your role cannot perform this action.", 403);
  }
}

function requiredText(value, field, max = 160) {
  if (typeof value !== "string") {
    throw new DomainError("VALIDATION_ERROR", field + " is required.");
  }
  const clean = value.trim();
  if (!clean || clean.length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must contain 1 to " + max + " characters.");
  }
  return clean;
}

function optionalText(value, field, max = 2000) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || value.trim().length > max) {
    throw new DomainError("VALIDATION_ERROR", field + " must be at most " + max + " characters.");
  }
  return value.trim() || null;
}

function snapshot(record) {
  return Object.freeze({ ...record });
}

function assertRepository(repository) {
  for (const method of ["withTenantTransaction"]) {
    if (typeof repository?.[method] !== "function") {
      throw new TypeError("Repository must implement " + method + "().");
    }
  }
}

/**
 * Repository transaction contract:
 * withTenantTransaction({ tenantId, userId, role }, async tx => {
 *   tx.getEnquiry(id), tx.listEnquiries(filters), tx.insertEnquiry(record),
 *   tx.updateEnquiry(id, expectedVersion, patch), tx.appendActivity(event), tx.appendAudit(event)
 * })
 * Every tx method must be tenant-bound and reject records outside tenantId.
 */
export function createEnquiryService({ repository, clock = () => new Date(), idFactory }) {
  assertRepository(repository);
  if (typeof idFactory !== "function") throw new TypeError("idFactory is required.");

  return Object.freeze({
    async create(principal, input) {
      requirePrincipal(principal, WRITE_ROLES);
      const contactName = requiredText(input?.contactName, "contactName");
      const businessName = optionalText(input?.businessName, "businessName", 160);
      const email = optionalText(input?.email, "email", 254);
      const phone = optionalText(input?.phone, "phone", 40);
      const source = optionalText(input?.source, "source", 80);
      const summary = optionalText(input?.summary, "summary", 2000);
      if (!email && !phone) {
        throw new DomainError("CONTACT_METHOD_REQUIRED", "Provide an email address or phone number.");
      }
      const now = clock().toISOString();
      const record = {
        id: idFactory(),
        tenantId: principal.tenantId,
        contactName,
        businessName,
        email,
        phone,
        source,
        summary,
        status: "new",
        ownerUserId: principal.userId,
        nextAction: "Review new enquiry",
        nextActionAt: null,
        createdAt: now,
        updatedAt: now,
        createdBy: principal.userId,
        version: 1
      };
      return repository.withTenantTransaction(principal, async tx => {
        await tx.insertEnquiry(record);
        await tx.appendActivity({
          id: idFactory(), tenantId: principal.tenantId, enquiryId: record.id,
          actorUserId: principal.userId, eventType: "enquiry.created",
          summary: "Enquiry created for " + contactName, occurredAt: now,
          metadata: { status: "new", source }
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principal.tenantId, actorUserId: principal.userId,
          entityType: "enquiry", entityId: record.id, action: "enquiry.created",
          occurredAt: now, metadata: { status: "new" }
        });
        return snapshot(record);
      });
    },

    async list(principal, filters = {}) {
      requirePrincipal(principal, READ_ROLES);
      const limit = filters.limit === undefined ? 50 : filters.limit;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new DomainError("VALIDATION_ERROR", "limit must be an integer from 1 to 100.");
      }
      if (filters.status !== undefined && !ENQUIRY_STATUSES.includes(filters.status)) {
        throw new DomainError("INVALID_STATUS", "The requested enquiry status is not recognised.");
      }
      return repository.withTenantTransaction(principal, async tx => {
        const rows = await tx.listEnquiries({ status: filters.status, limit });
        return rows.map(snapshot);
      });
    },

    async get(principal, enquiryId) {
      requirePrincipal(principal, READ_ROLES);
      const id = requiredText(enquiryId, "enquiryId", 128);
      return repository.withTenantTransaction(principal, async tx => {
        const record = await tx.getEnquiry(id);
        if (!record) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        return snapshot(record);
      });
    },

    async transition(principal, { enquiryId, toStatus, expectedVersion, nextAction, nextActionAt }) {
      requirePrincipal(principal, WRITE_ROLES);
      const id = requiredText(enquiryId, "enquiryId", 128);
      if (!ENQUIRY_STATUSES.includes(toStatus)) {
        throw new DomainError("INVALID_STATUS", "The requested enquiry status is not recognised.");
      }
      if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
        throw new DomainError("VERSION_REQUIRED", "expectedVersion is required for safe updates.");
      }
      const cleanNextAction = optionalText(nextAction, "nextAction", 240);
      let cleanNextActionAt = null;
      if (nextActionAt !== undefined && nextActionAt !== null && nextActionAt !== "") {
        const parsed = new Date(nextActionAt);
        if (Number.isNaN(parsed.valueOf())) throw new DomainError("VALIDATION_ERROR", "nextActionAt must be a valid date.");
        cleanNextActionAt = parsed.toISOString();
      }
      return repository.withTenantTransaction(principal, async tx => {
        const current = await tx.getEnquiry(id);
        if (!current) throw new DomainError("NOT_FOUND", "Enquiry not found.", 404);
        if (current.version !== expectedVersion) {
          throw new DomainError("VERSION_CONFLICT", "This enquiry changed elsewhere. Refresh before retrying.", 409);
        }
        if (!TRANSITIONS[current.status]?.has(toStatus)) {
          throw new DomainError("INVALID_TRANSITION", "This status transition is not permitted.");
        }
        const now = clock().toISOString();
        const patch = {
          status: toStatus,
          nextAction: TERMINAL.has(toStatus) ? null : (nextAction === undefined ? current.nextAction : cleanNextAction),
          nextActionAt: TERMINAL.has(toStatus) ? null : (nextActionAt === undefined ? current.nextActionAt : cleanNextActionAt),
          updatedAt: now,
          version: current.version + 1
        };
        const updated = await tx.updateEnquiry(id, expectedVersion, patch);
        if (!updated) throw new DomainError("VERSION_CONFLICT", "This enquiry changed elsewhere. Refresh before retrying.", 409);
        await tx.appendActivity({
          id: idFactory(), tenantId: principal.tenantId, enquiryId: id,
          actorUserId: principal.userId, eventType: "enquiry.status_changed",
          summary: "Enquiry status changed from " + current.status + " to " + toStatus,
          occurredAt: now, metadata: { from: current.status, to: toStatus, version: updated.version }
        });
        await tx.appendAudit({
          id: idFactory(), tenantId: principal.tenantId, actorUserId: principal.userId,
          entityType: "enquiry", entityId: id, action: "enquiry.status_changed",
          occurredAt: now, metadata: { from: current.status, to: toStatus, version: updated.version }
        });
        return snapshot(updated);
      });
    }
  });
}
