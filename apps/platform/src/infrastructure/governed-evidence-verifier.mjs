import { createHash } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";
import { validateGovernedEvidenceReference } from "../domain/moat-measurements.mjs";
import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

const MAX_EVIDENCE_BYTES = 20 * 1024 * 1024;
const ALGORITHMS = new Set(["sha256", "sha384", "sha512"]);

function fail(code, message, status = 400) { throw new DomainError(code, message, status); }

/**
 * Server-composed evidence verifier.
 *
 * Source adapters and governance policy are injected at server startup, never
 * selected by browser input. The verifier checks tenant binding, hashes bytes
 * actually returned by the adapter, and requires a separate trusted governance
 * decision for rights, purpose and retention. It does not persist evidence.
 */
export function createGovernedEvidenceVerifier({ sourceAdapters, governancePolicy, verifierId, clock = () => new Date() }) {
  if (!sourceAdapters || typeof sourceAdapters !== "object" || Array.isArray(sourceAdapters)) throw new TypeError("A server-controlled source adapter registry is required.");
  if (typeof governancePolicy?.evaluateEvidence !== "function") throw new TypeError("A trusted evidence governance policy is required.");
  if (typeof verifierId !== "string" || !verifierId.trim() || verifierId.length > 128) throw new TypeError("A stable verifier identity is required.");
  if (typeof clock !== "function") throw new TypeError("clock must be a function.");

  const adapters = new Map(Object.entries(sourceAdapters));
  for (const [sourceSystem, adapter] of adapters) {
    if (!sourceSystem.trim() || typeof adapter?.readEvidence !== "function") throw new TypeError("Every registered source adapter must implement readEvidence().");
  }

  return Object.freeze({
    async verify({ principal, evidence: rawEvidence, purpose } = {}) {
      if (!isVerifiedTenantPrincipal(principal)) fail("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
      const evidence = validateGovernedEvidenceReference(rawEvidence);
      if (typeof purpose !== "string" || !purpose.trim() || purpose.trim().length > 500) fail("EVIDENCE_PURPOSE_REQUIRED", "A specific authorised purpose is required.");
      const selectedPurpose = purpose.trim();
      if (selectedPurpose !== evidence.permittedPurpose) fail("EVIDENCE_PURPOSE_MISMATCH", "The requested purpose does not match the governed evidence reference.", 403);
      const adapter = adapters.get(evidence.sourceSystem);
      if (!adapter) fail("EVIDENCE_SOURCE_NOT_REGISTERED", "The evidence source is not registered for this service.", 503);

      // Authorise before touching the source. A second decision below can
      // incorporate authoritative metadata returned by the registered adapter.
      let preflight;
      try {
        preflight = await governancePolicy.evaluateEvidence({
          principal, evidence, purpose:selectedPurpose, sourceMetadata:null, stage:"preflight"
        });
      } catch {
        return unavailable(evidence, verifierId, clock, "The evidence governance decision is unavailable.");
      }
      if (!affirmativeGovernanceDecision(preflight)) {
        return Object.freeze({
          evidenceRef:evidence.ref, verifierId, checkedAt:timestamp(clock),
          outcome:"rejected", reason:"The configured governance policy did not authorise source access.",
          sourceAvailable:false
        });
      }

      let source;
      try {
        source = await adapter.readEvidence({
          tenantId: principal.tenantId,
          userId: principal.userId,
          evidenceRef: evidence.ref,
          evidenceType: evidence.evidenceType
        });
      } catch {
        return unavailable(evidence, verifierId, clock, "The governed evidence source could not be reached.");
      }
      if (!source || source.available !== true) return unavailable(evidence, verifierId, clock, "The governed evidence source is unavailable.");
      if (source.tenantId !== principal.tenantId) fail("EVIDENCE_TENANT_SCOPE_MISMATCH", "The source adapter returned evidence outside the verified tenant scope.", 403);
      if (!(source.bytes instanceof Uint8Array) || source.bytes.byteLength < 1 || source.bytes.byteLength > MAX_EVIDENCE_BYTES) {
        fail("EVIDENCE_BYTES_INVALID", "The source adapter must return bounded, non-empty evidence bytes.");
      }
      const algorithm = evidence.integrity.algorithm;
      if (!ALGORITHMS.has(algorithm)) fail("EVIDENCE_INTEGRITY_INVALID", "The evidence digest algorithm is unsupported.");
      const observedDigest = createHash(algorithm).update(source.bytes).digest("hex");
      if (observedDigest !== evidence.integrity.digest) {
        return Object.freeze({
          evidenceRef:evidence.ref, verifierId, checkedAt:timestamp(clock),
          outcome:"rejected", reason:"The retrieved evidence bytes do not match the governed integrity digest.",
          sourceAvailable:true, expectedIntegrity:evidence.integrity,
          observedIntegrity:Object.freeze({algorithm,digest:observedDigest})
        });
      }

      let decision;
      try {
        decision = await governancePolicy.evaluateEvidence({
          principal, evidence, purpose:selectedPurpose,
          sourceMetadata:source.metadata ?? null, stage:"postflight"
        });
      } catch {
        return unavailable(evidence, verifierId, clock, "The evidence governance decision is unavailable.");
      }
      if (!affirmativeGovernanceDecision(decision)) {
        return Object.freeze({
          evidenceRef:evidence.ref, verifierId, checkedAt:timestamp(clock),
          outcome:"rejected", reason:"The configured governance policy did not affirm every required control.",
          sourceAvailable:true, expectedIntegrity:evidence.integrity,
          observedIntegrity:Object.freeze({algorithm,digest:observedDigest})
        });
      }
      return Object.freeze({
        evidenceRef:evidence.ref, verifierId, checkedAt:timestamp(clock),
        outcome:"verified", sourceAvailable:true, digestMatched:true,
        rightsConfirmed:true, purposeAuthorised:true, retentionEnforceable:true,
        expectedIntegrity:evidence.integrity,
        observedIntegrity:Object.freeze({algorithm,digest:observedDigest}),
        governancePolicyVersion:decision.policyVersion,
        governanceDecisionId:decision.decisionId
      });
    }
  });
}

function timestamp(clock) {
  const value = clock();
  if (!(value instanceof Date) || Number.isNaN(value.valueOf())) throw new TypeError("clock must return a valid Date.");
  return value.toISOString();
}
function unavailable(evidence, verifierId, clock, reason) {
  return Object.freeze({
    evidenceRef:evidence.ref, verifierId, checkedAt:timestamp(clock),
    outcome:"unavailable", reason, sourceAvailable:false
  });
}

function affirmativeGovernanceDecision(decision) {
  return Boolean(decision && decision.allowed === true &&
    decision.rightsConfirmed === true && decision.purposeAuthorised === true &&
    decision.retentionEnforceable === true &&
    typeof decision.policyVersion === "string" && decision.policyVersion.trim() &&
    typeof decision.decisionId === "string" && decision.decisionId.trim());
}
