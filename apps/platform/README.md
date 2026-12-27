# COVERT PULSE Contractor Growth Platform

This repository contains two independently deployable experiences:

- The public COVERT PULSE marketing website remains the existing Vite application at the repository root.
- `apps/platform` contains the Opportunity Control product, developed independently from the marketing runtime.

## Product journey

Enquiry → Response → Survey (where needed) → Quotation → Follow-up → Outcome.

## Implemented domain foundation

The platform has an independently buildable Next.js 16.4.6 application using the current PREMA engineering runtime baseline (React 19.3.1), with its own app shell and non-sensitive `/api/health` endpoint. The first business capability is a framework-independent enquiry domain service in `src/domain/enquiries.mjs`. It currently provides:

- Tenant-scoped create, list and read operations through a tenant-bound repository transaction.
- Role-gated read and write operations.
- Validated contact details and required contact method.
- A constrained enquiry status lifecycle.
- Optimistic concurrency through record versions.
- Audit events for creation and status transitions.
- Tenant-scoped follow-up tasks with an assignee, due date, pending/completed state and optimistic completion.
- An enquiry-linked activity timeline with actor identity, event timestamp and structured metadata.
- Atomic task, activity and audit writes inside the same tenant transaction; activity history is append-only.
- PostgreSQL migrations add forced RLS and tenant-consistent foreign keys for tasks and activities, then add issuer-scoped identity mapping and a read-only pre-authentication membership lookup. CI applies all three migrations and tests cross-tenant, mismatched-identity and revoked-membership access.
- A PostgreSQL repository adapter that sets transaction-local tenant/user context, rechecks active membership and database-authoritative role, and commits or rolls back atomically.
- A PostgreSQL membership-directory adapter that calls a narrowly scoped pre-authentication lookup function with parameterised issuer, subject and tenant values.
- A provider-neutral tenant-principal resolver that maps verified issuer/subject claims to internal identity and active membership.
- A server request-boundary factory that composes the verified-session adapter, membership directory and tenant-principal resolver. It reads only an opaque `__Host-cp_session` cookie, treats `x-cp-workspace-id` as an untrusted selection hint, and rejects cross-origin state-changing requests.
- A framework-compatible authenticated route-handler composer. It requires a principal created by the trusted resolver, does not invoke route logic after failed authentication, sanitises authentication and internal errors, and marks responses non-cacheable. It is an integration seam; no customer route has adopted it yet.
- A verified PostgreSQL runtime factory that validates the database URL, creates a bounded application pool, checks the connected role against the least-privilege contract before returning it, and closes the pool on failed verification. It does not provision roles or grants.
- A PostgreSQL runtime-role guard that checks the connected role is login-enabled, non-superuser, `NOBYPASSRLS`, cannot create databases/roles or replicate, has no inherited role memberships, is not an owner of protected tables, has schema USAGE but not CREATE, and has EXECUTE on the restricted identity lookup function. It compares effective table privileges against an explicit allowlist: read-only access to identity/membership/tenant metadata; SELECT/INSERT/UPDATE for enquiries and follow-up tasks; SELECT/INSERT for enquiry activities; INSERT only for audit events; and no DELETE, TRUNCATE, REFERENCES or TRIGGER privileges. This is a guard against the declared privilege contract, not a substitute for independent review of the database role, ownership, default privileges, extension functions or deployment configuration.
- A PostgreSQL schema with forced row-level security for tenant, identity, membership, enquiry and audit records.
- A framework-independent Deep Moat Engineering domain contract in `src/domain/moat-assessments.mjs` that validates the twenty-domain taxonomy, ten lifecycle stages, ten replication tests, assessment fields and evidence references.
- A tenant-scoped Moat Portfolio domain service in `src/domain/moat-portfolio.mjs` that supports create/list/read, optimistic-concurrency edits, one-stage lifecycle advancement with validated event history, explicit no-opportunity rationale records and maturity proposals held in `pending_review`. Tenant scope, actor identity and explicit actor type are taken from the server-supplied principal; the repository must enforce the same scope inside its transaction. The service fails closed unless `actorType` is explicitly `human`, preventing agent/service principals from using human portfolio operations or reviewer authority.
- Independent reviewer operations can approve or reject maturity and no-opportunity proposals. Maturity approval promotes exactly one level only when the assessment version remains current. Review calls require caller-supplied stable decision IDs; an exact retry returns the original decision without appending a second review event, while reusing the ID for altered decision content is rejected. This is an in-process service contract only: durable uniqueness, cross-instance idempotency and uncertain-commit recovery require a future persistent repository. No production repository adapter or authenticated route exists.
- `src/domain/moat-verification.mjs` validates evidence-verification result envelopes and metric-observation envelopes, including supported units, period consistency and percentage arithmetic. `src/domain/moat-calculations.mjs` adds deterministic calculations over adapter-normalised facts (count, sum, average, percentage, ratio, minimum and maximum), with version matching, eligibility handling, duplicate-input rejection and unit/denominator checks. `src/domain/moat-reconciliation.mjs` compares independent source observations only under an explicit policy defining expected source systems, freshness, absolute/relative tolerances and policy version; it distinguishes reconciled, partial and conflicting sets, rejects duplicate/unexpected/ambiguous sources and mismatched metric periods/versions/units, and does not average source values. `src/infrastructure/governed-evidence-verifier.mjs` adds a server-composed verification boundary: it accepts only a principal carrying the tenant resolver's in-process verification marker, selects adapters from a server-controlled registry, checks returned tenant scope, hashes bounded bytes actually retrieved by the adapter, and requires a separate trusted governance-policy preflight before retrieval plus a post-retrieval decision incorporating source metadata for rights, purpose and retention. It returns verified/rejected/unavailable envelopes; it does not persist evidence or provide a live source connector. Source adapters, governance policy, audit persistence, source-level metric population/exclusion enforcement and causal attribution remain to be integrated and independently reviewed. `src/domain/moat-source-coverage.mjs` validates source-native coverage manifests and their independently verified envelopes: exact tenant/source/metric/calculation-version/period scope, snapshot ID, extraction and selection versions, manifest digest bound to a governed evidence reference, pagination completion, record counts, unique record IDs, explicit eligibility, a complete inclusion/reasoned-exclusion ledger and a per-record reference to the governed export evidence. `src/infrastructure/governed-metric-measurement-service.mjs` composes trusted metric, calculation and reconciliation-policy registries with expected-source adapters, a mandatory source-access-policy preflight before fact retrieval plus a postflight decision over returned source metadata, tenant-scoped fact retrieval, independently verified source coverage manifests, governed evidence byte verification, deterministic calculation and cross-source reconciliation. It rejects source tenant/metric/version/period/source/purpose mismatches, reports missing/offline sources and incomplete/unverified evidence as partial or unavailable, and does not accept caller-supplied registries or verification envelopes. A source-native coverage verifier is mandatory and must independently authenticate the source export/snapshot, authoritative count and pagination completion; a plain adapter completeness flag is insufficient. The code validates its exact-scope verification envelope but does not implement a vendor-specific signature/API verifier. Population semantics and selection rules still require independent validation. Source-access and coverage-verification policies are injected but not configured for production. There are no production source connectors, persistent measurement/evidence/audit records, authenticated routes or live customer-data processing.
- Automated tests cover tenant-scoped repository behaviour, role gates, explicit human-actor restrictions, stale writes, lifecycle/maturity separation, independent reviews, stable review retries, no-opportunity records, evidence references, metric validation/calculation/reconciliation, tenant-scoped evidence byte verification with governance-policy gates, the governed metric-measurement composition pipeline (including source-scope failures, unavailable sources, partial population and unverified evidence), source coverage manifest/ledger validation and fail-closed coverage verification, alongside the existing platform security and enquiry tests.

## Important implementation boundary

This is an engineering foundation, **not yet an authenticated or deployable customer application**. No production identity provider, verified-session implementation, login/session issuance flow, session store, production database, authenticated business route, customer workspace, or live external integration is configured.

The request-boundary factory is provider-neutral and dependency-injected. The eventual session verifier must validate signature or opaque-session state, issuer, audience, expiry and revocation before returning claims. The browser cannot supply identity, user ID or role. A browser-selected tenant is only a membership lookup hint; the active membership directory supplies the internal user, tenant and role. The PostgreSQL repository independently rechecks active membership, tenant status and database-authoritative role inside every tenant transaction.

State-changing requests require an exact match to the configured canonical application Origin; a present Fetch Metadata header must identify a same-origin request. The session cookie is read as an opaque server-side credential. Cookie issuance and its secure attributes must be implemented by the eventual identity/session adapter; this increment does not create or issue sessions.

The verified PostgreSQL runtime factory is the intended entry point for application database access. It must receive the dedicated runtime database URL, not a migration, table-owner or identity-lookup-owner credential. It verifies the connected role before handing the pool to the caller, and closes the pool if verification fails. It does not run migrations, create roles, or change grants. Deployment must provision a dedicated non-superuser `NOBYPASSRLS` application role, grant only the required table operations under forced RLS and EXECUTE on the restricted identity lookup function, and verify the guard using that exact role. The identity lookup function owner remains separate and must never be used as the application connection identity.

Task assignment is deliberately limited to the active member creating the task until a permission-aware tenant membership directory and assignee-selection flow exist. The CI workflow runs migrations and tenant-isolation checks against a disposable PostgreSQL 16 service. No production database is provisioned or connected, and no customer data may be accepted.

## Engineering principles

- Tenant isolation is enforced server-side and in the data layer.
- FORTISOMA internal workspace and customer tenants remain separate.
- Integrations are opt-in, least-privilege, revocable and auditable.
- External communications default to draft and human approval.
- No AI agent can bypass tenant permissions or approval policy.
- A capability is operational only after reproducible tests and deployment verification.

## Run the application shell and checks

From this directory:

```bash
npm install
npm run dev
npm test
npm run typecheck
npm run lint
npm run build
```

The app shell intentionally states that customer access is disabled. The health endpoint reports application availability only; it exposes no tenant or customer data.

## Provider-neutral identity boundary

`src/infrastructure/tenant-principal.mjs` defines the trust contract between a provider-specific verified-session adapter and the internal tenant principal. It does not implement login, OAuth, magic links or a session store.

`src/infrastructure/authenticated-request-boundary.mjs` composes that resolver with the PostgreSQL membership directory. It does not accept a browser-created principal, identity claim, user ID or role. The selected tenant header is never authority; PostgreSQL must confirm active membership for the verified issuer/subject pair. State-changing methods require the configured exact Origin and reject cross-site Fetch Metadata.

`src/infrastructure/authenticated-route-handler.mjs` composes that boundary with an individual Next.js/Web Request route handler. A future route must explicitly wrap its handler with this composer; adding the module does not automatically protect routes. It accepts only a principal carrying the resolver's in-process verification marker and returns no-store responses with generic internal errors.

`src/infrastructure/postgres-runtime.mjs` creates the application PostgreSQL pool and verifies the actual connected database role before exposing it. It closes the pool on any verification failure. It does not run migrations or provision permissions.

`assertPostgresRuntimeRole` is a fail-closed deployment/readiness check, not a provisioning script. It verifies that the connected runtime identity is login-enabled, non-superuser, `NOBYPASSRLS`, not a member of the identity lookup function owner, not an owner of protected tables, and can execute the restricted lookup function.

These modules and their unit tests establish contracts and integration seams, not a complete end-to-end authentication implementation. Provider selection, session verification and issuance, runtime role provisioning/grants, actual protected route adoption, database provisioning and end-to-end security review remain required. No customer data may be accepted on this basis alone.

## Proposed Engineered Personalisation & Care (EPC)

The EPC architecture is intended to govern context-aware experiences and demonstrable customer care. It distinguishes contractor client organisations, platform users and contractors' end-customer contacts; defines purpose-bound context and explicit preferences; and specifies care commitments, support/resolution workflows, customer controls, privacy safeguards and measurable service outcomes.

For COVERT PULSE, the intended progression is to build on existing tenant-scoped enquiries, follow-up tasks and append-only activity history: first add governed contractor-account context and explicit platform-user preferences, then commitment tracking and separate onboarding/support workflows, and finally bounded preference-aware experiences and evidence-backed recommendations. This is a design direction only. It does not mean those capabilities are implemented, and it does not authorise new sensitive-data collection, external communications or production customer-data processing.

Personalisation must never weaken identity, permissions, tenant isolation, privacy or human approval boundaries. Explicit preferences take precedence over inferred signals; missing or stale context must fall back safely.

## Proposed Deep Moat Engineering

`docs/architecture/deep-moat-engineering-platform-architecture.md` translates the FORTISOMA Deep Moat Engineering doctrine into a proposed COVERT PULSE platform capability. It defines a moat portfolio, mandatory assessments for significant capabilities, a ten-stage development lifecycle, the twenty-domain taxonomy, competitor replication/substitution analysis, evidence-backed maturity, economic/customer-outcome measurement, governance and staged implementation gates.

The architecture, validation contracts and repository-agnostic domain service are present. Assessments require a structured evidence plan, and each replication test requires an explicit status, research question, subject, uncertainty, evidence and next action. The M1 acceptance record is at `docs/architecture/deep-moat-m1-acceptance-record.md`; the detailed domain acceptance matrix is at `docs/architecture/deep-moat-m1-domain-acceptance-register.md`. M1 remains partially implemented and is not accepted as complete. `src/domain/moat-assessments.mjs` validates assessment payloads, taxonomy, replication coverage, governed evidence references, required metric definitions and maturity proposals. `src/domain/moat-measurements.mjs` defines evidence provenance/rights/purpose/retention/integrity metadata and versioned metric-definition contracts. `src/domain/moat-governance.mjs` defines a finite event vocabulary and independent review-decision contracts that reject self-review. `src/domain/moat-portfolio.mjs` provides tenant-scoped portfolio operations, optimistic-concurrency edits, lifecycle events, no-opportunity rationale proposals, pending maturity proposals, independent review decisions and maturity promotion only after approval. Review operations require repository transactions to resolve proposals and append events atomically. `src/domain/moat-verification.mjs` validates evidence-verification result envelopes and metric-observation envelopes, rejects unsupported metric units and checks percentage arithmetic deterministically. `src/domain/moat-calculations.mjs` calculates version-matched count, sum, average, percentage, ratio, minimum and maximum metrics over adapter-normalised facts with explicit eligibility, duplicate detection and unit/denominator guards. The calculation module does not select or query tenant sources, apply source-level exclusions, verify evidence bytes, establish legal rights, enforce retention or reconcile independent systems; only a trusted server-side adapter may prepare authorised facts and create a reconciled observation. There is no production persistence adapter, authenticated route, persistent review repository or evidence-source adapter; current service tests use an in-memory repository fixture only. `src/infrastructure/source-export-attestation-verifier.mjs` adds a provider-neutral Ed25519 verification primitive for source-native export attestations. It signs a deterministic canonical payload binding tenant/source/metric/version/period, snapshot, export-evidence digest, complete source record-ID-set digest, selection version, extraction time and pagination claims. The platform separately validates the inclusion/exclusion ledger; the source signature does not attest to application-created selection decisions. The signature is a detached sidecar, not part of the export bytes being hashed. The verifier checks a server-managed active source-key registry and key validity; enforces attestation freshness; and requires a durable replay/claim registry before returning a verified coverage envelope. The canonical serializer is exported for source-side signing implementations. This verifies cryptographic origin and exact claim integrity only: it does not prove a vendor's query semantics, that the vendor's selection rules represent the approved metric population, or that an adapter fetched every page correctly. No production source keys, replay store or vendor-specific integration is configured; the new tests use ephemeral Ed25519 keys and an in-memory replay fixture. The platform remains unauthenticated and must not accept real customer data. The first commercial priority remains reliable enquiry-to-outcome delivery; moat work must support customer value rather than displace essential acquisition, cash flow and service delivery.

## Proposed session lifecycle contract

`docs/architecture/session-lifecycle-contract.md` defines the provider-neutral requirements for future opaque server-side sessions: issuance, digest-only persistence, verification, expiry, rotation, replay response, logout, revocation, failure behaviour and acceptance tests. It is a proposed specification only. It does not select an identity provider, implement a session store, issue credentials or enable authentication. Lifetime, MFA, provider-revocation and key-management policies remain open decisions.
