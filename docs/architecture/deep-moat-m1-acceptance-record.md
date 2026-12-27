# Deep Moat Engineering — M1 Domain Acceptance Record

**Status:** Engineering acceptance assessment; not a production approval.  
**Scope:** Pure-domain contracts and repository-agnostic service on the COVERT PULSE platform branch.  
**Assessment basis:** Current implementation and automated tests at the recorded commit.  
**Decision:** **M1 is partially implemented and is not accepted as complete.** M2 persistence must not begin until the separate authentication, session, privacy and data-governance gates are approved.

## 1. Acceptance principles

- Proposed, implemented, verified and operational are distinct states.
- A passing unit test establishes only the tested contract; it does not establish evidence authenticity, legal authority, database isolation or production readiness.
- No customer data, external evidence bytes, production credentials or live integrations are used by this implementation; evidence verifier tests use synthetic in-memory bytes and test adapters.
- The in-memory repository is a test fixture, not a durable audit system.
- This record does not approve the strategic doctrine or authorise deployment.

## 2. M1 implementation inventory

| Capability | Current implementation | M1 assessment |
|---|---|---|
| Versioned assessment structure | Required owner, customer value, mechanism, domains, assets, dependencies, risks, evidence, metrics, lifecycle, maturity and next action | Implemented as a pure validator |
| Twenty-domain taxonomy | Fixed domain identifiers; unknown domains rejected | Implemented; taxonomy version persistence remains open |
| Ten lifecycle stages | Ordered stages; lifecycle and maturity kept separate; one-stage transitions | Implemented in domain service |
| Ten replication tests | Each test requires explicit known/unknown/not-applicable status, research question, subject, assessment, uncertainty, evidence, next action and optional reviewer | Implemented as a domain contract; reviewer authority and evidence verification remain external |
| Evidence provenance and verification | Source, owner, capture time, declared rights basis, purpose, retention class/deadline, tenant-scoped adapter retrieval and byte digest | Metadata contract plus server-composed verifier implemented; production adapters, persistent audit, retention executor and legal determination remain absent |
| Metric definitions and calculations | Versioned definitions plus deterministic count, sum, average, percentage, ratio, minimum and maximum calculations over adapter-normalised facts | Definition/calculation contracts plus a server-composed measurement pipeline implemented; production source querying and population/exclusion proof remain external |
| Source population coverage | Exact-scope source snapshot, manifest digest bound to governed evidence, authoritative record count, pagination completion, unique record IDs, per-record linkage to governed export evidence and explicit inclusion/reasoned-exclusion ledger | Validator and measurement-service gate implemented; source-native Ed25519 verifier binds a source-record-set digest and canonical selection-contract digest; provider-neutral selection evaluator and golden-fixture conformance harness implemented. A bounded UTF-8 JSON source-export parser verifies raw bytes against the governed export digest and derives selection records plus operation-specific metric facts directly from mapped raw fields; the measurement service assigns eligibility from its independent population evaluation and calculates only from those byte-derived facts. Adapter-supplied normalised selection rows, metric values and eligibility are not trusted. Page-chain validation now checks cursor continuity, snapshot consistency, terminal semantics, ordered page IDs and a signed page-chain digest against the parsed export. No production vendor verifier, source-specific golden fixtures or independently validated API query/pagination completeness exists |
| Maturity gates | Nine levels, one-level proposals, evidence gates, independent review, stable decision IDs and same-request retry handling | Domain/service logic implemented; durable idempotency, persistence and external reviewer authority are not implemented |
| No-opportunity review | Pending rationale, independent approve/reject operations and stable decision IDs with same-request retry handling | Domain/service logic implemented; persistent decision history is absent |
| Governed events | Finite event vocabulary and event payload validation before repository append | Schema validation implemented; append-only durability and tamper resistance are absent |
| Tenant boundaries | Tenant, actor identity and explicit actor type are supplied by server principal; repository transaction receives tenant context | Service contract requires `actorType: "human"` and rejects missing/agent/service actor types; no production moat adapter or moat-table RLS exists |
| AI approval restrictions | No AI approval pathway is implemented; all current portfolio actions require explicit human actor type | Domain service fails closed for missing actor type and rejects `agent`/`service`; trusted authentication adapter must supply actor type and must not accept browser assertions |
| Failure and stale-state handling | Domain errors for stale versions, resolved proposals and invalid transitions; stable decision IDs and exact-request replay handling | Partially implemented; replay handling is an in-process repository contract only. Durable idempotency, cross-instance uncertain-commit recovery and source-outage behaviour are not implemented |

## 3. Architecture acceptance criteria review

| # | Criterion | Status | Evidence / remaining gate |
|---:|---|---|---|
| 1 | Significant proposals require an assessment or approved no-moat rationale before design approval | **Not implemented** | No design-approval state or portfolio-wide enforcement point exists. |
| 2 | Every assessment has owner, customer value, mechanism, risk, evidence plan and next action | **Met in domain contract** | Validator requires owner, customer value, mechanism, risks, next action and a structured evidence plan with required evidence, gaps, accountable collector and target review time. |
| 3 | Twenty versioned domains; multi-domain selection does not imply multiple economic benefits | **Partially met** | Twenty identifiers are validated; taxonomy versioning and economic de-duplication are not modelled. |
| 4 | Lifecycle stage and maturity are separate | **Met in domain contract** | Separate fields and independent transition logic; persistence is not present. |
| 5 | Maturity advances only with required evidence and reviewer authority | **Partially met** | One-level proposals, evidence thresholds, self-review rejection and reviewer operations exist; reviewer authority is currently an in-process role claim and not an authenticated, persistent approval record. |
| 6 | Ten replication tests record evidence, uncertainty and unknowns explicitly | **Partially met** | All ten require explicit status, research question, subject, assessment, uncertainty, evidence and next action. Unknown/not-applicable states require an explanation. Competitor/substitute research quality and reviewer authority are not independently verified. |
| 7 | Economic metrics have versioned definitions and traceable sources | **Partially met** | Versioned definitions, deterministic calculations and a server-composed pipeline now bind trusted metric/calculation/policy registries to a mandatory source-access-policy preflight before tenant-scoped fact retrieval plus postflight authorisation of returned source metadata, registered source adapters, source-export attestation verification and byte-level evidence verification before deterministic calculation, followed by explicit cross-source reconciliation. If evidence is rejected or unavailable, that source's calculation is withheld. Tenant/metric/version/period/source/purpose mismatches fail closed; missing/offline sources and unverified evidence remain partial or unavailable. The service now validates every returned record against a complete inclusion/reasoned-exclusion ledger and requires an independent coverage-verifier envelope bound to the source-native snapshot/export, manifest digest, governed evidence reference, authoritative count and pagination completion. Adapter completeness flags alone are rejected. A provider-neutral Ed25519 source-export verifier now authenticates a detached canonical signature bound to tenant/source/metric/version/period, snapshot, export-evidence digest, complete source record-ID-set digest, pagination, key ID, attestation ID and validity window. The platform's inclusion/exclusion ledger is validated separately; the source signature does not claim to attest to application-created selection decisions. It requires injected trusted-key and durable replay-claim registries and fails closed when either is unavailable. This is a cryptographic composition primitive, not a vendor-specific integration: source selection/population semantics and the truth of source-side count/pagination claims still need independent validation. Production source connectors, key custody, replay storage, persistence and attribution review remain external. |
| 8 | Generated content cannot self-approve, create evidence or raise maturity | **Partially met** | No AI approval implementation exists; the explicit human-only actor policy is now enforced by the domain service; trusted evidence-ingestion and external reviewer-authority boundaries remain unimplemented. |
| 9 | Tenant A cannot read, infer, mutate or export Tenant B's assessment/evidence | **Not verified for moat data** | Service scopes repository transactions by principal tenant; no production moat schema, adapter, forced RLS or moat-specific cross-tenant tests exist. |
| 10 | Group views use separate authority and approved aggregates | **Not implemented** | No group-level moat view or aggregate pipeline exists. |
| 11 | Evidence access respects permissions, purpose, retention and deletion | **Partially met as a composition contract** | Verifier accepts only a resolver-marked tenant principal, reads through a server-registered adapter, checks returned tenant scope, hashes retrieved bytes and requires affirmative injected rights/purpose/retention policy decisions. No production adapter, persisted audit, retention/deletion worker or legal-hold control exists. |
| 12 | Customer export, correction, deletion and integration revocation remain supported | **Not implemented for moat records** | No persistent moat data or export/deletion workflow exists. |
| 13 | Audit history is append-only and records material decisions | **Partially met in service contract** | Events are validated and sent to repository append methods; the in-memory fixture is mutable/non-durable and no database append-only enforcement exists. |
| 14 | Failure, stale evidence, unavailable sources and conflicting measurements fail visibly | **Partially met** | Source unavailability, digest mismatch, negative governance decisions, stale expected metric sources and cross-source conflicts are represented by domain contracts/tests. Live connector health, evidence revocation subscriptions and persistent alert/audit workflows remain absent. |
| 15 | Documentation, implementation or a high score alone never proves a moat | **Met as current status policy** | Architecture and README explicitly state that no operational or commercial moat is demonstrated; no durable promotion-to-proven workflow exists. |

## 4. M1 completion blockers

M1 must remain **partially implemented** until the following domain-level work is complete and tested:

1. Metric calculation and reconciliation contracts now exist, and `src/infrastructure/governed-metric-measurement-service.mjs` composes trusted metric/calculation/reconciliation/source-selection-contract registries, tenant-scoped source adapters, governed byte verification, deterministic calculation and cross-source reconciliation. The service fails closed on tenant, metric, calculation-version, period, source and purpose mismatches; missing/offline sources, incomplete population declarations and unverified evidence remain visible as partial/unavailable. A provider-neutral source-selection contract and conformance harness now exist, and the signed export binds the contract digest. All source-selection timestamps use strict ISO 8601 syntax with valid calendar, clock and UTC-offset components; reporting-period boundary offsets are checked against the declared IANA timezone at each instant, including DST. Golden fixtures require snapshot ID, API version, governed evidence reference, explicit-timezone capture timestamp and SHA-256 query fingerprint; this improves traceability but does not independently authenticate fixture provenance. Runtime signed-ledger comparison is separate from the golden-fixture harness. The measurement service retrieves the approved contract before source retrieval, independently evaluates the complete normalised snapshot, compares the inclusion/exclusion ledger and signed record-ID set, and verifies every metric fact's eligibility against that evaluation. Remaining work is to select a vendor, validate its real field mappings/query semantics/snapshot guarantees against source-native golden fixtures, and independently approve the population definition; production key custody and durable replay storage, source integration, persistence, audit and defensible causal attribution also remain outstanding. The provider-neutral Ed25519 verifier authenticates claims but cannot prove that a vendor's own query semantics define the correct population.
2. A tenant-scoped evidence verification composition seam now exists and is called by the governed measurement pipeline: it requires a resolver-marked principal, server-registered adapter, matching tenant ID, bounded retrieved bytes, locally computed digest and affirmative injected rights/purpose/retention decisions. Remaining work is production adapter selection, source-version/retention/deletion semantics, persistent audit and independent security/privacy review. Do not connect external sources or process customer data before those gates are approved.
3. Machine/agent actor restriction now exists in the domain service: all current portfolio operations require `actorType: "human"`, and missing, `agent` or `service` actor types fail closed. Remaining work is to bind actor type to trusted server-side identity/session context and ensure generated output cannot be treated as verified evidence or approval.
4. Extend review decision identity and concurrency contracts with immutable decision IDs, proposal version, assessment version and actor authority provenance. Stable decision IDs and exact-request retry handling now exist in the domain service; durable uniqueness, cross-instance idempotency and uncertain-commit recovery remain M2 persistence requirements.
5. Continue acceptance tests for tenant-scope propagation, unknown replication states, evidence freshness/revocation, trusted actor-type propagation and reviewer-authority failure. Focused regression tests now cover missing actor type and agent/service rejection, duplicate/conflicting metric observations, missing/stale sources and policy-bound tolerance handling.

## 5. Explicitly deferred to M2 or later

The following are not M1 domain-contract completion tasks and must not be smuggled into the current in-memory service:

- PostgreSQL moat tables, migrations, tenant-scoped persistence and forced RLS.
- Durable append-only event/decision history, transactional outbox or idempotency storage.
- Authenticated routes, user sessions, role provisioning or reviewer identity integration.
- Evidence downloads, external source connectors, raw evidence storage or cross-tenant analytics.
- UI, workflow automation, notifications, AI-generated assessments or production metrics.
- Retention/deletion enforcement, export and legal-hold execution.

M2 may begin only after the existing authentication/session architecture and data-governance decisions have been explicitly approved, and after a least-privilege database design and threat review are complete.


## 7. Historical population and restatement policy update

A proposed provider-neutral policy has been added in [Historical Population and Restatement Policy](./moat-historical-population-and-restatement-policy.md). It separates event time from source knowledge time; requires immutable snapshot cutoffs and append-only restatement revisions; and defines proposed treatment for late arrivals, deletions, merges and privacy erasure.

The first pure-domain temporal evaluator now exists at `apps/platform/src/domain/moat-historical-population.mjs`, with regression tests for late arrivals, deletion/merge changes observed after a frozen cutoff, deletion known at cutoff, and unresolved merge grain. It consumes a normalised snapshot descriptor and records with event time, first-observed time and lifecycle timestamps; it preserves the frozen population when a deletion or merge is first observed after the cutoff, and blocks completeness when a merge known at cutoff lacks a metric-grain decision. This is a deterministic domain contract only: it does not authenticate timestamps, prove source snapshot completeness, map any vendor API, execute restatements, enforce privacy erasure or persist immutable runs. Provider-specific field semantics, source-native fixtures, explicit metric-grain policy and independent approval remain open. M1 remains **NOT ACCEPTED AS COMPLETE**; this increment does not authorise M2, production connectors or customer-data processing.

## 6. Release decision

**M1: NOT ACCEPTED AS COMPLETE.**  
**M2: BLOCKED pending approval of authentication/session, privacy, evidence governance and database security gates.**  
**Operational status: NOT OPERATIONAL.**  
**Commercial moat status: NOT DEMONSTRATED.**

A later acceptance must cite a specific commit, test runs and reviewer decision. A green CI run alone cannot change this decision.
