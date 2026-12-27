import { createHash } from "node:crypto";
import { DomainError } from "./enquiries.mjs";

function fail(code, message, status = 400) {
  throw new DomainError(code, message, status);
}

function requiredText(value, field, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " must be a non-empty string.");
  }
  return value.trim();
}

function stableJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  fail("SOURCE_PAGE_CHAIN_INVALID", "Page-chain claims contain unsupported values.");
}

export function calculateSourcePageChainDigest(pages) {
  return createHash("sha256").update(stableJson(pages), "utf8").digest("hex");
}

/**
 * Validates a contiguous, snapshot-bound page chain against the record IDs
 * parsed from the raw export. This verifies the supplied page transcript,
 * not that the vendor's API returned every record that should exist.
 */
export function validateSourcePageChain({ pages, parsedRecordIds, snapshotId, pagination } = {}) {
  if (!Array.isArray(pages) || pages.length === 0 || pages.length > 10000 ||
      !Array.isArray(parsedRecordIds) || parsedRecordIds.length === 0 || parsedRecordIds.length > 100000) {
    fail("SOURCE_PAGE_CHAIN_INVALID", "A non-empty page chain of at most 10,000 pages and at most 100,000 record IDs is required.");
  }
  if (!pagination || pagination.complete !== true || pagination.pageCount !== pages.length ||
      typeof pagination.pageChainDigest !== "string" || !/^[a-f0-9]{64}$/i.test(pagination.pageChainDigest)) {
    fail("SOURCE_PAGE_CHAIN_INCOMPLETE", "The signed manifest must declare a complete page count and page-chain digest.", 409);
  }
  const expectedSnapshotId = requiredText(snapshotId, "snapshotId", 300);
  const expectedIds = parsedRecordIds.map((id, index) => requiredText(id, "parsedRecordIds[" + index + "]", 200));
  if (new Set(expectedIds).size !== expectedIds.length) {
    fail("SOURCE_PAGE_CHAIN_DUPLICATE_RECORD", "The parsed export contains duplicate record IDs.", 409);
  }
  const issuedCursors = new Set();
  const consumedCursors = new Set();
  const flattened = [];
  let previousNextCursor = null;
  const canonicalPages = pages.map((page, index) => {
    if (!page || typeof page !== "object" || Array.isArray(page) || page.pageNumber !== index + 1 ||
        page.snapshotId !== expectedSnapshotId || !Array.isArray(page.recordIds) ||
        page.recordIds.length === 0 || page.recordIds.length > 10000) {
      fail("SOURCE_PAGE_CHAIN_INVALID", "Page number, snapshot or record list is invalid at page " + (index + 1) + ".");
    }
    const requestCursor = page.requestCursor === null ? null : requiredText(page.requestCursor, "pages[" + index + "].requestCursor");
    const nextCursor = page.nextCursor === null ? null : requiredText(page.nextCursor, "pages[" + index + "].nextCursor");
    if (requestCursor !== previousNextCursor) {
      fail("SOURCE_PAGE_CHAIN_CURSOR_GAP", "Page request cursors are not contiguous.", 409);
    }
    if (requestCursor !== null) {
      if (consumedCursors.has(requestCursor) || !issuedCursors.has(requestCursor)) {
        fail("SOURCE_PAGE_CHAIN_CURSOR_REPLAY", "A pagination cursor was replayed or was never issued by the preceding page.", 409);
      }
      consumedCursors.add(requestCursor);
    }
    if (nextCursor !== null) {
      if (issuedCursors.has(nextCursor) || consumedCursors.has(nextCursor) || nextCursor === requestCursor) {
        fail("SOURCE_PAGE_CHAIN_CURSOR_REPLAY", "A pagination cursor was repeated or looped.", 409);
      }
      issuedCursors.add(nextCursor);
    }
    const recordIds = page.recordIds.map((id, itemIndex) =>
      requiredText(id, "pages[" + index + "].recordIds[" + itemIndex + "]", 200)
    );
    if (new Set(recordIds).size !== recordIds.length) {
      fail("SOURCE_PAGE_CHAIN_DUPLICATE_RECORD", "A page contains duplicate record IDs.", 409);
    }
    flattened.push(...recordIds);
    previousNextCursor = nextCursor;
    return Object.freeze({ pageNumber: index + 1, snapshotId: expectedSnapshotId, requestCursor, nextCursor, recordIds: Object.freeze(recordIds) });
  });
  if (canonicalPages[0].requestCursor !== null || canonicalPages[canonicalPages.length - 1].nextCursor !== null) {
    fail("SOURCE_PAGE_CHAIN_TERMINAL_INVALID", "The page chain must begin without a cursor and end with a terminal page.", 409);
  }
  if (stableJson(flattened) !== stableJson(expectedIds)) {
    fail("SOURCE_PAGE_CHAIN_RECORD_SET_MISMATCH", "The ordered page record IDs do not exactly match the parsed export.", 403);
  }
  const digest = calculateSourcePageChainDigest(canonicalPages);
  if (digest !== pagination.pageChainDigest.toLowerCase()) {
    fail("SOURCE_PAGE_CHAIN_DIGEST_MISMATCH", "The page-chain digest does not match the signed manifest.", 403);
  }
  if (pagination.terminalCursor !== canonicalPages[canonicalPages.length - 1].requestCursor) {
    fail("SOURCE_PAGE_CHAIN_TERMINAL_INVALID", "The manifest terminal cursor does not match the final page request cursor.", 403);
  }
  return Object.freeze({
    snapshotId: expectedSnapshotId,
    pageCount: canonicalPages.length,
    recordCount: flattened.length,
    pageChainDigest: digest
  });
}
