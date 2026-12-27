import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseGovernedSourceExport } from "./moat-source-export-parser.mjs";

const contract = {
  contractId: "crm-lead-response-population", version: "1.0.0",
  sourceSystem: "crm", metricId: "lead-response", timezone: "Europe/London",
  fields: { recordId: "id", timestamp: "createdAt", status: "status", deletedAt: "deletedAt", mergedInto: "mergedInto" },
  intervalBoundary: "[start,end)", deletedRecordPolicy: "exclude",
  mergedRecordPolicy: "exclude", duplicateRecordPolicy: "reject",
  includedStatuses: ["new"], excludedStatuses: ["spam"]
};
function exportBytes(records) {
  return Buffer.from(JSON.stringify({ version: "source-export/v1", records }), "utf8");
}
function integrity(bytes, algorithm = "sha256") {
  return { algorithm, digest: createHash(algorithm).update(bytes).digest("hex") };
}
const records = [
  { id: "lead-1", createdAt: "2026-12-01T00:00:00Z", status: "new", deletedAt: null, mergedInto: null },
  { id: "lead-2", createdAt: "2026-12-01T12:00:00+00:00", status: "spam", deletedAt: null, mergedInto: null }
];

test("derives normalised selection records from digest-verified raw JSON bytes", () => {
  const bytes = exportBytes(records);
  const parsed = parseGovernedSourceExport({ contract, bytes, integrity: integrity(bytes) });
  assert.equal(parsed.exportVersion, "source-export/v1");
  assert.equal(parsed.recordCount, 2);
  assert.deepEqual(parsed.records, records);
  assert.equal(parsed.observedDigest, integrity(bytes).digest);
  assert.ok(Object.isFrozen(parsed));
  assert.ok(Object.isFrozen(parsed.records));
});

test("supports SHA-384 and SHA-512 governed export digests", () => {
  const bytes = exportBytes(records);
  for (const algorithm of ["sha384", "sha512"]) {
    assert.equal(parseGovernedSourceExport({ contract, bytes, integrity: integrity(bytes, algorithm) }).recordCount, 2);
  }
});

test("rejects raw byte tampering before parsing", () => {
  const bytes = exportBytes(records);
  const changed = Buffer.from(bytes);
  changed[changed.length - 2] ^= 1;
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: changed, integrity: integrity(bytes) }), { code: "SOURCE_EXPORT_DIGEST_MISMATCH" });
});

test("rejects malformed UTF-8, invalid JSON and unsupported export schema", () => {
  const invalidUtf8 = Buffer.from([0xff, 0xfe]);
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: invalidUtf8, integrity: integrity(invalidUtf8) }), { code: "SOURCE_EXPORT_PARSE_FAILED" });
  const invalidJson = Buffer.from("{not-json");
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: invalidJson, integrity: integrity(invalidJson) }), { code: "SOURCE_EXPORT_PARSE_FAILED" });
  const wrongVersion = Buffer.from(JSON.stringify({ version: "source-export/v2", records }));
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: wrongVersion, integrity: integrity(wrongVersion) }), { code: "SOURCE_EXPORT_SCHEMA_INVALID" });
});

test("rejects duplicate IDs, missing mapped fields and ambiguous timestamps", () => {
  const duplicate = exportBytes([records[0], records[0]]);
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: duplicate, integrity: integrity(duplicate) }), { code: "SOURCE_EXPORT_DUPLICATE_RECORD" });
  const missing = exportBytes([{ ...records[0], status: undefined }]);
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: missing, integrity: integrity(missing) }), { code: "SOURCE_EXPORT_NORMALIZATION_INVALID" });
  const ambiguous = exportBytes([{ ...records[0], createdAt: "2026-12-01T00:00:00" }]);
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: ambiguous, integrity: integrity(ambiguous) }), { code: "SOURCE_EXPORT_NORMALIZATION_INVALID" });
});

test("rejects empty, oversized and non-byte source exports", () => {
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: Buffer.alloc(0), integrity: integrity(Buffer.from("x")) }), { code: "SOURCE_EXPORT_BYTES_INVALID" });
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: "not bytes", integrity: { algorithm: "sha256", digest: "a".repeat(64) } }), { code: "SOURCE_EXPORT_BYTES_INVALID" });
  assert.throws(() => parseGovernedSourceExport({ contract, bytes: Buffer.alloc(20 * 1024 * 1024 + 1), integrity: { algorithm: "sha256", digest: "a".repeat(64) } }), { code: "SOURCE_EXPORT_BYTES_INVALID" });
});

test("rejects ambiguous empty deletion and merge markers instead of coercing them to null", () => {
  for (const changed of [
    { deletedAt: "" },
    { mergedInto: "" }
  ]) {
    const malformed = exportBytes([{ ...records[0], ...changed }]);
    assert.throws(() => parseGovernedSourceExport({ contract, bytes: malformed, integrity: integrity(malformed) }), {
      code: "SOURCE_EXPORT_NORMALIZATION_INVALID"
    });
  }
});
