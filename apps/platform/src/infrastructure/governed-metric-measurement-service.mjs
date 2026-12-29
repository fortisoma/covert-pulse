import { randomUUID } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";
import { validateMetricDefinition, validateGovernedEvidenceReferences } from "../domain/moat-measurements.mjs";
import { calculateMetric } from "../domain/moat-calculations.mjs";
import { reconcileMetricObservations } from "../domain/moat-reconciliation.mjs";
import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";
import { validateSourcePopulationCoverage } from "../domain/moat-source-coverage.mjs";
import {
  calculateSourceSelectionContractDigest,
  evaluateSourceSelection,
  validateSourceSelectionContract,
} from "../domain/moat-source-selection.mjs";
import { calculateSourceRecordIdsDigest } from "./source-export-attestation-verifier.mjs";
import { parseGovernedSourceExport } from "./moat-source-export-parser.mjs";
import { validateSourcePageChain } from "../domain/moat-source-page-chain.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}
function requiredText(value, field, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("METRIC_MEASUREMENT_INPUT_INVALID", field + " is required.");
  }
  return value.trim();
}
function timestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) || !Number.isFinite(Date.parse(value))) {
    fail("METRIC_MEASUREMENT_INPUT_INVALID", field + " must be a date-time with an explicit timezone.");
  }
  return new Date(value).toISOString();
}

/**
 * Server-composed measurement pipeline. Registries and adapters are trusted
 * server dependencies, never caller-selected. Record-level inclusion/exclusion
 * accounting is bound to a source-native coverage manifest and a separate
 * independently-verifying source-control dependency before calculation.
 *
 * This service validates the verifier envelope; the injected verifier must
 * authenticate source-native export/snapshot evidence rather than trust adapter
 * booleans. No production verifier is configured by this composition seam.
 */
export function createGovernedMetricMeasurementService({
  metricRegistry,
  calculationRegistry,
  reconciliationPolicyRegistry,
  sourceAdapters,
  sourceAccessPolicy,
  sourceSelectionContractRegistry,
  evidenceVerifier,
  sourceCoverageVerifier,
  observationIdFactory = randomUUID,
  clock = () => new Date()
}) {
  if (typeof metricRegistry?.getMetricDefinition !== "function" ||
      typeof calculationRegistry?.getMetricCalculation !== "function" ||
      typeof reconciliationPolicyRegistry?.getReconciliationPolicy !== "function") {
    throw new TypeError("Trusted metric, calculation and reconciliation registries are required.");
  }
  if (!sourceAdapters || typeof sourceAdapters !== "object" || Array.isArray(sourceAdapters)) {
    throw new TypeError("A server-controlled metric source adapter registry is required.");
  }
  if (typeof sourceAccessPolicy?.authorizeMetricRead !== "function") throw new TypeError("A trusted metric source-access policy is required.");
  if (typeof sourceSelectionContractRegistry?.getApprovedSourceSelectionContract !== "function") {
    throw new TypeError("An approved source-selection contract registry is required.");
  }
  if (typeof evidenceVerifier?.verify !== "function") throw new TypeError("A governed evidence verifier is required.");
  if (typeof sourceCoverageVerifier?.verifyCoverage !== "function") throw new TypeError("An independent source coverage verifier is required.");
  if (typeof observationIdFactory !== "function" || typeof clock !== "function") throw new TypeError("Valid ID and clock factories are required.");

  const adapters = new Map(Object.entries(sourceAdapters));
  for (const [sourceSystem, adapter] of adapters) {
    if (!sourceSystem.trim() || typeof adapter?.readMetricFacts !== "function") {
      throw new TypeError("Every registered metric adapter must implement readMetricFacts().");
    }
  }

  return Object.freeze({
    async measure({ principal, metricId: rawMetricId, periodStart: rawPeriodStart, periodEnd: rawPeriodEnd, purpose: rawPurpose } = {}) {
      if (!isVerifiedTenantPrincipal(principal)) fail("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
      const metricId = requiredText(rawMetricId, "metricId", 100);
      const periodStart = timestamp(rawPeriodStart, "periodStart");
      const periodEnd = timestamp(rawPeriodEnd, "periodEnd");
      if (Date.parse(periodEnd) <= Date.parse(periodStart)) fail("METRIC_PERIOD_INVALID", "periodEnd must be later than periodStart.");
      const purpose = requiredText(rawPurpose, "purpose", 500);

      const rawDefinition = await metricRegistry.getMetricDefinition({ tenantId: principal.tenantId, metricId });
      if (!rawDefinition) fail("METRIC_DEFINITION_NOT_FOUND", "No approved metric definition is registered for this tenant and metric.", 404);
      const definition = validateMetricDefinition(rawDefinition);
      if (definition.metricId !== metricId) fail("METRIC_DEFINITION_SCOPE_MISMATCH", "The metric registry returned a different metric definition.", 403);

      const calculation = await calculationRegistry.getMetricCalculation({
        tenantId: principal.tenantId, metricId, version: definition.calculationVersion
      });
      if (!calculation || calculation.version !== definition.calculationVersion) {
        fail("METRIC_CALCULATION_NOT_FOUND", "The exact versioned metric calculation is not registered.", 503);
      }
      const policy = await reconciliationPolicyRegistry.getReconciliationPolicy({
        tenantId: principal.tenantId, metricId, periodStart, periodEnd
      });
      if (!policy || !Array.isArray(policy.expectedSourceSystems) || policy.expectedSourceSystems.length < 1) {
        fail("METRIC_RECONCILIATION_POLICY_REQUIRED", "A trusted reconciliation policy with expected sources is required.", 503);
      }

      const sourceResults = [];
      const observations = [];
      const evidenceVerifications = [];
      for (const sourceSystem of policy.expectedSourceSystems) {
        const adapter = adapters.get(sourceSystem);
        if (!adapter) {
          sourceResults.push(Object.freeze({ sourceSystem, status: "unavailable", reason: "No server-registered adapter exists for this expected source." }));
          continue;
        }

        let rawSelectionContract;
        try {
          rawSelectionContract = await sourceSelectionContractRegistry.getApprovedSourceSelectionContract({
            tenantId: principal.tenantId, sourceSystem, metricId
          });
        } catch {
          fail("METRIC_SOURCE_SELECTION_CONTRACT_UNAVAILABLE", "The approved source-selection contract registry is unavailable.", 503);
        }
        if (!rawSelectionContract) {
          fail("METRIC_SOURCE_SELECTION_CONTRACT_REQUIRED", "An approved source-selection contract is required for every expected source.", 503);
        }
        const selectionContract = validateSourceSelectionContract(rawSelectionContract);
        if (selectionContract.sourceSystem !== sourceSystem || selectionContract.metricId !== metricId) {
          fail("METRIC_SOURCE_SELECTION_CONTRACT_SCOPE_MISMATCH", "The approved source-selection contract is outside the requested source or metric scope.", 403);
        }
        const selectionContractDigest = calculateSourceSelectionContractDigest(selectionContract);

        let accessDecision;
        try {
          accessDecision = await sourceAccessPolicy.authorizeMetricRead({
            principal, tenantId: principal.tenantId, metricId, sourceSystem,
            periodStart, periodEnd, purpose, stage: "preflight"
          });
        } catch {
          fail("METRIC_SOURCE_ACCESS_POLICY_UNAVAILABLE", "The metric source-access policy is unavailable; source access was not attempted.", 503);
        }
        if (!accessDecision || accessDecision.allowed !== true ||
            typeof accessDecision.policyVersion !== "string" || !accessDecision.policyVersion.trim() ||
            typeof accessDecision.decisionId !== "string" || !accessDecision.decisionId.trim()) {
          fail("METRIC_SOURCE_ACCESS_DENIED", "The metric source-access policy did not authorise this source, purpose and period.", 403);
        }

        let result;
        try {
          result = await adapter.readMetricFacts({
            tenantId: principal.tenantId, userId: principal.userId, metricId,
            calculationVersion: definition.calculationVersion, periodStart, periodEnd, purpose
          });
        } catch {
          sourceResults.push(Object.freeze({ sourceSystem, status: "unavailable", reason: "The registered source adapter could not be reached." }));
          continue;
        }
        if (!result || result.available !== true) {
          sourceResults.push(Object.freeze({ sourceSystem, status: "unavailable", reason: "The registered source adapter reported unavailable." }));
          continue;
        }
        if (result.tenantId !== principal.tenantId) fail("METRIC_SOURCE_TENANT_SCOPE_MISMATCH", "A metric adapter returned data outside the verified tenant scope.", 403);
        if (result.sourceSystem !== sourceSystem || result.metricId !== metricId ||
            result.calculationVersion !== definition.calculationVersion ||
            timestamp(result.periodStart, "source.periodStart") !== periodStart ||
            timestamp(result.periodEnd, "source.periodEnd") !== periodEnd) {
          fail("METRIC_SOURCE_SCOPE_MISMATCH", "A metric adapter returned data outside the requested source, metric, version or period.", 403);
        }

        let postflightDecision;
        try {
          postflightDecision = await sourceAccessPolicy.authorizeMetricRead({
            principal, tenantId: principal.tenantId, metricId, sourceSystem,
            periodStart, periodEnd, purpose, sourceMetadata: result.metadata ?? null,
            preflightDecisionId: accessDecision.decisionId, stage: "postflight"
          });
        } catch {
          fail("METRIC_SOURCE_ACCESS_POLICY_UNAVAILABLE", "The metric source-access policy could not validate returned source metadata.", 503);
        }
        if (!postflightDecision || postflightDecision.allowed !== true ||
            postflightDecision.policyVersion !== accessDecision.policyVersion ||
            typeof postflightDecision.decisionId !== "string" || !postflightDecision.decisionId.trim()) {
          fail("METRIC_SOURCE_ACCESS_DENIED", "The metric source-access policy did not approve the returned source metadata.", 403);
        }

        const coverageManifest = result.coverageManifest;
        if (!coverageManifest || coverageManifest.selectionVersion !== selectionContract.version ||
            coverageManifest.selectionContractDigest !== selectionContractDigest) {
          fail("METRIC_SOURCE_SELECTION_CONTRACT_MISMATCH", "The source export does not bind to the approved selection contract version and digest.", 403);
        }
        const evidence = validateGovernedEvidenceReferences(result.evidence, "source.evidence");
        if (evidence.length === 0) fail("METRIC_EVIDENCE_REQUIRED", "Every source observation must include governed evidence.");
        if (evidence.some(item => item.sourceSystem !== sourceSystem || item.permittedPurpose !== purpose)) {
          fail("METRIC_EVIDENCE_SCOPE_MISMATCH", "Source evidence must match the registered source and requested purpose.", 403);
        }
        const exportEvidence = evidence.find(item => item.ref === coverageManifest.evidenceRef);
        if (!exportEvidence || exportEvidence.integrity.algorithm !== coverageManifest.integrity?.algorithm ||
            exportEvidence.integrity.digest !== coverageManifest.integrity?.digest) {
          fail("METRIC_SOURCE_EXPORT_EVIDENCE_MISMATCH", "The raw export bytes must be bound to the exact governed source-export evidence reference and digest.", 403);
        }
        if (!result.rawExport || result.rawExport.evidenceRef !== exportEvidence.ref) {
          fail("METRIC_SOURCE_EXPORT_BYTES_REQUIRED", "Raw source-export bytes linked to the governed export evidence are required.", 409);
        }
        const parsedSourceExport = parseGovernedSourceExport({
          contract: selectionContract, bytes: result.rawExport.bytes, integrity: coverageManifest.integrity,
          operation: calculation.operation
        });
        validateSourcePageChain({
          pages: result.pageChain,
          parsedRecordIds: parsedSourceExport.records.map(record => record[selectionContract.fields.recordId]),
          snapshotId: coverageManifest.snapshotId,
          pagination: coverageManifest.pagination
        });
        const expectedSelection = evaluateSourceSelection({
          contract: selectionContract, records: parsedSourceExport.records, periodStart, periodEnd
        });
        const includedRecordIds = new Set(expectedSelection.includedRecordIds);
        const metricFacts = parsedSourceExport.metricFacts.map(fact => Object.freeze({
          ...fact,
          eligible: includedRecordIds.has(fact.recordId),
          evidenceRef: exportEvidence.ref
        }));
        const manifestIncludedIds = Array.isArray(coverageManifest.includedRecordIds)
          ? coverageManifest.includedRecordIds.slice().sort() : null;
        const manifestExcluded = Array.isArray(coverageManifest.excludedRecords)
          ? coverageManifest.excludedRecords.map(item => ({
            recordId: item?.recordId, reason: item?.reason
          })).sort((a, b) => a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0) : null;
        const expectedExcluded = expectedSelection.excludedRecords.map(item => ({
          recordId: item.recordId, reason: item.reason
        }));
        if (!manifestIncludedIds || !manifestExcluded ||
            manifestIncludedIds.length !== expectedSelection.includedRecordIds.length ||
            manifestExcluded.length !== expectedExcluded.length ||
            manifestIncludedIds.some((id, index) => id !== expectedSelection.includedRecordIds[index]) ||
            manifestExcluded.some((item, index) =>
              item.recordId !== expectedExcluded[index].recordId ||
              item.reason !== expectedExcluded[index].reason
            )) {
          fail("SOURCE_SELECTION_CONFORMANCE_FAILED", "The signed source coverage ledger differs from the independently evaluated raw export population.", 409);
        }
        const selectionRecordIdsDigest = calculateSourceRecordIdsDigest(
          parsedSourceExport.records.map((record, index) => requiredText(
            record?.[selectionContract.fields.recordId], "selectionRecords[" + index + "].recordId", 200
          ))
        );
        if (selectionRecordIdsDigest !== coverageManifest.sourceRecordIdsDigest) {
          fail("METRIC_SOURCE_SELECTION_RECORD_SET_MISMATCH", "The selection records do not match the signed source export record-ID set.", 403);
        }


        const population = result.populationAssessment;
        if (!population || !["complete", "partial"].includes(population.status) ||
            (population.status === "partial" && (typeof population.rationale !== "string" || !population.rationale.trim()))) {
          fail("METRIC_POPULATION_ASSESSMENT_REQUIRED", "Each adapter must declare population completeness and explain partial coverage.");
        }
        let coverageVerification;
        try {
          coverageVerification = await sourceCoverageVerifier.verifyCoverage({
            principal, manifest: result.coverageManifest, facts: metricFacts,
            scope: {
              tenantId: principal.tenantId, sourceSystem, metricId,
              calculationVersion: definition.calculationVersion, periodStart, periodEnd
            }
          });
        } catch {
          fail("METRIC_COVERAGE_VERIFIER_UNAVAILABLE", "Independent source coverage verification is unavailable; no metric calculation was performed.", 503);
        }
        const coverage = validateSourcePopulationCoverage({
          manifest: result.coverageManifest, facts: metricFacts,
          verification: coverageVerification, evidenceReferences: evidence,
          expectedScope: {
            tenantId: principal.tenantId, sourceSystem, metricId,
            calculationVersion: definition.calculationVersion, periodStart, periodEnd
          }
        });

        let verificationResults;
        try {
          verificationResults = await Promise.all(evidence.map(item =>
            evidenceVerifier.verify({ principal, evidence: item, purpose })
          ));
        } catch {
          fail("METRIC_EVIDENCE_VERIFIER_UNAVAILABLE", "Governed evidence verification failed before metric calculation.", 503);
        }
        evidenceVerifications.push(...verificationResults);
        const unverifiedEvidenceCount = verificationResults.filter(item => item.outcome !== "verified").length;
        if (unverifiedEvidenceCount > 0) {
          const unavailable = verificationResults.some(item => item.outcome === "unavailable");
          sourceResults.push(Object.freeze({
            sourceSystem, status: unavailable ? "unavailable" : "partial",
            accessPolicyVersion: accessDecision.policyVersion,
            accessDecisionId: accessDecision.decisionId, postflightDecisionId: postflightDecision.decisionId,
            evidenceCount: evidence.length, coverageSnapshotId: coverage.snapshotId,
            coverageVerifierId: coverage.verifierId, coverageManifestDigest: coverage.manifestDigest,
            coveragePageCount: coverage.pageCount, unverifiedEvidenceCount,
            reason: "Metric calculation was withheld because governed source evidence was not fully verified."
          }));
          continue;
        }

        const calculated = calculateMetric({ definition, calculation, facts: metricFacts });
        const measuredAt = timestamp(result.measuredAt, "source.measuredAt");
        const rationale = population.status === "partial" ? population.rationale.trim() : null;
        observations.push({
          observationId: requiredText(observationIdFactory(), "observationId", 128),
          metricId, calculationVersion: definition.calculationVersion, periodStart, periodEnd,
          measuredAt, unit: definition.unit, numeratorValue: calculated.numeratorValue,
          denominatorValue: calculated.denominatorValue, value: calculated.value,
          reconciliationState: population.status === "complete" ? "reconciled" : "partial",
          reconciliationRationale: rationale, evidence,
          limitations: requiredText(result.limitations ?? definition.limitations, "source limitations", 4000)
        });

        sourceResults.push(Object.freeze({
          sourceSystem, status: population.status, accessPolicyVersion: accessDecision.policyVersion,
          accessDecisionId: accessDecision.decisionId, postflightDecisionId: postflightDecision.decisionId, includedRecordCount: calculated.includedRecordCount,
          excludedRecordCount: calculated.excludedRecordCount, evidenceCount: evidence.length,
          coverageSnapshotId: coverage.snapshotId, coverageVerifierId: coverage.verifierId,
          coverageManifestDigest: coverage.manifestDigest, coveragePageCount: coverage.pageCount,
          unverifiedEvidenceCount: 0,
          populationRationale: rationale
        }));
      }

      if (observations.length === 0) {
        return Object.freeze({
          status: "unavailable", metricId, calculationVersion: definition.calculationVersion,
          periodStart, periodEnd, sourceResults: Object.freeze(sourceResults),
          reason: "No expected source produced an available, scope-valid observation."
        });
      }
      const reconciliation = reconcileMetricObservations({ observations, policy, evidenceVerifications });
      const sourceStates = sourceResults.map(item => item.status);
      const status = reconciliation.state === "conflict" ? "conflict" :
        (reconciliation.state !== "reconciled" || sourceStates.some(state => state === "unavailable") ? "partial" : "reconciled");
      return Object.freeze({
        status, metricId, calculationVersion: definition.calculationVersion,
        periodStart, periodEnd, reconciliation,
        sourceResults: Object.freeze(sourceResults),
        limitations: "This result composes trusted registry and adapter contracts. Source adapters remain responsible for complete tenant-scoped source selection, period filtering, population and exclusions. Population status is an adapter assertion, not independently proven by this service. Evidence bytes are checked by the injected verifier; no measurement, evidence or audit record is persisted, and no causal attribution is established."
      });
    }
  });
}
