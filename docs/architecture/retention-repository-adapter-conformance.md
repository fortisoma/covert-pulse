# Retention Repository Adapter Conformance

**Status:** Proposed engineering contract; not implemented or verified against a production database.

This specification defines the evidence required before a repository adapter may be treated as a valid persistence boundary for the retention-governance service. It does not approve retention periods, customer-data processing, SQL migrations, background execution, deletion, or pseudonymisation.

## Authority and transaction boundary

The adapter must expose `withTenantTransaction(principal, work)`. The authenticated principal must be established by the trusted application/session boundary, not reconstructed from request fields. Every transaction method and authoritative verifier must use the same active transaction and server-derived tenant identity.

The transaction callback must not be able to widen its tenant scope by changing a supplied tenant identifier. Cross-tenant reads must be indistinguishable from missing records at the service boundary.

## Required conformance cases

| ID | Scenario | Required result | Evidence |
| --- | --- | --- | --- |
| RA-01 | Transaction opened for tenant A | All repository operations are scoped to A | Adapter integration test and query/role inspection |
| RA-02 | Tenant A requests tenant B review ID | Generic not-found; no B data or existence signal | Cross-tenant negative test |
| RA-03 | Same decision ID used in tenant A and tenant B | Both tenant-local decisions can exist independently | Composite-key integration test |
| RA-04 | Same decision ID reused in one tenant with identical content | Original decision returned; no duplicate event | Retry integration test |
| RA-05 | Same decision ID reused in one tenant with altered content | Generic idempotency conflict; no stored decision payload disclosed | Conflict integration test |
| RA-06 | Two concurrent decisions target one review/version | At most one terminal transition succeeds | Concurrent database test with independent connections |
| RA-07 | Candidate insert succeeds but event append fails | Entire transaction rolls back | Forced-failure integration test |
| RA-08 | Review resolution succeeds but event append fails | Review, decision index and event all roll back | Forced-failure integration test |
| RA-09 | Commit outcome is uncertain and caller retries same decision ID | Retry safely resolves to the committed result or safely retries if no commit occurred | Connection-loss/commit-ambiguity test |
| RA-10 | Source, policy, taxonomy, hold or restriction changes before decision | Decision is rejected as stale in the same transaction | Locked/current-state integration test |
| RA-11 | Tenant transaction is cancelled or connection is lost | No partial state is visible; connection is not reused with stale tenant context | Pool lifecycle and rollback test |
| RA-12 | Event row is updated or deleted by application role | Database rejects mutation | Privilege and append-only enforcement test |

## Required database invariants

- Enforce `UNIQUE (tenant_id, review_id)` for review identity.
- Enforce `UNIQUE (tenant_id, decision_id)` for decision idempotency. A globally unique decision ID is not required and must not create a cross-tenant existence oracle.
- Resolve decisions only by both authenticated `tenant_id` and `decision_id` within the active tenant transaction.
- Resolve and mutate reviews only by both authenticated `tenant_id` and `review_id`.
- Use row locking or an equivalent atomic compare-and-swap on `expectedVersion`; a read followed by an unguarded update is insufficient.
- Persist review resolution, decision record/index and append-only event atomically.
- Enforce event immutability and least-privilege database roles independently of application conventions.
- Ensure transaction-local tenant context cannot be forged by arbitrary SQL callers or survive pool reuse. A caller-controlled session setting/GUC alone is not authenticated tenant identity.

## Idempotency and uncertain commit

The adapter must treat the decision ID as tenant-scoped idempotency identity. Within one tenant:

1. An exact retry returns the original decision without appending another event.
2. Reuse with different canonical decision content returns a generic conflict.
3. The lookup must not disclose a decision from another tenant.
4. If the client loses its connection during commit, retrying the same decision ID must establish whether the first transaction committed without creating a second decision or event.

Canonical comparison includes decision ID, review ID, tenant ID, decision, reviewer identity, rationale, evidence references, the expected review version, the derived terminal outcome and the original decision timestamp. The adapter must not silently replace the original timestamp on retry. The expected version and outcome are persisted with the decision so retries cannot change the precondition or return a contradictory status.

## Concurrency requirements

Two independent transactions may read the same pending review. Only one may resolve the expected version. The losing transaction must observe a version conflict or terminal-state result and must not append a second decision event. Tests must use independent database connections; an in-memory serial fake is not sufficient evidence.

## Verification boundary

The injected `verifyEvaluation` and `verifyCurrentReview` callbacks are trusted server adapters, not client capabilities. They must read authoritative record, policy, taxonomy, legal-hold and restriction state through the supplied transaction. A unit-test fixture returning a fabricated attestation proves service branching only; it does not verify the authority source or transaction semantics.

## Acceptance evidence before implementation is relied upon

1. Reviewed schema, tenant constraints, row-level security and least-privilege grants.
2. Authenticated PREMA database session boundary integrated and independently verified.
3. RA-01 through RA-12 passing against the actual adapter and PostgreSQL using separate connections where applicable.
4. Concurrency, retry, uncertain-commit, restore and pool-reuse evidence retained with commit/run provenance.
5. Independent security and privacy review of the data model, event metadata and logging.
6. Explicit approval of retention taxonomy, purpose, lawful basis, policy authority and legal-hold source.

Until these gates are met, the governance service remains a repository-agnostic domain component. No scheduler, destructive executor, deletion permission, production migration or real customer-data processing is authorised by this document.


## Current repository evidence and implementation gate

The existing `apps/platform/src/infrastructure/postgres-repository.mjs` is the platform's commercial-data repository. It does not implement the retention transaction interface and must not be treated as a retention adapter merely because it already provides tenant transactions, row locks, version-guarded writes and explicit handling of indeterminate COMMIT outcomes.

The existing `.github/workflows/quality.yml` PostgreSQL job applies the current platform migrations and runs tenant-isolation, append-only-audit and disposable identity-boundary prototypes. Those checks do not create retention tables, invoke `createRetentionGovernanceService` through PostgreSQL, or exercise RA-01–RA-12. A passing run is therefore platform PostgreSQL evidence, not retention repository conformance.

### Required implementation sequence

1. **Authority prerequisite:** verify the PREMA authenticated database-session boundary and its production integration contract. The current platform repository's transaction-local `app.tenant_id` and `app.user_id` settings are not, by themselves, proof of authenticated database identity.
2. **Isolated persistence design:** prepare a retention-only schema proposal with tenant-composite review and decision keys, immutable event enforcement, least-privilege grants, explicit foreign-key and version semantics. Keep it separate from existing commercial tables and do not add a production migration at this stage.
3. **Adapter implementation:** implement the five retention transaction methods against one checked-out PostgreSQL client and one active tenant transaction. Authoritative evaluation and freshness verifiers must receive that same transaction object.
4. **Independent-connection conformance:** use at least two separately checked-out PostgreSQL clients for RA-06; coordinate them with explicit barriers so both transactions contend on the same review/version. Assert exactly one terminal resolution and one decision event.
5. **Atomicity and retry:** force event insertion failure and verify review, decision and event state all roll back. Test tenant-scoped exact retry and altered-content conflict. Test uncertain commit by deliberately severing the client/response path around COMMIT and then retrying the same decision ID from a new connection; assert one durable decision and one event whether the first commit took effect or not.
6. **Pool hygiene:** after rollback, cancellation and transport failure, verify the connection is either reset safely or destroyed. A connection with an indeterminate transaction outcome must never be returned to the pool as healthy.
7. **Evidence retention:** publish the test output, PostgreSQL version, adapter commit, schema digest, test run ID and each RA result. A green generic CI job is not a substitute for this evidence.

### Current status

- Governance service: implemented as a repository-agnostic domain service with in-memory regression coverage.
- Existing PostgreSQL repository: implemented for current commercial entities; no retention methods or retention schema are present.
- Retention PostgreSQL adapter: **not implemented**.
- RA-01–RA-12 against a retention adapter: **not run**.
- PREMA authenticated DB-session production boundary: **not verified as an operational dependency**.
- Production retention schema/migration, scheduler, destructive executor and customer-data processing: **not authorised**.

This distinction is intentional. The next code increment is the isolated, test-only PostgreSQL conformance fixture and independent-connection harness, after the authenticated database authority contract is confirmed. It must not silently become a production schema or bypass the PREMA authority boundary.


## PREMA authenticated-session integration contract — source audit

Source was inspected on 2026-12-28 in PREMA LATTICE PRs #597 and #629. Both remain open, draft and unmerged. PREMA's own `docs/engineering/PREMA-AUTHENTICATED-DATABASE-SESSION-BOUNDARY.md` classifies the boundary as a gated migration contract, not approved for production application; it also states that its PostgreSQL 16 live tests have not yet run in this engineering session. PR #629 strengthens original PostgreSQL login checks in the issuer and privileged writers, but it too remains unmerged and its live PostgreSQL acceptance is unverified.

The PREMA binder source (`lib/genshi/agents/prema-authenticated-database-session.mjs`) imposes the following requirements on any consuming adapter:

1. Begin a transaction at `READ COMMITTED`; reject other isolation levels before protected work.
2. Bind the short-lived opaque token on the exact checked-out client using `public.prema_bind_authenticated_session($1)`.
3. Resolve `public.prema_authenticated_session_context()` on that same client and compare all four trusted dimensions: `tenantId`, `ownerRef`, `principalRef`, and `actorRef`.
4. Perform every protected retention read and write on that same connection/transaction after successful binding. Do not substitute caller-controlled GUCs, pool labels or connection-string names for the database-resolved identity.
5. Ensure token issuance comes from a canonical authenticated UPGA request context and the dedicated issuer capability. Do not accept a browser-provided token or identity mapping as authority.

### COVERT PULSE identity-model gap

The current COVERT PULSE tenant principal contract supplies `tenantId`, `userId`, `role` and `actorType`. It does not supply PREMA's `ownerRef`, `principalRef` or `actorRef` tuple. The PREMA session runtime derives those values from its issued UPGA request context; it does not define a generic mapping from COVERT PULSE's UUID tenant/user model.

Therefore, adapter implementation must first define and verify a server-side identity mapping between the COVERT PULSE tenant/user/membership and the UPGA tenant/owner/principal/actor references. This mapping must be stable, tenant-scoped, non-client-selectable and independently verified. Do not infer `ownerRef` from `userId`, or `actorRef` from `actorType`, without an approved identity contract.

The existing COVERT PULSE `createPostgresRepository` starts a transaction and sets `app.tenant_id` / `app.user_id` before membership checks. Its transaction mechanics are reusable as implementation reference, including its explicit `POSTGRES_COMMIT_OUTCOME_UNKNOWN` handling and destruction of a connection whose COMMIT acknowledgement is indeterminate. Its custom GUC values are not a substitute for PREMA authenticated-session binding, and its current runtime principal does not yet satisfy the four-dimensional PREMA scope contract.

### Required order before the retention adapter is production-capable

- Resolve the COVERT PULSE ↔ UPGA identity mapping and actor semantics.
- Verify the PREMA #597 authenticated-session migrations, issuer and RLS behaviour with executable PostgreSQL 16 evidence; resolve the #629 original-login boundary and its live tests.
- Obtain the separately governed broker login, issuer-role membership, runtime binding privileges and production pool configuration through the appropriate approval process. These are not granted by this COVERT PULSE PR.
- Add an adapter composition that binds and compares the PREMA session on the same transaction client before invoking the retention service's authoritative `verifyEvaluation` and `verifyCurrentReview` callbacks.
- Then build the disposable PostgreSQL retention fixture and execute RA-01–RA-12, including independent-connection races, atomic event rollback, tenant-scoped retries and uncertain-COMMIT recovery.

Until these prerequisites are satisfied, the retention PostgreSQL adapter remains **not implemented**, the current principal/GUC repository is not an authenticated retention boundary, and no production schema or migration is authorised.


### Canonical UPGA identity mapping dependency

The dedicated [COVERT PULSE ↔ UPGA Identity Mapping Contract](covert-pulse-upga-identity-mapping-contract.md) now records the source-level identity gap and required mapping acceptance evidence. It distinguishes PREMA's four database-bound dimensions from UPGA's six-field trusted identity (`tenantId`, `ownerRef`, `principalRef`, `actorRef`, `authorityRef`, `scopeRef`). The current COVERT PULSE principal supplies only tenant, user and membership role; it does not establish the canonical UPGA owner, principal, actor, authority or scope references.

This is a proposed contract only. It selects no identity authority, creates no mapping table, adds no PREMA references to the browser/request contract and grants no implementation authority. The retention adapter remains blocked until the mapping authority and actor semantics are approved and verified.
