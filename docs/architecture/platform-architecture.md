# COVERT PULSE Contractor Growth Platform
## Product and engineering architecture baseline

**Status:** Proposed engineering baseline; implementation must be verified against code and deployment evidence.
**Repository:** `fortisoma/covert-pulse`
**Platform branch:** `feat/contractor-growth-platform-v1`
**Product:** Opportunity Control System
**Initial market:** Independent and growing UK cleaning contractors.

## 1. Product boundary

The marketing website explains the proposition and converts interest. The platform is a separate authenticated application in the same business repository and must be independently deployable.

The first product is not a generic CRM. It is an operational opportunity-control system that makes the following journey reliable:

`Enquiry → Response → Survey (where needed) → Quotation → Follow-up → Outcome`

The initial release must support the complete journey for a real contractor team before advanced automation or AI is introduced.

### Initial operational capabilities

1. Enquiry capture and source attribution.
2. Assignment, ownership, status and next-action tracking.
3. Response activity and communication history.
4. Optional site survey and structured requirements.
5. Quotation records, value, issue date, expiry and decision state.
6. Follow-up tasks, due dates, reminders and completion.
7. Outcome recording: won, lost, deferred, disqualified or open; loss reasons are configurable.
8. Operational reporting with transparent definitions and date ranges.
9. Import/export and a reliable audit trail.

A workflow must never silently discard an enquiry. Every open opportunity must have an owner or an explicitly visible unassigned state, a current status and a next action or an explicit reason why none is required.

## 2. Two experiences, one governed product

### Contractor workspace

The contractor's authorised users manage their own enquiries, customers, surveys, quotations, tasks, communications, team assignments and performance.

### FORTISOMA operator workspace

FORTISOMA manages the service relationship, tenant provisioning, subscription/service status, support cases, integration health, platform configuration and cross-tenant operational health.

FORTISOMA's operational role does **not** imply unrestricted access to client business records. Default operator views should use service metadata and aggregated metrics. Access to client content requires a documented support purpose, appropriate contract authority, least privilege, time limitation and an audit record. Where practical, the client should approve support access.

### Internal FORTISOMA workspace

The platform may connect to the user's own authorised tools to reduce FORTISOMA's operating overhead: internal CRM, calendar, email, task/project management, analytics and financial reporting. This is a distinct internal tenant/workspace and must never be mixed with client tenant data.

## 3. Tenancy and identity

- Every business customer is a tenant with an immutable tenant identifier.
- Every business record belongs to exactly one tenant.
- Users have explicit tenant memberships and roles; a user may belong to more than one tenant only through explicit invitations.
- All reads and writes are tenant-scoped server-side. Client-supplied tenant IDs are never trusted as authorisation.
- Enforce tenant isolation in the application service layer and database policies (for PostgreSQL, use row-level security as defence in depth).
- Background jobs, exports, search indexes, file storage, caches, analytics and webhook processing must preserve tenant scope.
- Use deny-by-default authorisation and test cross-tenant access attempts.
- No shared default customer account, global client data view or implicit support impersonation.

Suggested initial roles: Tenant Owner, Administrator, Manager, Team Member, Read-only. Permissions are action-based and centrally enforced, not implemented as scattered UI conditionals.

## 4. Data domains

Initial domain model (names are conceptual until schema implementation):

- Tenant, User, Membership, Role, Invitation
- Contact, Organisation, Enquiry, EnquirySource
- Opportunity, Assignment, StageTransition
- Survey, SurveyResponse, ServiceRequirement
- Quote, QuoteLine, QuoteVersion, QuoteStatus
- Task, Reminder, Activity, Note
- Communication, CommunicationTemplate, CommunicationDelivery
- Outcome, LossReason
- IntegrationConnection, IntegrationGrant, WebhookSubscription, SyncCursor
- AuditEvent, SupportAccessGrant
- Subscription, Entitlement, UsageRecord

Use stable IDs, UTC timestamps, explicit currency (GBP for the initial market), decimal money values (never floating-point), soft deletion only where justified, and immutable audit events for security- and business-critical transitions. Retention and erasure policies must be designed before production data is accepted.

## 5. Integration architecture

Integrations are first-class platform capabilities, but each connection is separately authorised, scoped, revocable and observable.

### A. FORTISOMA internal integrations

Potential connections include PREMA LATTICE, GENSHI, MERIDIAN, ACQUIRA, PROMEQUANT and the operator's own approved email, calendar, CRM, task, analytics and finance tools.

Use these to provide internal operational visibility, task orchestration, approved reporting and service delivery efficiency. Integrations must call documented APIs or governed MCP tools through a controlled integration gateway. Do not couple the product to private internal implementation details.

### B. Contractor-owned integrations

Prioritise by validated customer demand. Candidate categories:
- Website forms and lead sources.
- Business email and calendar.
- Telephony/call tracking.
- Accounting and invoicing.
- Existing CRM and job-management systems.
- File storage and e-signature.

Do not promise a provider integration until its API, permissions, commercial terms and reliability have been verified.

### C. Integration controls

- OAuth 2.0 / provider-supported authorisation; no collection of user passwords.
- Store refresh/access tokens encrypted using a managed secrets/KMS approach; never expose secrets to browsers, logs or model prompts.
- Request minimum scopes and explain the purpose of each scope.
- Separate connection ownership: FORTISOMA internal connections are not client connections.
- Support disconnect, revocation, token expiry, reauthorisation and deletion of stored credentials.
- Webhook signatures, replay protection, idempotency keys, rate limits and bounded retries.
- Sync cursors and reconciliation to recover missed events.
- Record provider, tenant, scopes, consent/actor, timestamps, health and last successful sync.
- Prevent loops and duplicate records with provider IDs and idempotency.
- External side effects (sending email, changing calendars, creating invoices, messaging prospects) require an explicit tenant policy and an approval level. Default to draft/preview and human confirmation until the customer opts into a clearly described automation.
- Never use client content to train shared models. Any AI processing must be purpose-limited, disclosed, access-controlled and governed by the relevant data-processing terms.

## 6. AI and automation boundaries

AI may assist with classification, extraction, suggested replies, quote follow-up recommendations, summaries and bottleneck analysis. It must not silently make consequential commercial decisions or send messages by default.

Every AI-assisted action must carry provenance: source records, model/tool, timestamp, confidence or uncertainty where relevant, and whether a human approved or edited the result. A user must be able to inspect and correct extracted data. Deterministic rules should handle deadlines, permissions, money, status transitions and workflow invariants.

GENSHI/PREMA integration is an orchestration capability, not a bypass around tenant authorisation. Every tool call must be made in the acting tenant's security context with a narrowly scoped capability.

## 7. Security, privacy and resilience

Production gates include:
- Threat model covering tenant escape, account takeover, insecure direct object references, OAuth compromise, webhook forgery, prompt injection, data exfiltration, privilege escalation and support access abuse.
- Secure session lifecycle, MFA support for privileged roles, CSRF protection where applicable, secure cookies, rate limiting and abuse controls.
- Encryption in transit and at rest; secrets managed outside source control.
- Input validation at trust boundaries and output encoding.
- Structured logs with sensitive fields redacted; security audit events are tamper-resistant.
- Tested backup, restore, disaster recovery and incident response procedures.
- Data minimisation, retention schedules, export and deletion workflows, and UK GDPR / Data Protection Act review before launch.
- Accessibility, responsive design and clear error/recovery states.
- Dependency, static analysis, secret scanning and vulnerability checks.

## 8. Architecture shape

Keep the marketing website and platform application separate within the repository and independently deployable. Prefer a modular monolith for the first release over premature microservices.

Proposed logical components:
- `apps/website`: public marketing experience (existing Vite app).
- `apps/platform`: authenticated contractor and operator application.
- `packages/domain`: domain types and business invariants.
- `packages/contracts`: API/event contracts and schemas.
- `packages/ui`: reusable product UI primitives, not brand homogenisation.
- `packages/integrations`: provider adapters and integration gateway contracts.
- `packages/config`: shared safe configuration.
- `docs/`: architecture decisions, threat model, operations and product specifications.

The platform shell now uses Next.js 16.4.6 and React 19.3.1, matching the current PREMA engineering branch. PostgreSQL 16 is the initial database target, with a tenant-scoped schema and repository adapter implemented. These are the current application implementation choices, not a blanket FORTISOMA technology mandate. Production identity/session provider, hosting configuration, database provisioning/operations, secrets and integration gateway remain subject to explicit ADRs and verification. Avoid adding provider-specific dependencies before a concrete need is established.

## 9. Delivery sequence and release gates

### Gate 0 — Discovery and foundation
- Inventory existing website code, deployment, CI and repository history.
- Approve application boundary, stack, hosting, identity, database and secrets approach.
- Write ADRs, threat model, data map and integration permission matrix.
- Establish monorepo tooling without breaking the website.

### Gate 1 — Secure operational vertical slice
- Tenant provisioning and invitations.
- Sign-in, session lifecycle and role-based permissions.
- Create, view, update and assign an enquiry.
- Record response/activity and next action.
- Move opportunity through the lifecycle and record an outcome.
- Tenant-isolation, audit and end-to-end tests.

### Gate 2 — Quotes and follow-up
- Survey and quotation records.
- Follow-up task scheduling and reminders.
- Templates and draft communications.
- Human-approved sending only after provider integration is verified.

### Gate 3 — Intelligence and operator efficiency
- Contractor reporting and operational insights.
- FORTISOMA operator workspace with privacy-preserving cross-tenant health.
- Internal FORTISOMA tool connections in a separate internal workspace.
- Approved customer integrations.

### Gate 4 — Production readiness
- Independent security review and penetration testing.
- Accessibility and browser/device review.
- Backup/restore and incident exercises.
- Privacy/legal/contract review, support processes and service boundaries.
- Real customer pilot, measured outcomes and rollback plan.

No gate is passed by documentation alone. Status vocabulary: Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.

## 10. Definition of done

A capability is done only when:
1. A real user can complete the end-to-end task.
2. Authorisation is enforced server-side and tenant isolation is tested.
3. Errors, retries, empty states and recovery are designed.
4. Audit and observability are present where required.
5. Automated tests cover normal, boundary, failure and abuse cases.
6. Accessibility and responsive behaviour are checked.
7. Documentation, support and data-retention implications are addressed.
8. CI and deployment evidence are green and reproducible.

“Perfect” is not a credible engineering status. The target is a dependable, secure, maintainable product that is continuously verified against explicit acceptance criteria.


## 11. Deep Moat Engineering integration

The platform's proposed Deep Moat Engineering capability is specified in `docs/architecture/deep-moat-engineering-platform-architecture.md`. It turns defensibility into a governed design and evidence discipline rather than a marketing assertion.

Significant capabilities, products, services, architecture changes and operational mechanisms should carry a moat assessment or an approved rationale for why no credible moat opportunity applies. The assessment records customer value, mechanism, moat domains, dependencies, owner, investment, replication/substitution analysis, risks, economic measures, verification evidence and next action.

The twenty-domain taxonomy and ten-stage lifecycle follow the FORTISOMA doctrine. Lifecycle stage is separate from the nine-level evidence maturity scale. Maturity cannot advance merely because a document, prototype or deployment exists; commercial validation, defensibility and compounding require distinct evidence and review.

The initial COVERT PULSE hypotheses focus on enquiry-to-outcome reliability, contractor-specific operational context, follow-up execution, evidence-backed performance intelligence, reusable contractor operating methods and trustworthy integrations. These are hypotheses for validation, not claims of proven advantage. The platform must not prioritise speculative moat administration over reliable customer delivery, acquisition, cash flow and service quality.

All moat records and evidence must respect the existing tenant and internal-workspace boundaries. A tenant's business records are not automatically a FORTISOMA asset or a shared dataset. Cross-tenant analysis requires separately approved purpose, authority, privacy review and appropriate aggregation. The design explicitly rejects artificial lock-in, coercive dependency, unnecessary complexity, unsupported moat claims and inaccessible customer data.

A domain-validation contract and repository-agnostic portfolio service now exist in `apps/platform/src/domain/moat-assessments.mjs` and `apps/platform/src/domain/moat-portfolio.mjs`. The service covers tenant-scoped create/list/read, optimistic edits, lifecycle event history, no-opportunity rationale and pending maturity proposals. The in-memory tests exercise the repository contract only. There is no production repository adapter, moat-specific database persistence/RLS, authenticated route, reviewer approval or evidence-source verification. It does not authorise production data processing or deployment.
