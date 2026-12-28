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
