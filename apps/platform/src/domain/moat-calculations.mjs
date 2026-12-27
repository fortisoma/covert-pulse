import { DomainError } from "./enquiries.mjs";
import { validateMetricDefinition } from "./moat-measurements.mjs";

const OPERATIONS = Object.freeze(["count", "sum", "average", "percentage", "ratio", "minimum", "maximum"]);
const MAX_FACTS = 10000;
const INTEGER_UNITS = new Set(["count", "currency_minor"]);

function fail(code, message) { throw new DomainError(code, message); }
function finiteNonNegative(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail("METRIC_INPUT_INVALID", field + " must be a finite non-negative number.");
  }
  return value;
}
function add(total, value, field) {
  const result = total + value;
  if (!Number.isFinite(result)) fail("METRIC_RESULT_OVERFLOW", field + " exceeded the supported numeric range.");
  return result;
}

/**
 * Deterministic calculation over adapter-normalised facts, not raw customer records.
 * The caller must enforce tenant scope, source permissions, period selection,
 * exclusions and evidence verification before supplying facts.
 */
export function calculateMetric({ definition: rawDefinition, calculation, facts }) {
  const definition = validateMetricDefinition(rawDefinition);
  if (!calculation || typeof calculation !== "object" || Array.isArray(calculation)) {
    fail("METRIC_CALCULATION_REQUIRED", "A versioned calculation specification is required.");
  }
  const operation = calculation.operation;
  if (!OPERATIONS.includes(operation)) fail("METRIC_OPERATION_INVALID", "The metric calculation operation is not recognised.");
  if (calculation.version !== definition.calculationVersion) {
    fail("METRIC_CALCULATION_VERSION_MISMATCH", "The calculation version must exactly match the approved metric definition.");
  }
  if (!Array.isArray(facts) || facts.length < 1 || facts.length > MAX_FACTS) {
    fail("METRIC_FACTS_INVALID", "Calculation facts must contain 1 to " + MAX_FACTS + " records.");
  }
  if (operation === "count" && definition.unit !== "count") fail("METRIC_OPERATION_UNIT_MISMATCH", "Count calculations require the count unit.");
  if (operation === "percentage" && definition.unit !== "percentage") fail("METRIC_OPERATION_UNIT_MISMATCH", "Percentage calculations require the percentage unit.");
  if (operation === "ratio" && definition.unit !== "ratio") fail("METRIC_OPERATION_UNIT_MISMATCH", "Ratio calculations require the ratio unit.");
  if (["sum", "average", "minimum", "maximum"].includes(operation) && ["boolean", "percentage", "ratio"].includes(definition.unit)) {
    fail("METRIC_OPERATION_UNIT_MISMATCH", "This calculation operation is not compatible with the metric unit.");
  }

  const normalised = facts.map((fact, index) => {
    if (!fact || typeof fact !== "object" || Array.isArray(fact)) fail("METRIC_INPUT_INVALID", "facts[" + index + "] must be an object.");
    if (typeof fact.recordId !== "string" || !fact.recordId.trim() || fact.recordId.trim().length > 200) {
      fail("METRIC_INPUT_INVALID", "facts[" + index + "].recordId is required.");
    }
    if (typeof fact.eligible !== "boolean") fail("METRIC_INPUT_INVALID", "facts[" + index + "].eligible must be boolean.");
    return { recordId: fact.recordId.trim(), eligible: fact.eligible, numerator: fact.numerator, denominator: fact.denominator, value: fact.value };
  }).sort((a, b) => a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0);
  if (new Set(normalised.map(f => f.recordId)).size !== normalised.length) {
    fail("METRIC_INPUT_DUPLICATE", "Calculation facts must have unique record IDs.");
  }

  const included = normalised.filter(f => f.eligible);
  if (included.length === 0) fail("METRIC_POPULATION_EMPTY", "No eligible records are available for this measurement.");
  let numeratorValue = null;
  let denominatorValue = null;
  let value;

  if (operation === "count") {
    numeratorValue = included.length;
    value = included.length;
  } else if (operation === "percentage") {
    let numerator = 0;
    for (const fact of included) {
      if (typeof fact.numerator !== "boolean") fail("METRIC_INPUT_INVALID", "Percentage facts require a boolean numerator.");
      if (fact.numerator) numerator += 1;
    }
    numeratorValue = numerator;
    denominatorValue = included.length;
    value = numerator / denominatorValue * 100;
  } else if (operation === "ratio") {
    let numerator = 0;
    let denominator = 0;
    for (const fact of included) {
      numerator = add(numerator, finiteNonNegative(fact.numerator, "fact.numerator"), "numerator");
      denominator = add(denominator, finiteNonNegative(fact.denominator, "fact.denominator"), "denominator");
    }
    if (denominator === 0) fail("METRIC_DENOMINATOR_INVALID", "Ratio calculations require a positive aggregate denominator.");
    numeratorValue = numerator;
    denominatorValue = denominator;
    value = numerator / denominator;
  } else {
    const values = included.map(f => finiteNonNegative(f.value, "fact.value"));
    if (INTEGER_UNITS.has(definition.unit) && values.some(v => !Number.isSafeInteger(v))) {
      fail("METRIC_INPUT_INVALID", "Count and currency_minor inputs must be safe integers.");
    }
    if (operation === "sum" || operation === "average") {
      let total = 0;
      for (const item of values) total = add(total, item, "metric total");
      numeratorValue = total;
      denominatorValue = operation === "average" ? values.length : null;
      value = operation === "average" ? total / values.length : total;
    } else {
      value = operation === "minimum" ? Math.min(...values) : Math.max(...values);
      numeratorValue = value;
    }
  }

  if (!Number.isFinite(value) || value < 0) fail("METRIC_RESULT_INVALID", "The calculated metric result is outside the supported range.");
  if (INTEGER_UNITS.has(definition.unit) && !Number.isSafeInteger(value)) {
    fail("METRIC_RESULT_PRECISION_INVALID", "The calculated result must be a safe integer for this metric unit.");
  }
  return Object.freeze({
    metricId: definition.metricId,
    calculationVersion: definition.calculationVersion,
    operation,
    unit: definition.unit,
    numeratorValue,
    denominatorValue,
    value,
    includedRecordCount: included.length,
    excludedRecordCount: normalised.length - included.length,
    sourceRecordIds: Object.freeze(included.map(f => f.recordId))
  });
}

export const METRIC_CALCULATION_OPERATIONS = OPERATIONS;
