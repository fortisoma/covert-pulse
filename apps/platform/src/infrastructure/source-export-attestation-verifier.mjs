import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { DomainError } from "../domain/enquiries.mjs";
import { isVerifiedTenantPrincipal } from "./tenant-principal.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}

function requiredText(value, field, max = 300) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("SOURCE_ATTESTATION_INVALID", field + " is required.");
  }
  return value.trim();
}

function parseTimestamp(value, field) {
  if (typeof value !== "string" || !/[zZ]|[+-][0-9]{2}:[0-9]{2}$/.test(value) || !Number.isFinite(Date.parse(value))) {
    fail("SOURCE_ATTESTATION_INVALID", field + " must be a date-time with an explicit timezone.");
  }
  return Date.parse(value);
}

function stableJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("SOURCE_ATTESTATION_INVALID", "Attestation payload numbers must be finite.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  fail("SOURCE_ATTESTATION_INVALID", "Attestation payload contains an unsupported value.");
}

function canonicalTimestamp(value, field) {
  return new Date(parseTimestamp(value, field)).toISOString();
}

/**
 * Builds the exact, deterministic claims that a source system must sign.
 * This binds the signature to the tenant, metric scope, export snapshot,
 * governed evidence digest, complete source record-ID set and page-completion claim.
 */
export function buildSourceExportAttestationPayload({ manifest, scope, attestation = manifest?.sourceAttestation } = {}) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    fail("SOURCE_ATTESTATION_INVALID", "A source export manifest is required.");
  }
  if (!scope || typeof scope !== "object" || Array.isArray(scope)) {
    fail("SOURCE_ATTESTATION_INVALID", "A verified measurement scope is required.");
  }
  const sourceRecordIdsDigest = requiredText(manifest.sourceRecordIdsDigest, "manifest.sourceRecordIdsDigest", 64).toLowerCase();
  const selectionContractDigest = requiredText(manifest.selectionContractDigest, "manifest.selectionContractDigest", 64).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sourceRecordIdsDigest) || !/^[a-f0-9]{64}$/.test(selectionContractDigest)) {
    fail("SOURCE_ATTESTATION_INVALID", "SHA-256 digests of the complete source record-ID set and source-selection contract are required.");
  }
  const integrity = manifest.integrity;
  if (!integrity || !["sha256", "sha384", "sha512"].includes(integrity.algorithm) ||
      typeof integrity.digest !== "string" ||
      !new RegExp("^[a-f0-9]{" + ({ sha256: 64, sha384: 96, sha512: 128 }[integrity.algorithm]) + "}$", "i").test(integrity.digest)) {
    fail("SOURCE_ATTESTATION_INVALID", "A valid source-manifest digest is required.");
  }
  const pagination = manifest.pagination;
  if (!pagination || typeof pagination.complete !== "boolean" ||
      !Number.isSafeInteger(pagination.pageCount) || pagination.pageCount < 1 ||
      typeof pagination.pageChainDigest !== "string" || !/^[a-f0-9]{64}$/i.test(pagination.pageChainDigest)) {
    fail("SOURCE_ATTESTATION_INVALID", "Complete source pagination claims and a SHA-256 page-chain digest are required.");
  }
  if (!attestation || attestation.algorithm !== "Ed25519") {
    fail("SOURCE_ATTESTATION_INVALID", "Ed25519 attestation metadata is required.");
  }
  const signedAttestation = Object.freeze({
    algorithm: attestation.algorithm,
    keyId: requiredText(attestation.keyId, "sourceAttestation.keyId", 200),
    attestationId: requiredText(attestation.attestationId, "sourceAttestation.attestationId", 300),
    issuedAt: canonicalTimestamp(attestation.issuedAt, "sourceAttestation.issuedAt"),
    expiresAt: canonicalTimestamp(attestation.expiresAt, "sourceAttestation.expiresAt")
  });
  return Object.freeze({
    version: "source-export-attestation/v1",
    attestation: signedAttestation,
    tenantId: requiredText(manifest.tenantId, "manifest.tenantId", 128),
    sourceSystem: requiredText(manifest.sourceSystem, "manifest.sourceSystem"),
    metricId: requiredText(manifest.metricId, "manifest.metricId", 100),
    calculationVersion: requiredText(manifest.calculationVersion, "manifest.calculationVersion", 100),
    periodStart: canonicalTimestamp(manifest.periodStart, "manifest.periodStart"),
    periodEnd: canonicalTimestamp(manifest.periodEnd, "manifest.periodEnd"),
    snapshotId: requiredText(manifest.snapshotId, "manifest.snapshotId"),
    evidenceRef: requiredText(manifest.evidenceRef, "manifest.evidenceRef", 500),
    selectionVersion: requiredText(manifest.selectionVersion, "manifest.selectionVersion", 100),
    extractedAt: canonicalTimestamp(manifest.extractedAt, "manifest.extractedAt"),
    expectedRecordCount: manifest.expectedRecordCount,
    manifestDigestAlgorithm: integrity.algorithm,
    manifestDigest: integrity.digest.toLowerCase(),
    sourceRecordIdsDigest,
    selectionContractDigest,
    paginationComplete: pagination.complete,
    pageCount: pagination.pageCount,
    pageChainDigest: pagination.pageChainDigest.toLowerCase(),
    terminalCursor: pagination.terminalCursor === null ? null : requiredText(pagination.terminalCursor, "manifest.pagination.terminalCursor", 500)
  });
}

/** SHA-256 fingerprint of the complete, sorted source export record-ID set. */
export function calculateSourceRecordIdsDigest(recordIds) {
  if (!Array.isArray(recordIds) || recordIds.length === 0) {
    fail("SOURCE_ATTESTATION_INVALID", "A non-empty source record-ID set is required.");
  }
  const ids = recordIds.map((id, index) => requiredText(id, "recordIds[" + index + "]", 200)).sort();
  if (new Set(ids).size !== ids.length) {
    fail("SOURCE_ATTESTATION_DUPLICATE_RECORD", "The source export record-ID set contains duplicates.");
  }
  return createHash("sha256").update(stableJson(ids), "utf8").digest("hex");
}

/** Canonical UTF-8 JSON representation that source signers must sign. */
export function serializeSourceExportAttestationPayload({ manifest, scope, attestation = manifest?.sourceAttestation } = {}) {
  return stableJson(buildSourceExportAttestationPayload({ manifest, scope, attestation }));
}

/**
 * Verifies an Ed25519 source-native export attestation against a server-managed
 * trusted-key registry and a durable replay/claim registry.
 *
 * The signature proves that a trusted source key signed these exact claims. It
 * does not independently prove that the vendor's query semantics or population
 * rules are correct; those require a separately reviewed source-specific contract.
 */
export function createSourceExportAttestationVerifier({
  trustedKeyRegistry,
  replayRegistry,
  verifierId,
  clock = () => new Date(),
  maxAttestationAgeMs = 24 * 60 * 60 * 1000,
  allowedClockSkewMs = 30 * 1000
} = {}) {
  if (typeof trustedKeyRegistry?.getTrustedKey !== "function") {
    throw new TypeError("A server-managed trusted source-key registry is required.");
  }
  if (typeof replayRegistry?.claimAttestation !== "function") {
    throw new TypeError("A durable source-attestation replay registry is required.");
  }
  if (typeof verifierId !== "string" || !verifierId.trim()) throw new TypeError("A stable verifier ID is required.");
  if (typeof clock !== "function" || !Number.isSafeInteger(maxAttestationAgeMs) || maxAttestationAgeMs < 1 ||
      !Number.isSafeInteger(allowedClockSkewMs) || allowedClockSkewMs < 0) {
    throw new TypeError("Valid clock and attestation freshness settings are required.");
  }

  return Object.freeze({
    async verifyCoverage({ principal, manifest, facts, scope } = {}) {
      if (!isVerifiedTenantPrincipal(principal)) {
        fail("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
      }
      if (!Array.isArray(facts) || facts.length === 0) {
        fail("SOURCE_ATTESTATION_INVALID", "A non-empty source fact population is required.");
      }
      if (scope?.tenantId !== principal.tenantId) {
        fail("SOURCE_ATTESTATION_SCOPE_MISMATCH", "The attestation scope does not match the verified tenant.", 403);
      }
      if (!Array.isArray(manifest?.includedRecordIds) || !Array.isArray(manifest?.excludedRecords)) {
        fail("SOURCE_ATTESTATION_INVALID", "The platform inclusion/exclusion ledger is required for coverage verification.");
      }
      const attestation = manifest?.sourceAttestation;
      if (!attestation || attestation.algorithm !== "Ed25519") {
        fail("SOURCE_ATTESTATION_REQUIRED", "A source-native Ed25519 export attestation is required.", 409);
      }
      const sourceSystem = requiredText(scope?.sourceSystem, "scope.sourceSystem");
      const keyId = requiredText(attestation.keyId, "sourceAttestation.keyId", 200);
      const attestationId = requiredText(attestation.attestationId, "sourceAttestation.attestationId", 300);
      const issuedAt = parseTimestamp(attestation.issuedAt, "sourceAttestation.issuedAt");
      const expiresAt = parseTimestamp(attestation.expiresAt, "sourceAttestation.expiresAt");
      const nowValue = clock();
      const now = nowValue instanceof Date ? nowValue.getTime() : Date.parse(nowValue);
      if (!Number.isFinite(now)) fail("SOURCE_ATTESTATION_CLOCK_INVALID", "The verifier clock returned an invalid time.", 503);
      if (issuedAt > now + allowedClockSkewMs || expiresAt <= now || expiresAt <= issuedAt ||
          now - issuedAt > maxAttestationAgeMs || expiresAt - issuedAt > maxAttestationAgeMs) {
        fail("SOURCE_ATTESTATION_EXPIRED", "The source export attestation is expired, stale or not yet valid.", 409);
      }

      let trustedKey;
      try {
        trustedKey = await trustedKeyRegistry.getTrustedKey({ sourceSystem, keyId, tenantId: principal.tenantId });
      } catch {
        fail("SOURCE_ATTESTATION_TRUST_UNAVAILABLE", "The trusted source-key registry is unavailable.", 503);
      }
      if (!trustedKey || trustedKey.status !== "active" || trustedKey.keyId !== keyId ||
          trustedKey.sourceSystem !== sourceSystem ||
          (trustedKey.tenantId !== undefined && trustedKey.tenantId !== null && trustedKey.tenantId !== principal.tenantId) ||
          typeof trustedKey.publicKeyPem !== "string") {
        fail("SOURCE_ATTESTATION_KEY_UNTRUSTED", "The source signing key is unknown, revoked or outside its registered scope.", 403);
      }
      const keyNotBefore = trustedKey.notBefore ? parseTimestamp(trustedKey.notBefore, "trustedKey.notBefore") : Number.NEGATIVE_INFINITY;
      const keyNotAfter = trustedKey.notAfter ? parseTimestamp(trustedKey.notAfter, "trustedKey.notAfter") : Number.POSITIVE_INFINITY;
      if (issuedAt < keyNotBefore || issuedAt >= keyNotAfter) {
        fail("SOURCE_ATTESTATION_KEY_INVALID", "The source signing key was not valid when the attestation was issued.", 403);
      }

      const signature = requiredText(attestation.signature, "sourceAttestation.signature", 2048);
      if (!/^[A-Za-z0-9_-]+$/.test(signature)) fail("SOURCE_ATTESTATION_INVALID", "The Ed25519 signature encoding is invalid.");
      const payload = buildSourceExportAttestationPayload({ manifest, scope, attestation });
      if (payload.expectedRecordCount !== facts.length) {
        fail("SOURCE_ATTESTATION_COUNT_MISMATCH", "The signed source export count does not match the returned fact population.", 403);
      }
      let signatureValid = false;
      try {
        signatureValid = verifySignature(
          null,
          Buffer.from(serializeSourceExportAttestationPayload({ manifest, scope, attestation }), "utf8"),
          createPublicKey(trustedKey.publicKeyPem),
          Buffer.from(signature, "base64url")
        );
      } catch {
        fail("SOURCE_ATTESTATION_KEY_INVALID", "The registered source public key or signature could not be validated.", 403);
      }
      if (!signatureValid) fail("SOURCE_ATTESTATION_SIGNATURE_INVALID", "The source export attestation signature is invalid.", 403);
      const actualRecordIdsDigest = calculateSourceRecordIdsDigest(facts.map((fact, index) =>
        requiredText(fact?.recordId, "facts[" + index + "].recordId", 200)
      ));
      if (actualRecordIdsDigest !== payload.sourceRecordIdsDigest) {
        fail("SOURCE_ATTESTATION_RECORD_SET_MISMATCH", "The returned source records do not match the record-ID set authenticated by the source attestation.", 403);
      }
      if (payload.tenantId !== principal.tenantId ||
          payload.sourceSystem !== scope.sourceSystem || payload.metricId !== scope.metricId ||
          payload.calculationVersion !== scope.calculationVersion ||
          payload.periodStart !== canonicalTimestamp(scope.periodStart, "scope.periodStart") ||
          payload.periodEnd !== canonicalTimestamp(scope.periodEnd, "scope.periodEnd")) {
        fail("SOURCE_ATTESTATION_SCOPE_MISMATCH", "The signed source claims do not match the verified tenant and requested metric scope.", 403);
      }

      let replayDecision;
      try {
        replayDecision = await replayRegistry.claimAttestation({
          sourceSystem, keyId, attestationId, tenantId: principal.tenantId,
          snapshotId: payload.snapshotId, manifestDigest: payload.manifestDigest,
          scopeDigest: createHash("sha256").update(stableJson({
            tenantId: payload.tenantId, sourceSystem: payload.sourceSystem, metricId: payload.metricId,
            calculationVersion: payload.calculationVersion, periodStart: payload.periodStart,
            periodEnd: payload.periodEnd, selectionVersion: payload.selectionVersion
          })).digest("hex"),
          expiresAt: new Date(expiresAt).toISOString()
        });
      } catch {
        fail("SOURCE_ATTESTATION_REPLAY_STATE_UNAVAILABLE", "The durable source-attestation replay registry is unavailable.", 503);
      }
      if (!replayDecision || replayDecision.accepted !== true ||
          typeof replayDecision.claimId !== "string" || !replayDecision.claimId.trim()) {
        fail("SOURCE_ATTESTATION_REPLAY_REJECTED", "The source attestation could not be safely claimed or was replayed with conflicting scope.", 409);
      }

      const checkedAt = new Date(now).toISOString();
      return Object.freeze({
        outcome: "verified", independentSourceControlVerified: true,
        manifestDigest: payload.manifestDigest, manifestDigestAlgorithm: payload.manifestDigestAlgorithm,
        snapshotId: payload.snapshotId, evidenceRef: payload.evidenceRef,
        selectionContractDigest: payload.selectionContractDigest,
        tenantId: payload.tenantId, sourceSystem: payload.sourceSystem, metricId: payload.metricId,
        calculationVersion: payload.calculationVersion, periodStart: payload.periodStart, periodEnd: payload.periodEnd,
        expectedRecordCount: payload.expectedRecordCount,
        includedRecordCount: manifest.includedRecordIds.length,
        excludedRecordCount: manifest.excludedRecords.length,
        paginationComplete: payload.paginationComplete,
        pageChainDigest: payload.pageChainDigest,
        verifierId: verifierId.trim(), verificationId: attestationId, checkedAt,
        trustedKeyId: keyId, replayClaimId: replayDecision.claimId
      });
    }
  });
}
