import { DomainError } from "../domain/enquiries.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}
function text(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("METRIC_COVERAGE_INVALID", field + " is required.");
  }
  return value.trim();
}
function nonNegativeInteger(value, field, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) fail("METRIC_COVERAGE_INVALID", field + " must be a valid integer.");
  return value;
}
function timestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) || !Number.isFinite(Date.parse(value))) {
    fail("METRIC_COVERAGE_INVALID", field + " must be a date-time with an explicit timezone.");
  }
  return new Date(value).toISOString();
}

/**
 * Validates the adapter's record-level coverage ledger and the independently
 * verified source-control envelope. This validates bindings; it does not itself
 * authenticate a vendor export, cursor chain, source count or signature.
 */
export function validateSourcePopulationCoverage({
  manifest,
  facts,
  verification,
  evidenceReferences,
  expectedScope
} = {}) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) fail("METRIC_COVERAGE_REQUIRED", "A source coverage manifest is required.");
  if (!Array.isArray(facts) || facts.length === 0) fail("METRIC_COVERAGE_INVALID", "A non-empty fact population is required.");
  const scope = {
    tenantId: text(expectedScope?.tenantId, "expectedScope.tenantId", 128),
    sourceSystem: text(expectedScope?.sourceSystem, "expectedScope.sourceSystem"),
    metricId: text(expectedScope?.metricId, "expectedScope.metricId", 100),
    calculationVersion: text(expectedScope?.calculationVersion, "expectedScope.calculationVersion", 100),
    periodStart: timestamp(expectedScope?.periodStart, "expectedScope.periodStart"),
    periodEnd: timestamp(expectedScope?.periodEnd, "expectedScope.periodEnd")
  };
  for (const [key, value] of Object.entries(scope)) {
    const actual = key.startsWith("period") ? timestamp(manifest[key], "manifest." + key) : text(manifest[key], "manifest." + key, key === "metricId" || key === "calculationVersion" ? 100 : 200);
    if (actual !== value) fail("METRIC_COVERAGE_SCOPE_MISMATCH", "The source coverage manifest does not match the requested " + key + ".", 403);
  }
  const snapshotId = text(manifest.snapshotId, "manifest.snapshotId", 300);
  const manifestEvidenceRef = text(manifest.evidenceRef, "manifest.evidenceRef", 500);
  text(manifest.selectionVersion, "manifest.selectionVersion", 100);
  const selectionContractDigest = text(manifest.selectionContractDigest, "manifest.selectionContractDigest", 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(selectionContractDigest)) fail("METRIC_COVERAGE_INVALID", "A SHA-256 source selection contract digest is required.");
  timestamp(manifest.extractedAt, "manifest.extractedAt");
  const expectedRecordCount = nonNegativeInteger(manifest.expectedRecordCount, "manifest.expectedRecordCount", 1);
  const pagination = manifest.pagination;
  if (!pagination || pagination.complete !== true) fail("METRIC_COVERAGE_INCOMPLETE", "Source pagination or export completion has not been established.", 409);
  nonNegativeInteger(pagination.pageCount, "manifest.pagination.pageCount", 1);
  const pageChainDigest = text(pagination.pageChainDigest, "manifest.pagination.pageChainDigest", 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(pageChainDigest)) fail("METRIC_COVERAGE_INVALID", "A SHA-256 page-chain digest is required.");
  const terminalCursor = pagination.terminalCursor === null ? null : text(pagination.terminalCursor, "manifest.pagination.terminalCursor", 500);

  if (!Array.isArray(manifest.includedRecordIds) || !Array.isArray(manifest.excludedRecords)) {
    fail("METRIC_COVERAGE_INVALID", "Included record IDs and explicit exclusion records are required.");
  }
  const factById = new Map();
  for (const fact of facts) {
    if (!fact || typeof fact.recordId !== "string" || !fact.recordId.trim() || typeof fact.eligible !== "boolean") {
      fail("METRIC_COVERAGE_INVALID", "Every returned fact must have a stable record ID and explicit eligibility.");
    }
    const id = fact.recordId.trim();
    if (fact.evidenceRef !== manifestEvidenceRef) fail("METRIC_COVERAGE_RECORD_EVIDENCE_MISMATCH", "Every source fact must point to the governed export evidence that contains it.", 403);
    if (factById.has(id)) fail("METRIC_COVERAGE_DUPLICATE_RECORD", "The source returned a duplicate record ID.");
    factById.set(id, fact);
  }
  if (expectedRecordCount !== facts.length) fail("METRIC_COVERAGE_COUNT_MISMATCH", "The manifest record count does not match the returned fact population.", 403);
  const included = manifest.includedRecordIds.map((id, index) => text(id, "manifest.includedRecordIds[" + index + "]", 200));
  const excluded = manifest.excludedRecords.map((item, index) => ({
    recordId: text(item?.recordId, "manifest.excludedRecords[" + index + "].recordId", 200),
    reason: text(item?.reason, "manifest.excludedRecords[" + index + "].reason", 1000)
  }));
  const includedSet = new Set(included);
  const excludedSet = new Set(excluded.map(item => item.recordId));
  if (includedSet.size !== included.length || excludedSet.size !== excluded.length) {
    fail("METRIC_COVERAGE_DUPLICATE_RECORD", "The coverage ledger contains duplicate record IDs.");
  }
  if (includedSet.size + excludedSet.size !== facts.length ||
      [...includedSet].some(id => excludedSet.has(id)) ||
      [...factById.keys()].some(id => !includedSet.has(id) && !excludedSet.has(id)) ||
      [...includedSet, ...excludedSet].some(id => !factById.has(id))) {
    fail("METRIC_COVERAGE_LEDGER_MISMATCH", "Every returned fact must appear exactly once in the inclusion or exclusion ledger.", 403);
  }
  for (const id of includedSet) if (factById.get(id).eligible !== true) {
    fail("METRIC_COVERAGE_ELIGIBILITY_MISMATCH", "Included records must be explicitly eligible.", 403);
  }
  for (const item of excluded) if (factById.get(item.recordId).eligible !== false) {
    fail("METRIC_COVERAGE_ELIGIBILITY_MISMATCH", "Excluded records must be explicitly ineligible.", 403);
  }
  const integrity = manifest.integrity;
  if (!integrity || !["sha256", "sha384", "sha512"].includes(integrity.algorithm) ||
      typeof integrity.digest !== "string" ||
      !new RegExp("^[a-f0-9]{" + ({sha256:64,sha384:96,sha512:128}[integrity.algorithm]) + "}$", "i").test(integrity.digest)) {
    fail("METRIC_COVERAGE_INVALID", "A supported source-manifest integrity digest is required.");
  }
  if (!Array.isArray(evidenceReferences) || !evidenceReferences.some(item =>
    item?.ref === manifestEvidenceRef && item.sourceSystem === scope.sourceSystem &&
    item.integrity?.algorithm === integrity.algorithm &&
    item.integrity?.digest?.toLowerCase() === integrity.digest.toLowerCase()
  )) {
    fail("METRIC_COVERAGE_EVIDENCE_BINDING_MISMATCH", "The source coverage manifest must bind to a governed evidence reference with the same source and integrity digest.", 403);
  }
  const verified = verification && verification.outcome === "verified" &&
    verification.evidenceRef === manifestEvidenceRef &&
    verification.selectionContractDigest === selectionContractDigest &&
    verification.independentSourceControlVerified === true &&
    verification.manifestDigest === integrity.digest &&
    verification.manifestDigestAlgorithm === integrity.algorithm &&
    verification.snapshotId === snapshotId &&
    verification.tenantId === scope.tenantId &&
    verification.sourceSystem === scope.sourceSystem &&
    verification.metricId === scope.metricId &&
    verification.calculationVersion === scope.calculationVersion &&
    verification.periodStart === scope.periodStart &&
    verification.periodEnd === scope.periodEnd &&
    verification.expectedRecordCount === expectedRecordCount &&
    verification.includedRecordCount === included.length &&
    verification.excludedRecordCount === excluded.length &&
    verification.paginationComplete === true &&
    verification.pageChainDigest === pageChainDigest &&
    typeof verification.verifierId === "string" && verification.verifierId.trim() &&
    typeof verification.checkedAt === "string" && Number.isFinite(Date.parse(verification.checkedAt));
  if (!verified) fail("METRIC_COVERAGE_UNVERIFIED", "The source-native coverage manifest has not been independently verified for this exact tenant, source, metric, period and snapshot.", 409);

  return Object.freeze({
    snapshotId, evidenceRef: manifestEvidenceRef, expectedRecordCount, includedRecordCount: included.length,
    excludedRecordCount: excluded.length, pageCount: pagination.pageCount,
    terminalCursor, pageChainDigest, selectionVersion: manifest.selectionVersion.trim(), selectionContractDigest,
    manifestDigest: integrity.digest.toLowerCase(),
    verificationId: text(verification.verificationId, "verification.verificationId", 200),
    verifierId: verification.verifierId.trim()
  });
}
