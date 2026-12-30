import test from "node:test";
import assert from "node:assert/strict";
import { createCommercialReportingService } from "./commercial-reporting.mjs";

const owner = { tenantId: "tenant-a", userId: "user-a", role: "tenant_owner" };
function fixture(row) {
  let calls = 0;
  const repository = {
    async withTenantTransaction(principal, work) {
      assert.equal(principal.tenantId, "tenant-a");
      return work({ async getCommercialSummary() { calls += 1; return row; } });
    }
  };
  return { service: createCommercialReportingService({ repository }), get calls() { return calls; } };
}

test("reports accepted value, invoiced value and cash collected as separate measures", async () => {
  const f = fixture({
    enquiry_count: "20", accepted_quote_count: "5", accepted_enquiry_count: "5",
    accepted_quote_value_minor: "780000", invoice_count: "4",
    invoiced_value_minor: "520000", gross_receipts_minor: "410000",
    refunds_minor: "10000", net_collected_minor: "400000", outstanding_minor: "120000"
  });
  const summary = await f.service.summary(owner);
  assert.deepEqual(summary, {
    currency: "GBP", enquiryCount: 20, acceptedQuoteCount: 5, acceptedEnquiryCount: 5,
    acceptedQuoteValueMinor: 780000, enquiryToAcceptedQuotePercent: 25,
    invoiceCount: 4, invoicedValueMinor: 520000, grossReceiptsMinor: 410000,
    refundsMinor: 10000, netCollectedMinor: 400000, outstandingMinor: 120000
  });
  assert.equal(f.calls, 1);
});

test("handles an empty tenant without dividing by zero", async () => {
  const f = fixture({});
  const summary = await f.service.summary(owner);
  assert.equal(summary.enquiryCount, 0);
  assert.equal(summary.enquiryToAcceptedQuotePercent, 0);
  assert.equal(summary.netCollectedMinor, 0);
});

test("rejects unauthenticated and non-member roles", async () => {
  const f = fixture({});
  await assert.rejects(f.service.summary(null), error => error.code === "AUTHENTICATION_REQUIRED");
  await assert.rejects(f.service.summary({ ...owner, role: "external" }), error => error.code === "FORBIDDEN");
  assert.equal(f.calls, 0);
});

test("fails closed when aggregate totals are unsafe or ledger arithmetic is inconsistent", async () => {
  const unsafe = fixture({ enquiry_count: "9007199254740992" });
  await assert.rejects(unsafe.service.summary(owner), error => error.code === "REPORT_TOTAL_OUT_OF_RANGE");
  const inconsistentLedger = fixture({ gross_receipts_minor: "100", refunds_minor: "20", net_collected_minor: "90" });
  await assert.rejects(inconsistentLedger.service.summary(owner), error => error.code === "REPORTING_INVARIANT_VIOLATION");
  const inconsistentAcceptedQuotes = fixture({ accepted_quote_count: "2", accepted_enquiry_count: "1" });
  await assert.rejects(inconsistentAcceptedQuotes.service.summary(owner), error => error.code === "REPORTING_INVARIANT_VIOLATION");
  const inconsistentOutstanding = fixture({
    invoiced_value_minor: "1000", gross_receipts_minor: "400",
    refunds_minor: "100", net_collected_minor: "300", outstanding_minor: "600"
  });
  await assert.rejects(inconsistentOutstanding.service.summary(owner), error => error.code === "REPORTING_INVARIANT_VIOLATION");
  const overCollected = fixture({
    invoiced_value_minor: "100", gross_receipts_minor: "120",
    refunds_minor: "0", net_collected_minor: "120", outstanding_minor: "0"
  });
  await assert.rejects(overCollected.service.summary(owner), error => error.code === "REPORTING_INVARIANT_VIOLATION");
});

test("accepts the maximum safe integer for every monetary and count aggregate", async () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const f = fixture({
    enquiry_count: String(maximum),
    accepted_quote_count: "0", accepted_enquiry_count: "0",
    accepted_quote_value_minor: String(maximum),
    invoice_count: String(maximum),
    invoiced_value_minor: String(maximum),
    gross_receipts_minor: String(maximum),
    refunds_minor: "0",
    net_collected_minor: String(maximum),
    outstanding_minor: "0"
  });
  const summary = await f.service.summary(owner);
  assert.equal(summary.enquiryCount, maximum);
  assert.equal(summary.acceptedQuoteValueMinor, maximum);
  assert.equal(summary.invoiceCount, maximum);
  assert.equal(summary.invoicedValueMinor, maximum);
  assert.equal(summary.grossReceiptsMinor, maximum);
  assert.equal(summary.netCollectedMinor, maximum);
});

test("rejects unsafe integer overflow independently for every reporting aggregate", async () => {
  const fields = [
    "enquiry_count",
    "accepted_quote_count",
    "accepted_enquiry_count",
    "accepted_quote_value_minor",
    "invoice_count",
    "invoiced_value_minor",
    "gross_receipts_minor",
    "refunds_minor",
    "net_collected_minor",
    "outstanding_minor"
  ];
  for (const field of fields) {
    const f = fixture({ [field]: "9007199254740992" });
    await assert.rejects(
      f.service.summary(owner),
      error => error.code === "REPORT_TOTAL_OUT_OF_RANGE",
      field + " must reject values beyond Number.MAX_SAFE_INTEGER"
    );
    assert.equal(f.calls, 1, field + " should be read exactly once");
  }
});

test("rejects fractional and negative aggregate values instead of rounding or coercing them", async () => {
  for (const value of ["1.5", "-1"]) {
    const f = fixture({ enquiry_count: value });
    await assert.rejects(
      f.service.summary(owner),
      error => error.code === "REPORT_TOTAL_OUT_OF_RANGE"
    );
  }
});

test("rejects accepted enquiry counts greater than all enquiries", async () => {
  const f = fixture({
    enquiry_count: "2",
    accepted_quote_count: "3",
    accepted_enquiry_count: "3"
  });
  await assert.rejects(
    f.service.summary(owner),
    error => error.code === "REPORTING_INVARIANT_VIOLATION"
  );
});

test("calculates the accepted enquiry conversion percentage to one decimal place", async () => {
  const f = fixture({
    enquiry_count: "3",
    accepted_quote_count: "1",
    accepted_enquiry_count: "1"
  });
  const summary = await f.service.summary(owner);
  assert.equal(summary.enquiryToAcceptedQuotePercent, 33.3);
});

test("rejects malformed aggregate scalar types instead of coercing them", async () => {
  for (const value of [true, false, "", " ", "1.0", "1e2", "0x10", [], {}]) {
    const f = fixture({ enquiry_count: value });
    await assert.rejects(
      f.service.summary(owner),
      error => error.code === "REPORT_TOTAL_OUT_OF_RANGE",
      "must reject malformed aggregate value " + String(value)
    );
  }
});
