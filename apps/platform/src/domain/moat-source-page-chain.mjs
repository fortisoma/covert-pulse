import { createHash } from "node:crypto";
import { types as nodeTypes } from "node:util";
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

function exactObject(value, field, allowedKeys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || nodeTypes.isProxy(value)) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " must be a plain data object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " must be a plain data object.");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.some(key => typeof key !== "string" || !allowedKeys.includes(key))) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " contains an unknown or symbolic property.");
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      fail("SOURCE_PAGE_CHAIN_INVALID", field + " must contain enumerable data properties only.");
    }
  }
  return Object.fromEntries(keys.map(key => [key, descriptors[key].value]));
}

function exactArray(value, field, maxLength) {
  if (nodeTypes.isProxy(value) || !Array.isArray(value) || value.length < 1 || value.length > maxLength) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " must be a bounded, dense array.");
  }
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1 || !keys.includes("length")) {
    fail("SOURCE_PAGE_CHAIN_INVALID", field + " must not contain sparse slots or custom properties.");
  }
  const result = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      fail("SOURCE_PAGE_CHAIN_INVALID", field + " must contain enumerable data elements only.");
    }
    result.push(descriptor.value);
  }
  return result;
}

function stableJson(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (!value || typeof value !== "object" || nodeTypes.isProxy(value) || seen.has(value)) {
    fail("SOURCE_PAGE_CHAIN_INVALID", "Page-chain claims contain unsupported or cyclic values.");
  }
  seen.add(value);
  let encoded;
  if (Array.isArray(value)) {
    const items = exactArray(value, "page-chain array", 100000);
    encoded = "[" + items.map(item => stableJson(item, seen)).join(",") + "]";
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("SOURCE_PAGE_CHAIN_INVALID", "Page-chain claims contain unsupported object prototypes.");
    }
    const keys = Reflect.ownKeys(value);
    if (keys.some(key => typeof key !== "string")) {
      fail("SOURCE_PAGE_CHAIN_INVALID", "Page-chain claims cannot contain symbolic properties.");
    }
    const descriptors = Object.getOwnPropertyDescriptors(value);
    const entries = keys.map(key => {
      const descriptor = descriptors[key];
      if (!descriptor || !descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
        fail("SOURCE_PAGE_CHAIN_INVALID", "Page-chain claims must contain enumerable data properties only.");
      }
      return [key, descriptor.value];
    }).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
    encoded = "{" + entries.map(([key, item]) => JSON.stringify(key) + ":" + stableJson(item, seen)).join(",") + "}";
  }
  seen.delete(value);
  return encoded;
}

export function calculateSourcePageChainDigest(pages) {
  return createHash("sha256").update(stableJson(pages), "utf8").digest("hex");
}

/**
 * Validates a contiguous, snapshot-bound page chain against the record IDs
 * parsed from the raw export. This verifies the supplied page transcript,
 * not that the vendor's API returned every record that should exist.
 */
export function validateSourcePageChain(options = {}) {
  const input = exactObject(options, "options", ["pages", "parsedRecordIds", "snapshotId", "pagination"]);
  const pages = exactArray(input.pages, "pages", 10000);
  const parsedRecordIds = exactArray(input.parsedRecordIds, "parsedRecordIds", 100000);
  const pagination = exactObject(input.pagination, "pagination", ["complete", "pageCount", "pageChainDigest", "terminalCursor"]);
  if (pagination.complete !== true || pagination.pageCount !== pages.length ||
      typeof pagination.pageChainDigest !== "string" || !/^[a-f0-9]{64}$/i.test(pagination.pageChainDigest)) {
    fail("SOURCE_PAGE_CHAIN_INCOMPLETE", "The signed manifest must declare a complete page count and page-chain digest.", 409);
  }
  const expectedSnapshotId = requiredText(input.snapshotId, "snapshotId", 300);
  const expectedIds = parsedRecordIds.map((id, index) => requiredText(id, "parsedRecordIds[" + index + "]", 200));
  if (new Set(expectedIds).size !== expectedIds.length) {
    fail("SOURCE_PAGE_CHAIN_DUPLICATE_RECORD", "The parsed export contains duplicate record IDs.", 409);
  }
  const issuedCursors = new Set();
  const consumedCursors = new Set();
  const flattened = [];
  let previousNextCursor = null;
  const canonicalPages = pages.map((rawPage, index) => {
    const page = exactObject(rawPage, "pages[" + index + "]", ["pageNumber", "snapshotId", "requestCursor", "nextCursor", "recordIds"]);
    const pageRecordIds = exactArray(page.recordIds, "pages[" + index + "].recordIds", 10000);
    if (page.pageNumber !== index + 1 || page.snapshotId !== expectedSnapshotId) {
      fail("SOURCE_PAGE_CHAIN_INVALID", "Page number or snapshot is invalid at page " + (index + 1) + ".");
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
    const recordIds = pageRecordIds.map((id, itemIndex) =>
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
