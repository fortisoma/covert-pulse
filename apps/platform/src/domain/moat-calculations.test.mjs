import test from "node:test";
import assert from "node:assert/strict";
import { calculateMetric } from "./moat-calculations.mjs";

function definition(unit = "percentage", version = "1.0.0") {
  return {
    metricId: "lead-response", name: "Lead response", intent: "Measure response.",
    numerator: "Qualifying responses", denominator: unit === "percentage" ? "Eligible enquiries" : null,
    population: "Eligible enquiries", window: { type: "rolling", length: 30, unit: "days" },
    exclusions: ["Test records"], source: "Tenant CRM", calculationVersion: version,
    unit, direction: "increase", limitations: "Adapter completeness applies."
  };
}

test("calculates percentage from eligible facts and preserves exclusions", () => {
  const result = calculateMetric({
    definition: definition(),
    calculation: { operation: "percentage", version: "1.0.0" },
    facts: [
      { recordId: "b", eligible: true, numerator: true },
      { recordId: "a", eligible: true, numerator: false },
      { recordId: "test", eligible: false }
    ]
  });
  assert.equal(result.value, 50);
  assert.equal(result.numeratorValue, 1);
  assert.equal(result.denominatorValue, 2);
  assert.equal(result.includedRecordCount, 2);
  assert.equal(result.excludedRecordCount, 1);
  assert.deepEqual(result.sourceRecordIds, ["a", "b"]);
  assert.ok(Object.isFrozen(result));
});

test("calculates sums and averages deterministically", () => {
  const facts = [
    { recordId: "c", eligible: true, value: 30 },
    { recordId: "a", eligible: true, value: 10 },
    { recordId: "b", eligible: true, value: 20 }
  ];
  const sum = calculateMetric({ definition: definition("minutes"), calculation: { operation: "sum", version: "1.0.0" }, facts });
  const average = calculateMetric({ definition: definition("minutes"), calculation: { operation: "average", version: "1.0.0" }, facts });
  assert.equal(sum.value, 60);
  assert.equal(average.value, 20);
  assert.equal(average.numeratorValue, 60);
  assert.equal(average.denominatorValue, 3);
});

test("calculates ratios from separately aggregated numerator and denominator", () => {
  const result = calculateMetric({
    definition: definition("ratio"),
    calculation: { operation: "ratio", version: "1.0.0" },
    facts: [
      { recordId: "a", eligible: true, numerator: 2, denominator: 4 },
      { recordId: "b", eligible: true, numerator: 3, denominator: 6 }
    ]
  });
  assert.equal(result.value, 0.5);
  assert.equal(result.numeratorValue, 5);
  assert.equal(result.denominatorValue, 10);
});

test("calculates counts and extrema from eligible records only", () => {
  const count = calculateMetric({
    definition: definition("count"),
    calculation: { operation: "count", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true }, { recordId: "b", eligible: false }, { recordId: "c", eligible: true }]
  });
  assert.equal(count.value, 2);
  const facts = [
    { recordId: "a", eligible: true, value: 9 },
    { recordId: "b", eligible: true, value: 3 },
    { recordId: "c", eligible: false, value: 1 }
  ];
  const minimum = calculateMetric({ definition: definition("score"), calculation: { operation: "minimum", version: "1.0.0" }, facts });
  const maximum = calculateMetric({ definition: definition("score"), calculation: { operation: "maximum", version: "1.0.0" }, facts });
  assert.equal(minimum.value, 3);
  assert.equal(maximum.value, 9);
});

test("rejects duplicate inputs, empty populations and zero denominators", () => {
  assert.throws(() => calculateMetric({
    definition: definition(), calculation: { operation: "percentage", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: true }, { recordId: "a", eligible: true, numerator: false }]
  }), { code: "METRIC_INPUT_DUPLICATE" });
  assert.throws(() => calculateMetric({
    definition: definition(), calculation: { operation: "percentage", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: false }],
    emptyPopulationPolicy: { metricId: "lead-response", calculationVersion: "1.0.0", version: "1.0.0", action: "block" }
  }), { code: "METRIC_POPULATION_EMPTY" });
  assert.throws(() => calculateMetric({
    definition: definition("ratio"), calculation: { operation: "ratio", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: 2, denominator: 0 }]
  }), { code: "METRIC_DENOMINATOR_INVALID" });
});

test("requires an explicit metric-version-bound policy for empty source populations", () => {
  assert.throws(() => calculateMetric({
    definition: definition("count"), calculation: { operation: "count", version: "1.0.0" }, facts: []
  }), { code: "METRIC_EMPTY_POPULATION_POLICY_REQUIRED" });
  const result = calculateMetric({
    definition: definition("count"), calculation: { operation: "count", version: "1.0.0" }, facts: [],
    emptyPopulationPolicy: { metricId: "lead-response", calculationVersion: "1.0.0", version: "2.1.0", action: "zero" }
  });
  assert.equal(result.value, 0);
  assert.equal(result.resultState, "defined");
  assert.equal(result.emptyPopulationPolicyVersion, "2.1.0");
  assert.equal(result.includedRecordCount, 0);
  assert.deepEqual(result.sourceRecordIds, []);
});

test("an empty percentage population is undefined, not an invented zero", () => {
  const result = calculateMetric({
    definition: definition("percentage"), calculation: { operation: "percentage", version: "1.0.0" }, facts: [],
    emptyPopulationPolicy: { metricId: "lead-response", calculationVersion: "1.0.0", version: "1.0.0", action: "undefined" }
  });
  assert.equal(result.value, null);
  assert.equal(result.resultState, "undefined");
  assert.equal(result.denominatorValue, null);
});

test("empty-population policies are metric/version bound and mathematically constrained", () => {
  const base = { metricId: "lead-response", calculationVersion: "1.0.0", version: "1.0.0", action: "zero" };
  assert.throws(() => calculateMetric({
    definition: definition("count"), calculation: { operation: "count", version: "1.0.0" }, facts: [],
    emptyPopulationPolicy: { ...base, metricId: "other-metric" }
  }), { code: "METRIC_EMPTY_POPULATION_POLICY_SCOPE_MISMATCH" });
  assert.throws(() => calculateMetric({
    definition: definition("percentage"), calculation: { operation: "percentage", version: "1.0.0" }, facts: [],
    emptyPopulationPolicy: base
  }), { code: "METRIC_EMPTY_POPULATION_ZERO_UNSUPPORTED" });
});

test("rejects calculation version and operation-unit mismatches", () => {
  assert.throws(() => calculateMetric({
    definition: definition(), calculation: { operation: "percentage", version: "2.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: true }]
  }), { code: "METRIC_CALCULATION_VERSION_MISMATCH" });
  assert.throws(() => calculateMetric({
    definition: definition("minutes"), calculation: { operation: "percentage", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: true }]
  }), { code: "METRIC_OPERATION_UNIT_MISMATCH" });
});

test("requires safe integer inputs and results for count/currency units", () => {
  assert.throws(() => calculateMetric({
    definition: definition("currency_minor"), calculation: { operation: "sum", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, value: 1.5 }]
  }), { code: "METRIC_INPUT_INVALID" });
});

test("rejects unknown operations and malformed facts", () => {
  assert.throws(() => calculateMetric({
    definition: definition(), calculation: { operation: "magic", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: true }]
  }), { code: "METRIC_OPERATION_INVALID" });
  assert.throws(() => calculateMetric({
    definition: definition(), calculation: { operation: "percentage", version: "1.0.0" },
    facts: [{ recordId: "a", eligible: true, numerator: 1 }]
  }), { code: "METRIC_INPUT_INVALID" });
});
