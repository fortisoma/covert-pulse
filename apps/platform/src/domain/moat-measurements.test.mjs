import test from "node:test";
import assert from "node:assert/strict";
import {
  validateGovernedEvidenceReference,
  validateGovernedEvidenceReferences,
  validateMetricDefinition,
  validateMetricDefinitions
} from "./moat-measurements.mjs";

const digest = "a".repeat(64);

function governedEvidence(overrides = {}) {
  return {
    ref: "evidence://tenant-a/pilot/001",
    evidenceType: "pilot_metric",
    capturedAt: "2026-12-27T08:00:00Z",
    sourceSystem: "contractor-crm-export",
    sourceOwner: "tenant-a",
    rightsBasis: "tenant_provided",
    permittedPurpose: "Validate enquiry response performance for tenant-a.",
    retentionClass: "source_controlled",
    retentionUntil: null,
    integrity: { algorithm: "sha256", digest },
    limitation: "Small pilot cohort.",
    ...overrides
  };
}

function metric(overrides = {}) {
  return {
    metricId: "lead-response-within-target",
    name: "Leads responded to within target",
    intent: "Measure timely first meaningful response.",
    numerator: "Distinct eligible enquiries with a qualifying first response within target.",
    denominator: "Distinct eligible enquiries received in the measurement window.",
    population: "New inbound enquiries for the selected tenant and channel.",
    window: { type: "rolling", length: 30, unit: "days" },
    exclusions: ["Test enquiries", "Duplicate spam"],
    source: "Tenant enquiry and activity records",
    calculationVersion: "1.0.0",
    unit: "percentage",
    direction: "increase",
    limitations: "Response timestamps depend on complete activity capture.",
    ...overrides
  };
}

test("normalises a complete governed evidence reference", () => {
  const result = validateGovernedEvidenceReference(governedEvidence());
  assert.equal(result.integrity.algorithm, "sha256");
  assert.equal(result.capturedAt, "2026-12-27T08:00:00.000Z");
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.integrity));
});

test("rejects missing rights, purpose, source ownership and retention", () => {
  for (const field of ["rightsBasis", "permittedPurpose", "sourceOwner", "retentionClass"]) {
    const input = governedEvidence();
    delete input[field];
    assert.throws(() => validateGovernedEvidenceReference(input));
  }
});

test("rejects unsupported rights basis and retention class", () => {
  assert.throws(() => validateGovernedEvidenceReference(governedEvidence({ rightsBasis: "anything" })), {
    code: "EVIDENCE_RIGHTS_UNRECOGNISED"
  });
  assert.throws(() => validateGovernedEvidenceReference(governedEvidence({ retentionClass: "forever" })), {
    code: "EVIDENCE_RETENTION_UNRECOGNISED"
  });
});

test("validates integrity digest format for declared algorithm", () => {
  assert.throws(() => validateGovernedEvidenceReference(governedEvidence({
    integrity: { algorithm: "sha256", digest: "not-a-digest" }
  })), { code: "EVIDENCE_INTEGRITY_INVALID" });
});

test("rejects duplicate evidence references", () => {
  assert.throws(() => validateGovernedEvidenceReferences([
    governedEvidence(), governedEvidence()
  ]), { code: "VALIDATION_ERROR" });
});

test("normalises a reproducible metric definition", () => {
  const result = validateMetricDefinition(metric());
  assert.equal(result.calculationVersion, "1.0.0");
  assert.equal(result.window.length, 30);
  assert.ok(Object.isFrozen(result));
});

test("percentage metrics require a denominator", () => {
  assert.throws(() => validateMetricDefinition(metric({ denominator: null })), {
    code: "METRIC_DENOMINATOR_REQUIRED"
  });
});

test("metric definitions require an explicit population, window, source and limitations", () => {
  for (const field of ["population", "window", "source", "limitations"]) {
    const input = metric();
    delete input[field];
    assert.throws(() => validateMetricDefinition(input));
  }
});

test("rejects unknown metric units and directions", () => {
  assert.throws(() => validateMetricDefinition(metric({ unit: "vibes" })), {
    code: "METRIC_UNIT_INVALID"
  });
  assert.throws(() => validateMetricDefinition(metric({ direction: "whatever" })), {
    code: "METRIC_DIRECTION_INVALID"
  });
});

test("requires at least one metric and unique metric identifiers", () => {
  assert.throws(() => validateMetricDefinitions([]), { code: "METRIC_DEFINITIONS_REQUIRED" });
  assert.throws(() => validateMetricDefinitions([metric(), metric()]), { code: "VALIDATION_ERROR" });
});
