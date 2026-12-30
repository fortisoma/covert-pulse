import { DomainError } from "./enquiries.mjs";

const READ = new Set(["tenant_owner", "administrator", "manager", "team_member", "read_only"]);

function principal(value) {
  if (!value || typeof value.userId !== "string" || typeof value.tenantId !== "string" || typeof value.role !== "string") {
    throw new DomainError("AUTHENTICATION_REQUIRED", "A verified tenant principal is required.", 401);
  }
  if (!READ.has(value.role)) throw new DomainError("FORBIDDEN", "Your role cannot view commercial reporting.", 403);
}
function integer(value, field) {
  const raw = value ?? 0;
  const validType = typeof raw === "number" || (typeof raw === "string" && /^(0|[1-9]\\d*)$/.test(raw));
  const result = validType ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new DomainError("REPORT_TOTAL_OUT_OF_RANGE", field + " exceeds the supported reporting range.", 500);
  }
  return result;
}

export function createCommercialReportingService({ repository } = {}) {
  if (typeof repository?.withTenantTransaction !== "function") {
    throw new TypeError("A tenant repository is required.");
  }
  return Object.freeze({
    async summary(p) {
      principal(p);
      return repository.withTenantTransaction(p, async tx => {
        if (typeof tx.getCommercialSummary !== "function") {
          throw new DomainError("REPORTING_UNAVAILABLE", "Commercial reporting is not available from this repository.", 503);
        }
        const row = await tx.getCommercialSummary();
        const enquiryCount = integer(row?.enquiry_count, "enquiryCount");
        const acceptedQuoteCount = integer(row?.accepted_quote_count, "acceptedQuoteCount");
        const acceptedEnquiryCount = integer(row?.accepted_enquiry_count, "acceptedEnquiryCount");
        const acceptedQuoteValueMinor = integer(row?.accepted_quote_value_minor, "acceptedQuoteValueMinor");
        const invoiceCount = integer(row?.invoice_count, "invoiceCount");
        const invoicedValueMinor = integer(row?.invoiced_value_minor, "invoicedValueMinor");
        const grossReceiptsMinor = integer(row?.gross_receipts_minor, "grossReceiptsMinor");
        const refundsMinor = integer(row?.refunds_minor, "refundsMinor");
        const netCollectedMinor = integer(row?.net_collected_minor, "netCollectedMinor");
        const outstandingMinor = integer(row?.outstanding_minor, "outstandingMinor");
        if (acceptedQuoteCount !== acceptedEnquiryCount) {
          throw new DomainError("REPORTING_INVARIANT_VIOLATION", "Accepted quotation counts do not reconcile with accepted enquiries.", 500);
        }
        if (acceptedEnquiryCount > enquiryCount) {
          throw new DomainError("REPORTING_INVARIANT_VIOLATION", "Accepted enquiries cannot exceed the total enquiry count.", 500);
        }
        if (refundsMinor > grossReceiptsMinor || netCollectedMinor !== grossReceiptsMinor - refundsMinor) {
          throw new DomainError("REPORTING_INVARIANT_VIOLATION", "Payment ledger totals are inconsistent.", 500);
        }
        if (netCollectedMinor > invoicedValueMinor || outstandingMinor !== invoicedValueMinor - netCollectedMinor) {
          throw new DomainError("REPORTING_INVARIANT_VIOLATION", "Invoice balances do not reconcile with net collected cash.", 500);
        }
        return Object.freeze({
          currency: "GBP",
          enquiryCount,
          acceptedQuoteCount,
          acceptedEnquiryCount,
          acceptedQuoteValueMinor,
          enquiryToAcceptedQuotePercent: enquiryCount === 0 ? 0 : Math.round(acceptedEnquiryCount / enquiryCount * 1000) / 10,
          invoiceCount,
          invoicedValueMinor,
          grossReceiptsMinor,
          refundsMinor,
          netCollectedMinor,
          outstandingMinor
        });
      });
    }
  });
}
