import test from "node:test";
import assert from "node:assert/strict";
import { calculateSourcePageChainDigest, validateSourcePageChain } from "./moat-source-page-chain.mjs";

const snapshotId = "crm-snapshot-2026-12-27";
const pages = [
  { pageNumber: 1, snapshotId, requestCursor: null, nextCursor: "cursor-2", recordIds: ["lead-1", "lead-2"] },
  { pageNumber: 2, snapshotId, requestCursor: "cursor-2", nextCursor: "cursor-3", recordIds: ["lead-3"] },
  { pageNumber: 3, snapshotId, requestCursor: "cursor-3", nextCursor: null, recordIds: ["lead-4", "lead-5"] }
];
function pagination(overrides = {}) {
  return {
    complete: true, pageCount: pages.length, terminalCursor: "cursor-3",
    pageChainDigest: calculateSourcePageChainDigest(pages), ...overrides
  };
}
const ids = ["lead-1", "lead-2", "lead-3", "lead-4", "lead-5"];

test("accepts a contiguous page chain whose ordered IDs equal the parsed export", () => {
  const result = validateSourcePageChain({ pages, parsedRecordIds: ids, snapshotId, pagination: pagination() });
  assert.equal(result.pageCount, 3);
  assert.equal(result.recordCount, 5);
  assert.equal(result.pageChainDigest, pagination().pageChainDigest);
  assert.ok(Object.isFrozen(result));
});

test("rejects missing pages and incomplete pagination claims", () => {
  assert.throws(() => validateSourcePageChain({ pages: [], parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_INVALID" });
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: ids, snapshotId, pagination: pagination({ complete: false }) }), { code: "SOURCE_PAGE_CHAIN_INCOMPLETE" });
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: ids, snapshotId, pagination: pagination({ pageCount: 2 }) }), { code: "SOURCE_PAGE_CHAIN_INCOMPLETE" });
});

test("rejects page gaps, reordering, repeated cursors and snapshot drift", () => {
  const gap = [pages[0], { ...pages[1], requestCursor: "wrong" }, pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: gap, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_CURSOR_GAP" });
  const reordered = [pages[1], pages[0], pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: reordered, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_INVALID" });
  const drift = [pages[0], { ...pages[1], snapshotId: "other-snapshot" }, pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: drift, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_INVALID" });
  const replay = [pages[0], { ...pages[1], nextCursor: "cursor-2" }, pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: replay, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_CURSOR_REPLAY" });
});

test("rejects duplicated, missing, extra or reordered records across pages", () => {
  const duplicate = [pages[0], { ...pages[1], recordIds: ["lead-2"] }, pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: duplicate, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH" });
  const missing = ["lead-1", "lead-2", "lead-4", "lead-5"];
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: missing, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH" });
  const reordered = ["lead-2", "lead-1", "lead-3", "lead-4", "lead-5"];
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: reordered, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH" });
});

test("rejects a changed page transcript or terminal cursor", () => {
  const changed = [pages[0], { ...pages[1], recordIds: ["lead-3", "lead-extra"] }, pages[2]];
  assert.throws(() => validateSourcePageChain({ pages: changed, parsedRecordIds: ids, snapshotId, pagination: pagination() }), { code: "SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH" });
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: ids, snapshotId, pagination: pagination({ terminalCursor: "wrong" }) }), { code: "SOURCE_PAGE_CHAIN_TERMINAL_INVALID" });
});

test("rejects missing snapshot identity and oversized page-chain inputs", () => {
  assert.throws(() => validateSourcePageChain({ pages, parsedRecordIds: ids, snapshotId: "", pagination: pagination() }), {
    code: "SOURCE_PAGE_CHAIN_INVALID"
  });
  assert.throws(() => validateSourcePageChain({
    pages: Array.from({ length: 10001 }, (_, index) => ({
      pageNumber: index + 1, snapshotId, requestCursor: null, nextCursor: null, recordIds: ["x"]
    })),
    parsedRecordIds: ids, snapshotId, pagination: { ...pagination(), pageCount: 10001 }
  }), { code: "SOURCE_PAGE_CHAIN_INVALID" });
});
