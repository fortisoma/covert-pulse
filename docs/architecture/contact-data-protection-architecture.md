# COVERT PULSE — contact-data protection architecture

**Status:** Proposed engineering assessment; not approved for implementation or production processing.
**Date:** 28 December 2026
**Scope:** Enquiry/contact data and its secondary copies across the COVERT PULSE platform.
**Related boundary:** MERIDIAN receives approved commercial event data and opaque references, not direct contact details.

## 1. Executive finding

The current platform stores identifiable prospect/customer information directly in the `enquiries` row. Earlier versions also copied contact and commercial reference values into append-only activity summaries; those specific copies have since been removed and regression-tested. Primary records and other secondary sinks still require protection.

The current repository evidence does not establish an implemented end-to-end control set for encryption/key custody, field-level access, retention, erasure, export, consent/legal-basis recording, or personal-data access auditing. The platform architecture describes several of these as production gates; that is not evidence that they are implemented.

No real customer or prospect data should be processed until the relevant controls and deployment boundary are independently verified.

## 2. Evidence-based data inventory

| Location | Current data / behaviour | Protection concern |
|---|---|---|
| `enquiries` | `contact_name`, `business_name`, `email`, `phone`, `summary`; source and workflow fields | Direct identifiers and unrestricted free text are stored in the operational record. |
| Enquiry creation service | Validates and writes contact fields; activity summary is the fixed label `Enquiry created` | The earlier contact-name duplication has been removed and regression-tested. |
| `enquiry_activities` | Free-text `summary` and JSONB `metadata`; append-only | Secondary copy can retain personal data indefinitely; JSON metadata is an additional leakage surface. |
| `audit_events` | JSONB `metadata` | Future callers could put personal data into an immutable audit record unless schema/service contracts prohibit it. |
| Follow-up tasks | Free-text title and description remain on task records; activity summaries use fixed labels | Free text can still contain personal data in the primary task record; activity summaries no longer copy the title/description. |
| Quote / invoice domains | Enquiry-linked commercial records, references and descriptions remain on primary records | References are no longer copied into activity/audit metadata; free-text descriptions still require purpose and content controls. |
| Application / integration boundary | No verified production customer route, live integration, or configured production database is established by the reviewed evidence | Logs, traces, exports, backups, caches, analytics, email/calendar connectors and support workflows remain unverified destinations. |

### Exact source observations

- Migration `001_initial_tenant_schema.sql` defines direct contact fields on `enquiries`.
- Migration `002_follow_up_tasks_and_activity.sql` defines free-text activity summaries and JSONB metadata.
- Earlier versions of `src/domain/enquiries.mjs` built an activity summary containing `contactName`; the current branch uses the fixed label `Enquiry created`.
- `src/infrastructure/postgres-repository.mjs` maps enquiry contact fields back into application records.
- `docs/architecture/platform-architecture.md` says retention and erasure must be designed before production data is accepted and lists encryption, redacted logs, export/deletion and UK GDPR review as production gates.

## 3. Required data-flow boundary

The intended flow must be:

1. A contractor-authorised user or approved intake connector submits contact details to a protected COVERT PULSE endpoint.
2. The endpoint authenticates the actor, resolves active tenant membership and validates the stated purpose and applicable notice/consent state.
3. COVERT PULSE stores contact details only in its approved tenant-scoped contact-data boundary.
4. Operational workflow records refer to the contact through a stable opaque `contactRef`; timeline and audit records contain event facts, not copied contact values.
5. A narrowly scoped server-side operation resolves contact data only for a purpose-authorised user/action.
6. MERIDIAN receives only its approved commercial event envelope and opaque references such as `leadRef`, `accountRef`, `contactRef` and `sourceRef`. It must not receive names, email addresses, phone numbers, raw enquiry summaries, credentials or unrestricted notes.
7. Export, deletion, retention expiry, support access and downstream propagation are governed and auditable.

This is a target boundary, not a description of current operational behaviour.

## 4. Proposed ownership boundary — decision required

The following is a candidate architecture for review, not an approved ownership decision:

- **COVERT PULSE:** owns the contractor-facing contact and enquiry experience, business purpose, domain lifecycle, user-facing access rules and product-specific retention requirements.
- **PREMA LATTICE:** should provide shared, approved primitives/contracts for tenant identity, authenticated database context, key-management integration, privacy/retention enforcement and security audit where those capabilities are formally approved and operational.
- **MERIDIAN:** owns commercial workflow/event semantics and receives only minimised opaque references and approved event fields. It is not the contact-data system of record.
- **ACQUIRA:** may consume approved acquisition outcomes/attribution, not an unrestricted prospect-contact export.
- **GENSHI / agents:** may propose or execute only explicitly authorised, purpose-bound operations through the same tenant and access controls; model context is not an alternate data store or authority path.

Do not create a second COVERT PULSE-specific identity, tenant-session, key-management or audit platform where an approved PREMA contract already exists. Conversely, do not assume an unmerged PREMA proposal is an available production service. At the time of this review, the referenced PREMA authenticated database-session work remains a draft dependency, not an operational guarantee.

## 5. Proposed controls before implementation

### 5.1 Data classification and minimisation
- Define field-level classification, purpose, lawful basis, notice/consent evidence where applicable, source, owner and retention class.
- Separate direct identifiers/contact channels from workflow state and commercial metrics.
- Remove free-text fields from the contact-data path where a controlled value or structured field is sufficient.
- Establish explicit rules for what may appear in activity summaries, audit metadata, error messages, analytics and model/tool context.

### 5.2 Storage and access
- Decide whether direct contact fields live in a dedicated contact-data table/schema or an approved shared privacy service; document why.
- Enforce tenant isolation at both application and database layers using an independently authenticated database identity/context contract. Transaction-local custom GUCs alone must not be represented as authenticated database identity.
- Use least-privilege runtime roles and narrowly scoped contact-read capabilities. Separate migrations, runtime access and key administration.
- Specify encryption in transit and at rest, field-level protection where justified, key custody, rotation, recovery and emergency revocation. Do not place keys in source control, logs, browser code or model prompts.
- Prevent broad list/reporting endpoints from returning direct identifiers by default.

### 5.3 Secondary copies and observability
- Activity and audit records should contain event type, opaque record reference, actor reference, timestamp and controlled metadata only.
- Keep activity and audit summaries on fixed, non-identifying labels; regression tests now cover enquiry, follow-up, quotation and invoice activity-copy minimisation.
- Prohibit contact details and raw message bodies in routine application logs, traces, metrics, exception payloads and model/tool traces.
- Inventory and govern exports, generated files, backups, replicas, caches, search indexes, notifications and connected providers.

### 5.4 Lifecycle and individual rights
- Define retention periods by data category and purpose, including inactive leads, unsuccessful enquiries, attachments, activity history, audit evidence, exports and backups.
- Define access, correction, export, restriction, objection and erasure workflows as applicable; identify lawful exceptions and the treatment of append-only audit records.
- Deletion must propagate to derived copies and connected processors where required; backup expiry and restore behaviour must be specified.
- Consent withdrawal or other purpose changes must prevent future processing that is no longer authorised and trigger the defined downstream workflow.

### 5.5 Operational governance
- Record and review access to direct contact data, privileged support access and bulk exports.
- Define incident response, breach assessment/escalation, key compromise response, restore testing and supplier/processor responsibilities.
- Complete a documented UK GDPR / Data Protection Act assessment with qualified review before live processing; this engineering note is not legal advice or a compliance certification.

## 6. Acceptance evidence required

The architecture is not ready for production until evidence demonstrates all of the following:

1. Field/data-flow inventory covers primary records and every secondary copy.
2. Tenant A cannot read, search, export, infer or mutate Tenant B contact data through any route, job, report, integration or support path.
3. Unauthenticated, wrong-tenant, wrong-role, revoked-membership and revoked-session requests fail closed.
4. Direct contact values do not appear in activity summaries, audit metadata, routine logs, traces, metrics, analytics or model/tool context.
5. Only explicitly authorised operations can resolve contact details; reporting and MERIDIAN projections use opaque references.
6. Encryption, key separation, rotation, revocation and recovery are verified against the approved design.
7. Retention, export, correction and deletion tests cover primary and derived copies, including backup/restore implications.
8. Consent/notice/purpose evidence and withdrawal handling are tested for each intake channel.
9. Support access and bulk export are scoped, time-limited where appropriate, approved and audited.
10. Independent security and privacy review signs off the deployment configuration and operational procedures.

## 7. Immediate engineering disposition

- Keep the platform unauthenticated and do not enable customer-data routes or production database access.
- Do not activate the speculative MERIDIAN dispatch seam.
- Treat the historical activity-summary duplication as corrected; retain the broader secondary-copy and primary-record protection gates before customer-data use.
- Do not implement a contact vault, encryption migration, key system or retention job until the ownership and PREMA dependency decisions are approved.
- Next bounded step: complete a repository-wide source-to-sink inventory (routes, repository methods, reports, exports, logs and integration adapters), then propose the smallest safe migration and acceptance-test plan for review.

**Decision status:** Proposed. No production authority granted.

## 8. Repository source-to-sink findings (28 December 2026)

This section records the bounded repository review completed after the initial inventory. Paths refer to the platform branch at the time of review.

| Source | Sink / copy | Finding |
|---|---|---|
| `src/domain/enquiries.mjs` | `enquiries` through repository transaction | Contact name, business name, email, phone and free-text summary are accepted and persisted. |
| `src/infrastructure/postgres-repository.mjs` | Enquiry reads and returned domain objects | `mapEnquiry`, `getEnquiry` and `listEnquiries` return the direct contact fields to their caller. Caller/route access therefore needs a separate explicit field-authorisation contract. |
| `src/domain/enquiries.mjs` | `enquiry_activities.summary` | Previously copied `contactName` into the activity summary. Corrected in commit `bb117f5` to the fixed string `Enquiry created`; regression assertion added in commit `2ac02c5`. |
| `src/domain/enquiries.mjs` | `audit_events.metadata` | Current enquiry-created audit payload contains only the status; no direct contact values are passed by this service. The JSONB schema remains permissive, so this is not a global guarantee. |
| `src/domain/follow-ups.mjs` | `follow_up_tasks.title/description`, activity summary | Free text remains on the task record; activity summaries now use fixed labels and regression tests confirm title/description are not copied. No PII filtering or field-purpose enforcement is established for the primary task fields. |
| `src/domain/quotes.mjs` | `quotes.description`, activity/audit metadata | Free-text quote description remains on the quote record; activity summaries and metadata no longer copy the quote reference. |
| `src/domain/invoices.mjs` | `invoices.description`, activity/audit metadata | Free-text invoice description remains on the invoice record; activity summaries and metadata no longer copy the invoice reference. |
| `src/domain/invoices.mjs` | `invoice_payments.reference/payment_method` and payment activity | Optional reference and method values remain on payment records; activity summaries and metadata no longer copy the payment reference. These primary fields still need explicit rules against entering personal or payment-account data. |
| `src/domain/commercial-reporting.mjs` | Reporting response | Returns aggregate counts and monetary totals; no direct contact fields are selected by the reporting domain contract. |
| `src/domain/meridian-lead-created-projection.mjs` | Candidate MERIDIAN event projection | Explicit allowlist excludes names, email, phone and free-text enquiry summary; projection remains local and is not a verified live dispatch path. |

### Route and infrastructure scope

The current `apps/platform/app/api` tree contains only the non-sensitive health route. The reviewed repository does not yet expose production enquiry, contact, quote, invoice, export or integration API routes. This reduces current externally reachable exposure but does not make the underlying data model production-ready.

The platform has a PostgreSQL repository adapter and tenant-scoped transaction boundary. Its current database context uses transaction-local `app.tenant_id` and `app.user_id` settings. As recorded above, these settings alone are not an authenticated database identity boundary. The PREMA authenticated database-session work remains an unmerged dependency and must not be assumed operational.

This bounded review did not establish deployed logging configuration, production database grants, backup/restore paths, external provider retention, or runtime observability sinks. Those remain unverified, not implicitly safe.

### Immediate code correction

The contact-name duplication into the activity timeline has been removed. The activity now records only `Enquiry created`; the domain test asserts that the contact name is absent. The source and regression test are committed on the PR branch, and the exact source/test head `457259d` passed both push and pull-request workflows.

## 9. Follow-up source-to-sink corrections and CI evidence (28 December 2026)

This section supersedes the follow-up, quotation and invoice activity-copy findings in section 8 where they describe the pre-correction behaviour.

| Source | Primary record | Activity / audit sink after correction | Evidence |
|---|---|---|---|
| `src/domain/follow-ups.mjs` | Task title and description remain on the task record. | Create, complete and cancel summaries are fixed labels. Activity/audit metadata uses task/enquiry/actor references, due time and version; it does not copy the free-text title or description. | Regression test uses a synthetic phone-number-bearing title and asserts the title/description remain on the task but are absent from activity and audit records. |
| `src/domain/quotes.mjs` | Quote reference and description remain on the quote record. | Create, issue, decision, withdrawal and expiry summaries are fixed labels. The quote reference is no longer copied into activity or audit metadata. | Regression test uses a synthetic reference resembling private customer data and checks it is absent from activity/audit after create, issue and decision. |
| `src/domain/invoices.mjs` | Invoice reference and payment reference remain on their respective invoice/payment records. | Create, issue, receipt and refund summaries are fixed labels. Invoice/payment references are not copied into activity summaries or metadata. | Regression test uses synthetic invoice and bank-reference values and checks they are absent from activity/audit after create, issue and receipt. |

### Verification

The exact branch head `457259dc2b6c817dd9270ed54ee185955c7a3b4d` passed both GitHub Actions workflows:

- Push run [#1904](https://github.com/fortisoma/covert-pulse/actions/runs/52387455255): `build-and-test` and `postgres-tenant-isolation` completed successfully.
- Pull-request run [#1905](https://github.com/fortisoma/covert-pulse/actions/runs/52387465220): the same two jobs completed successfully.
- The build/test job passed dependency audits, website and platform builds, typecheck, lint, platform domain/repository tests and browser checks.
- The PostgreSQL job passed its tenant-isolation and append-only audit checks. Several additional steps are explicitly diagnostic or disposable-role prototypes; they are not production security verification.

### Remaining boundary

These corrections reduce secondary-copy exposure; they do not establish a complete contact-data protection system. Direct identifiers and free text remain in primary enquiry/task/quote/invoice records. The repository still has no production contact-data routes, verified production authentication/session service, approved authenticated database identity boundary, deployed logging/trace inventory, retention/erasure workflow, export controls, backup/restore evidence or provider-retention evidence. Those remain unverified and production processing remains blocked.

The current state is therefore: **activity-copy minimisation implemented and CI-verified; end-to-end contact-data protection not yet implemented, approved or operational.**

## 10. Logging, export and retention review (28 December 2026)

A targeted source review covered the platform route tree, request-handler composition, commercial reporting, domain services, PostgreSQL repository and database migrations at the reviewed branch head.

### 10.1 Logging and tracing

**Observed**
- No application logger, structured logging adapter, telemetry SDK, tracing integration or production log-sink configuration is present in the reviewed platform source/package configuration.
- `createAuthenticatedRouteHandler` deliberately returns generic errors for unexpected authentication and route-handler failures. Its regression tests verify that a synthetic database connection detail is not returned to the client.
- The commercial reporting route maps unexpected failures to a generic `REPORTING_UNAVAILABLE` response; its regression test verifies that synthetic database error text is not returned.
- The health route exposes only application status and is marked `Cache-Control: no-store`.

**Interpretation**
- Generic client error responses are a useful implemented control, not proof that logs/traces are safe. The current application has no verified central logging or tracing path to assess.
- Runtime hosting, platform-provider logs, reverse-proxy/access logs, database logs, crash reports and CI workflow logs are separate sinks and were not verified by this repository review.
- No production log-redaction policy or retention configuration has been demonstrated.

**Gate**
Before enabling customer data, choose and inventory the actual runtime observability sinks. Define an allowlisted event schema; prohibit request bodies, contact fields, free-text summaries, session tokens, credentials and raw provider payloads by default. Add automated tests for redaction at every configured sink and define access/retention/deletion ownership.

### 10.2 Exports and downloads

**Observed**
- The current Next.js `app/api` tree contains only `GET /api/health`.
- The commercial reporting route is a dependency-injected handler factory and is not mounted as a Next.js route in the current tree. Its domain service returns aggregate counts and monetary totals, not contact rows.
- No customer contact export, CSV generation, download endpoint, bulk export job, or `Content-Disposition` response implementation was found in the reviewed platform route/domain/infrastructure source.
- The PostgreSQL repository does return direct contact fields from enquiry read/list operations to its caller. Those are internal repository capabilities, not evidence of a customer-facing export route.

**Interpretation**
- There is no implemented export workflow to approve or test yet. The absence of a route is not an export-control guarantee for future routes, administrative database access or provider-side exports.

**Gate**
Do not add export functionality until its purpose, permitted fields, role/capability, tenant scope, requester confirmation, audit event, delivery channel, expiry, download access, revocation and downstream retention are specified. Default to aggregate/minimised data; require a separate, explicitly authorised operation for direct identifiers.

### 10.3 Retention, erasure and backups

**Observed**
- The reviewed domain services and migrations do not implement a retention scheduler, data-expiry policy, subject-erasure workflow, export-expiry process, backup lifecycle or restore-time deletion reconciliation.
- Audit events and invoice payment entries are intentionally append-only in the current database design. This is a useful integrity property, but it creates a deliberate policy decision for erasure requests, legal holds, correction records and retention expiry.
- Primary enquiry, task, quote, invoice and payment records have no demonstrated end-to-end retention classification or deletion propagation contract.
- No production backup configuration, backup encryption/key custody, restore procedure or backup expiry evidence is present in this repository review.

**Interpretation**
- Retention and erasure are **not implemented or verified**. Append-only audit/payment design must not be interpreted as permission to retain personal data indefinitely.
- A deletion from a primary table, if later introduced, would not by itself address audit records, derived exports, logs, replicas, backups or external processors.

**Gate**
Define retention classes and deadlines per data category and purpose, with a documented lawful-exception model for immutable financial/audit evidence. Specify pseudonymisation or reference severance where full record deletion is not appropriate. Define backup expiry and restore reconciliation so erased or restricted records are not silently reintroduced. Test the complete lifecycle against synthetic subject records before production.

### 10.4 Review outcome and next implementation boundary

| Area | Current status | Production conclusion |
|---|---|---|
| Generic client error responses | Implemented and covered by unit tests | Useful control; not a logging-redaction guarantee |
| Production logging/tracing | No application sink/configuration verified | Unverified; must be inventoried before launch |
| Customer-data export | No route/workflow found | Not implemented; keep unavailable |
| Aggregate reporting | Domain contract implemented; route factory not mounted | Aggregate-only contract; not an operational endpoint |
| Retention/erasure | No lifecycle implementation found | Not implemented; production gate |
| Backups/restore | No deployment evidence in repository | Unverified; production gate |

The next implementation should not invent a logger, export provider, deletion policy or backup system before their owners and operational dependencies are selected. The retention/data-lifecycle decision record is now drafted at [`contact-data-retention-decision-record.md`](./contact-data-retention-decision-record.md). It defines the policy decisions and acceptance evidence still requiring human approval; it does not select retention periods or authorise implementation. Until then, the platform must remain without production contact-data routes or real customer-data processing.

**Review status:** Repository source review completed for the above paths. Deployment/provider sinks remain outside the available repository evidence. No production readiness or legal compliance claim is made.
