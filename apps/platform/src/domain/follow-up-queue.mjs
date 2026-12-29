/**
 * Read-only projection over a complete, already tenant-scoped enquiry snapshot.
 * Does not schedule or send messages. The caller must enforce database tenant scope.
 */
const ACTIVE = new Set(["new", "contacted", "survey_required", "quoted", "follow_up"]);
const STATUSES = new Set([...ACTIVE, "won", "lost", "deferred", "disqualified"]);

export function buildFollowUpQueue({ tenantId, enquiries, asOf, limit = 50 }) {
  if (typeof tenantId !== "string" || !tenantId.trim() || tenantId !== tenantId.trim()) {
    throw new TypeError("A canonical tenantId is required.");
  }
  if (!(asOf instanceof Date) || !Number.isFinite(asOf.getTime())) {
    throw new TypeError("asOf must be a valid Date.");
  }
  if (!Array.isArray(enquiries) || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError("Invalid enquiries or limit.");
  }
  const seen = new Set();
  const due = [];
  for (const record of enquiries) {
    if (!record || record.tenantId !== tenantId) {
      throw new TypeError("Cross-tenant or malformed enquiry snapshot.");
    }
    if (typeof record.id !== "string" || !record.id || seen.has(record.id)) {
      throw new TypeError("Missing or duplicate enquiry ID.");
    }
    seen.add(record.id);
    if (!STATUSES.has(record.status)) throw new TypeError("Unknown enquiry status.");
    if (record.nextActionAt === null) continue;
    if (typeof record.nextActionAt !== "string" ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(record.nextActionAt)) {
      throw new TypeError("Invalid follow-up timestamp.");
    }
    const date = new Date(record.nextActionAt);
    if (!Number.isFinite(date.getTime()) ||
        date.toISOString() !== record.nextActionAt.replace(/(?:\.\d{1,3})?Z$/, m =>
          m === "Z" ? ".000Z" : "." + m.slice(1, -1).padEnd(3, "0") + "Z")) {
      throw new TypeError("Invalid follow-up timestamp.");
    }
    if (!ACTIVE.has(record.status) || date > asOf) continue;
    if (typeof record.nextAction !== "string" || !record.nextAction.trim()) {
      throw new TypeError("Due enquiry has no actionable follow-up.");
    }
    due.push(Object.freeze({
      enquiryId: record.id,
      status: record.status,
      nextAction: record.nextAction,
      dueAt: date.toISOString()
    }));
  }
  due.sort((a, b) => (a.dueAt < b.dueAt ? -1 : a.dueAt > b.dueAt ? 1 : a.enquiryId < b.enquiryId ? -1 : a.enquiryId > b.enquiryId ? 1 : 0));
  return Object.freeze({ totalDue: due.length, items: Object.freeze(due.slice(0, limit)) });
}
