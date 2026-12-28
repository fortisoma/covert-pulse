# COVERT PULSE — contact-data retention and erasure decision record

**Status:** Proposed decision record — not approved for implementation.
**Date:** 28 December 2026
**Scope:** Enquiry/contact and related commercial data held by the COVERT PULSE platform.
**Authority:** This record proposes decision boundaries and evidence requirements. It does not set statutory retention periods, authorise deletion, or permit production processing.

## 1. Decision required

COVERT PULSE needs a purpose-bound lifecycle for contact data and its secondary copies before production use. The current schema contains direct identifiers and free text, while append-only audit and payment records are designed to preserve integrity. A single blanket deletion period would therefore be unsafe and may conflict with accounting, contractual, security or evidential obligations.

**Proposed direction:** classify data by purpose and record type; assign an accountable owner and approved retention rule to each class; make expiry and erasure workflows explicit; and distinguish erasing a contact record from preserving a legally required financial or security record with minimised or pseudonymised identity references.

No retention duration is selected in this record.

## 2. Repository-grounded data classes

| Class | Current repository evidence | Lifecycle question requiring decision |
|---|---|---|
| Enquiry contact details | Enquiry stores contact name, business name, email and phone. | When does the active sales/service purpose end, and what follow-up, dispute or legal basis justifies continued identification? |
| Enquiry narrative | Enquiry summary is free text. | Can the field contain special-category, sensitive or irrelevant personal data? What minimisation and expiry rule applies? |
| Follow-up task content | Task title and description are free text; task links to an enquiry. | Does task content need a shorter lifecycle than the enquiry? What happens to completed/cancelled task text after the purpose ends? |
| Quotation records | Quote reference and description, amount, status and lifecycle timestamps. | Which fields are needed for contractual/accounting evidence, and can customer identity be severed after the service purpose ends? |
| Invoice records | Invoice reference and description, amount, status, due/issue timestamps. | What retention is legally/business required for invoice evidence? Which descriptive fields are unnecessary after settlement? |
| Payment ledger | Receipt/refund entries include amount, reference, method and timestamps; entries are append-only. | Which evidence must remain immutable, for how long, and which fields can be tokenised, redacted or detached from a contact identity? |
| Activity and audit history | Activity/audit metadata and summaries; append-only audit design. | Which event facts must remain, and can personal data be excluded or pseudonymised at source rather than erased later? |
| Exports and generated files | No customer export/download workflow found in the reviewed app tree. | Before enabling exports, what expiry, access, revocation and deletion propagation apply? |
| Logs, traces and provider copies | No application logging/telemetry sink verified; deployment/provider sinks not visible in this repository. | What are the actual sinks, owners, retention periods, access controls and deletion capabilities? |
| Backups and replicas | No production backup/restore configuration found in this repository. | What is the backup retention, encryption, restore process and reconciliation behaviour for erased/restricted records? |

## 3. Proposed lifecycle model

The following states are a candidate model for review, not an implemented state machine:

1. **Active** — processing is permitted for a recorded purpose and approved basis.
2. **Restricted** — routine use is blocked while a correction, objection, withdrawal, dispute or rights request is assessed.
3. **Retention due** — the approved purpose period or review trigger has elapsed.
4. **Legal hold** — a documented, scoped exception temporarily prevents deletion of specified records; hold owner and review date are mandatory.
5. **Deletion pending** — the authorised workflow has approved erasure or purpose-ending action and enumerated all known copies.
6. **Erased / pseudonymised** — direct identifiers and unnecessary free text are removed or irreversibly detached where legally permissible; retained evidence is limited to the approved minimum.
7. **Backup expiry pending** — live systems are reconciled, but immutable backup copies remain only until their approved expiry; restore procedures must reapply the deletion/restriction ledger.
8. **Complete** — all in-scope live copies and downstream processors have confirmed the required action, and backup expiry/reconciliation evidence is recorded.

A record must not move into or out of legal hold solely because an automated model inferred a reason. Hold creation, scope changes and release require an authorised human decision and an audit trail.

## 4. Immutable evidence boundary

Append-only audit and payment-ledger properties protect integrity but do not establish an unlimited retention entitlement.

**Proposed rules for decision:**
- Do not put direct contact details, free-text enquiry narratives, email addresses or phone numbers into audit/activity events.
- Prefer opaque record references and controlled event facts.
- Where financial/accounting or security evidence must be retained, define the minimum required fields and the applicable legal/business basis with qualified review.
- Consider pseudonymisation or severing the identity-to-record mapping where this preserves required transaction evidence without retaining unnecessary direct identifiers.
- Never rewrite or delete immutable ledger entries to simulate a refund, correction or erasure; use explicit compensating events where the financial record requires them.
- A legal hold must be narrow, attributable, time-bounded or periodically reviewed, and removable by an authorised release decision.

These rules require legal, finance, security and product-owner approval before implementation.

## 5. Required policy decisions

| ID | Decision | Required accountable review | Evidence before approval |
|---|---|---|---|
| R-01 | Lawful purpose and retention trigger for enquiries and unsuccessful leads | Product owner + privacy/legal reviewer | Data map, intake purpose, contract/customer journey and documented basis |
| R-02 | Retention of free-text enquiry/task/quote/invoice descriptions | Product owner + privacy/legal reviewer | Field necessity assessment, minimisation and deletion test |
| R-03 | Financial record retention and identity minimisation | Finance owner + privacy/legal reviewer | Applicable accounting/contract obligations and minimum evidence fields |
| R-04 | Audit/activity retention and pseudonymisation | Security owner + privacy/legal reviewer | Threat model, audit purpose, access matrix and immutable-record design |
| R-05 | Legal-hold authority and review cadence | Legal owner + security owner | Authorised roles, scope constraints, event history and release procedure |
| R-06 | Export file expiry and downstream deletion | Product owner + security owner | Export threat model, delivery mechanism, access and expiry tests |
| R-07 | Application/provider log and trace retention | Engineering owner + provider/security reviewer | Actual sink inventory, provider terms, redaction and deletion evidence |
| R-08 | Backup retention, restore fencing and deletion replay | Platform owner + security owner | Backup configuration, encryption/key custody, restore drill and reconciliation evidence |
| R-09 | Processor/subprocessor deletion confirmation | Privacy/legal owner + vendor owner | Processor inventory, contractual terms and verifiable deletion process |
| R-10 | Rights-request intake, identity verification and response workflow | Product owner + privacy/legal reviewer | Request workflow, verification controls, deadlines and exception handling |

## 6. Minimum technical acceptance tests

Implementation must not begin until the policy decisions above identify the relevant fields, triggers, durations and authorised roles. The eventual implementation must then prove:

- A record with no approved purpose or retention class cannot enter the live processing path.
- Tenant boundaries apply to retention scans, rights requests, legal holds and deletion operations.
- A user cannot erase another tenant's records or bypass an active legal hold.
- Exact retries of a deletion request are idempotent; reusing an idempotency key for altered scope is rejected.
- A deletion job records the exact record set, policy version, decision actor, timestamp and per-sink outcome without copying the data being erased into its audit event.
- Failure at one sink leaves the request visibly incomplete and retryable; the system does not report deletion complete on partial success.
- Restoring a backup cannot silently reintroduce data already erased or restricted in the authoritative lifecycle ledger.
- Immutable audit/payment evidence follows its separately approved policy and does not retain unnecessary direct contact data.
- Export files expire and become inaccessible according to their approved policy, with evidence of downstream deletion where required.
- Synthetic test subjects are traceable across primary rows, activity, audit, logs, exports, backups and processor test fixtures.

## 7. Dependencies and non-goals

- The PREMA authenticated database-session and identity boundary must be approved, implemented and verified before tenant-scoped production lifecycle operations are trusted.
- This record does not select a database, object store, logging provider, backup provider, identity provider or privacy vendor.
- This record does not authorise a new COVERT-specific key-management or identity platform.
- No automatic deletion, pseudonymisation, legal hold, export or backup job is implemented by this document.
- No real customer data may be used to validate the design.

## 8. Current disposition

**Proposed:** lifecycle states, data classes, immutable-evidence boundary and decision register.
**Not approved:** retention durations, legal bases, legal-hold authority, financial-record treatment and processor/backup policies.
**Not implemented:** retention scheduler, erasure workflow, export expiry, backup reconciliation or provider deletion.
**Not verified:** production deployment sinks, backup/restore configuration and processor behaviour.
**Operational:** none of the above lifecycle capabilities.

The next gate is a human-reviewed decision on R-01 through R-10. Only after those decisions are approved should engineering translate the selected policies into schema constraints, domain contracts, tenant-scoped commands, background execution and end-to-end acceptance tests.

## 9. Non-destructive engineering increment (28 December 2026)

Added `apps/platform/src/domain/retention-review.mjs` with a pure retention-review evaluator and `retention-review.test.mjs` regression coverage.

The evaluator:
- Requires an explicitly supplied policy marked approved, with policy ID/version, scope, accountable approver, approval timestamp and evidence reference.
- Requires an exact record-class and purpose match; no implicit/default retention duration exists.
- Supports only explicit creation-time or purpose-end anchors and a supplied positive duration.
- Fails closed for active or unverified legal-hold states, restricted/unverified records, missing purpose-end timestamps, mismatched scope and policy approval that is not yet effective.
- Strictly validates explicit-timezone timestamps, calendar dates, clock values and UTC offsets.
- Returns only opaque tenant/record/policy references, the calculated review date and a candidate action.
- Marks due records as `review_required` and explicitly returns `destructiveActionAuthorised: false`.

This is deliberately **not** a retention scheduler, repository adapter, rights-request workflow, legal-hold service, erasure command or production authority boundary. The caller must authenticate the policy source and tenant-scoped record snapshot. The result can nominate a record for human review; it cannot authorise deletion or pseudonymisation. No database schema or migration was changed.

The regression suite covers approved/draft policy handling, policy scope mismatch, future approval, active/unverified legal holds, restrictions, missing purpose-end timestamps, not-yet-due and due calculations, creation-time anchoring, invalid durations/actions, strict timestamp parsing, UTC-offset boundary behaviour and non-disclosure of contact fields.

**Status:** Domain contract implemented; CI verification pending for the new branch head. Retention policy decisions R-01 through R-10 remain unapproved, and no destructive lifecycle capability is operational.
