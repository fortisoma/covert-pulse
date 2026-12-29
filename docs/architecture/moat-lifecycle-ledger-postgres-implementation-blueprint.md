# PostgreSQL Lifecycle Ledger — Implementation Blueprint

> Primary topology and fencing requirements are specified in [the proposed PostgreSQL Primary Topology and Fencing Contract](./moat-lifecycle-primary-topology-fencing-contract.md). It is a design gate only; no provider or topology is selected, and it does not authorise implementation.


**Status:** Engineering blueprint only; not approved DDL or implementation authority.  
**Parent design:** [Metric Lifecycle Governance Ledger — Persistence Design Proposal](./moat-lifecycle-governance-ledger-persistence-design.md)  
**Branch:** `feat/contractor-growth-platform-v1`  
**Activation:** Not authorised. No migration, table, role, grant, route, writer or production data access is created by this document.

## 1. Decision

The lifecycle ledger is a distinct persistence aggregate. It must not be added to the existing enquiry repository or treated as ordinary mutable business data. Its write path needs stronger guarantees than the current `createPostgresRepository().withTenantTransaction()` helper:

- command-key serialisation before domain state changes;
- a tenant-scoped aggregate lock;
- independent authority revalidation inside the transaction;
- immutable event insertion and atomic receipt/head updates;
- explicit handling of uncertain commit outcomes;
- an authoritative-primary read path that cannot silently route to a replica.

The existing repository is a useful transaction-context precedent, not a sufficient implementation. Its transaction boundary has now been hardened: a transport/client failure after `COMMIT` is sent is surfaced as `POSTGRES_COMMIT_OUTCOME_UNKNOWN`, no compensating `ROLLBACK` is attempted, and the uncertain connection is discarded rather than returned to the pool. A five-character PostgreSQL SQLSTATE accompanied by a recognised server severity (`ERROR`, `FATAL` or `PANIC`) is treated as a definitive server rejection and followed by rollback cleanup; a client error with a SQLSTATE-shaped code but no server severity remains indeterminate. A failed rollback acknowledgement also causes the connection to be discarded while preserving the original work error. This is conservative transport-state handling, not proof of whether the server committed. The lifecycle writer must still resolve the outcome through the authoritative primary using the original idempotency key.

## 2. Logical persistence decomposition

These are logical relations for review, not executable SQL or approved physical table names.

| Relation | Mutability | Purpose |
|---|---|---|
| Proposal body | Insert once | Canonical immutable proposal, scope, proposer reference, canonicalisation version and digest |
| Proposal head | Transactionally updated | Current state, next sequence, current event digest and optimistic version |
| Lifecycle event | Insert only | Submission, review decision or revocation; includes previous and current digest |
| Command claim/receipt | Insert and one in-transaction finalisation | Serialises tenant-scoped idempotency key and records the committed result |
| Authority decision reference | Read-only to ledger writer | Reference to independently verified, current authority evidence; must not be a browser-supplied assertion |
| Witness checkpoint | Separate security boundary | Independently acknowledged event head and monotonic security epoch; not owned by the application writer |

### 2.1 Keys and relationships

Every tenant-owned relation must include `tenant_id` in its primary/unique key and in every relationship to another tenant-owned relation. Minimum logical constraints:

- proposal identity: unique `(tenant_id, proposal_id)`;
- policy version identity: unique `(tenant_id, policy_id, version)`, subject to the final versioning decision;
- event sequence: unique `(tenant_id, proposal_id, sequence)`;
- event identity: unique `(tenant_id, event_id)`;
- command identity: unique `(tenant_id, command_type, idempotency_key)`;
- receipt-to-event reference: composite tenant-aware foreign key;
- head-to-proposal reference: composite tenant-aware foreign key.

Do not rely on globally unique UUIDs as a substitute for tenant-aware foreign keys. Do not use a policy ID alone as a cross-tenant reference.

### 2.2 Immutable body versus mutable projection

Keep the canonical proposal body separate from its current-state projection. The proposal body and event history are append-only. A narrow head row may be updated atomically to make current state and sequence allocation efficient, but it is a projection: it must be reproducible from the verified event history and checked against the witness checkpoint.

A review or revocation must never update the proposal body or overwrite an earlier event. A new proposal is a new identity; supersession remains unsupported until linked proposal lineage has its own reviewed contract.

## 3. Idempotency claim and concurrency protocol

A unique constraint alone prevents duplicate committed keys, but it does not define safe concurrent command behaviour. The future transaction must serialise the idempotency key before attempting a domain transition.

The proposed pattern is a tenant-scoped command claim row created and finalised within the same transaction:

1. Insert a claim for `(tenant_id, command_type, idempotency_key)` in an uncommitted pending state, protected by a unique constraint.
2. If another transaction already owns that key, PostgreSQL's unique-conflict handling waits for the first transaction to commit or roll back.
3. After a conflict, read and lock the committed claim. Recompute/compare the request digest:
   - same digest: return the original event receipt;
   - different digest: return idempotency conflict.
4. If this transaction owns the new claim, lock the proposal head where one exists. For submission, create the proposal and head under the same command claim.
5. Recheck proposal state, current event head, current membership/authority, separation of duties, session validity and any required step-up decision.
6. Insert the immutable event; update the head projection; finalise the claim with event ID, sequence, request digest and recorded timestamp.
7. Commit all records together.

The pending claim must never become visible as a committed, incomplete receipt. A constraint or tightly scoped database routine must prevent a committed row from remaining pending. The exact claim finalisation privilege model is an open database-security decision; do not grant general event UPDATE or DELETE to solve it.

Concurrent commands for one proposal must serialize on the proposal head. Unique constraints remain the final protection against duplicate sequence numbers, event IDs and receipts. Deadlock and lock-timeout handling must be explicit and bounded.

## 4. Transaction and uncertain-commit state machine

The adapter must expose the difference between these states:

| State | Meaning | Permitted response |
|---|---|---|
| Before commit attempt | Work failed and transaction rollback was confirmed | Return the validated failure |
| Commit acknowledged | Database confirmed commit | Return committed receipt |
| Commit attempted; connection lost or acknowledgement absent | Commit may or may not have succeeded | Mark outcome unknown; preserve original key |
| Primary receipt found, matching digest | The command committed | Return original receipt |
| Primary receipt found, different digest | Key was reused for another request | Reject with conflict |
| Authoritative primary confirms no receipt after bounded resolution | No committed command exists at that read point | Retry only the same command with the same key |
| Primary unavailable, stale, split-brain or authority cannot be established | Absence cannot be proven | Return controlled unavailable/unknown outcome; do not retry with a new key |

An adapter must not infer rollback from a failed `COMMIT` call. It must not issue a second command with a new idempotency key. It must not use a read replica to establish absence.

The repository API should make primary authority structural rather than caller asserted. A boolean supplied by an arbitrary caller is not evidence that the query used the primary. The deployment must provide a dedicated primary-only resolver (or a connection/pool whose topology is verified and fixed), and the adapter should own the receipt lookup. The domain classifier remains a pure validation helper, not the source of database authority.


### 4.1 Implemented primary-read boundary — infrastructure primitive only

A provider-neutral infrastructure primitive now exists at `apps/platform/src/infrastructure/postgres-primary-read.mjs`. It opens a `BEGIN READ ONLY` transaction, checks `pg_is_in_recovery()`, `current_database()` and `transaction_read_only` on that connection, and only then invokes a trusted server-side callback on the same connection and transaction. It rejects a standby, unexpected database, missing/invalid identity result or non-read-only transaction before the callback can issue its receipt query. It never falls back to another pool or endpoint. Broken/uncertain connections are discarded; an indeterminate read-transaction commit is surfaced as `POSTGRES_PRIMARY_READ_OUTCOME_UNKNOWN`.

Regression tests are in `apps/platform/src/infrastructure/postgres-primary-read.test.mjs`. They cover primary success and same-transaction query ordering, standby rejection before receipt lookup, wrong database, read-write transaction rejection, missing identity evidence, uncertain commit acknowledgement and failed rollback cleanup.

**Important limitation:** `pg_is_in_recovery() = false` proves only that this connection reports a non-recovery server at the time of the check. It does not prove that the deployment has a single fenced primary, quorum agreement, absence of split brain, correct failover routing, or an independently trusted topology epoch. The callback is trusted internal code, not an untrusted SQL interface; its query facade accepts one parameterised `SELECT` or `WITH` statement and rejects transaction-control and multi-statement SQL. This primitive is not wired to the lifecycle command domain, does not query a receipt table, and does not by itself make receipt absence authoritative. Before that claim is permitted, deployment topology must supply independently reviewed fencing/leader authority and restore-epoch controls, and the adapter must bind those controls to the same resolution decision. A replica, failover proxy or DNS alias must not be assumed safe merely because the check passed once.

## 5. Transaction-local identity and authority

The current repository pattern sets `app.tenant_id` and `app.user_id` transaction-locally, then rechecks active membership and role. A lifecycle implementation may reuse the pattern only after resolving these open points:

- verified principal identity and actor type come from the authenticated server boundary;
- membership, tenant status, role and capability are rechecked inside the same transaction;
- reviewer and revoker separation is checked against immutable actor identities;
- a role name alone is not a capability grant;
- current session, session-family revocation, MFA/step-up and independent control-plane state are revalidated;
- no AI, service or agent identity can submit a human approval or create trusted evidence;
- actor, tenant, command type, proposal scope and authority reference are never accepted as authoritative merely because they appear in the JSON payload.

The exact authority store, control-plane witness, MFA/step-up policy and emergency revocation model remain unresolved in the session-security decision register. The ledger must not invent defaults for them.

## 6. Database role and RLS model

The eventual migration proposal must be reviewed against the existing runtime-role guard and the following minimum separation:

- migration/owner role is non-login during application runtime and unavailable to the app;
- application runtime is non-superuser, `NOBYPASSRLS`, not owner and not a member of privileged roles;
- all tenant-owned tables have RLS enabled and forced;
- event history permits INSERT only; no UPDATE, DELETE or TRUNCATE;
- proposal body permits INSERT and SELECT only;
- proposal head permits only the minimum SELECT/INSERT/UPDATE required by the writer;
- command claim finalisation is constrained to a single pending-to-committed transition, not arbitrary receipt rewriting;
- the application cannot alter policies, triggers, schema, functions, grants or role membership;
- a separate witness identity owns checkpoint acknowledgement and cannot be impersonated by the application role.

Whether a narrow `SECURITY DEFINER` function is safer than direct table privileges is unresolved. If proposed, its owner, fixed `search_path`, argument validation, RLS interaction, execute grants and inability to bypass tenant scope require explicit threat review. Do not introduce a definer function as a shortcut around unresolved privilege design.

## 7. Verification plan for the future PostgreSQL adapter

A real PostgreSQL integration suite is mandatory. An in-memory fake may test orchestration shape but cannot satisfy any database acceptance criterion.

Required tests:

1. Runtime role cannot read/write another tenant's proposal, head, events or receipts.
2. Composite foreign keys reject cross-tenant proposal, event and receipt references.
3. Runtime role cannot update/delete/truncate an event or mutate the immutable proposal body.
4. Direct SQL cannot finalise a command claim more than once or leave a committed pending claim.
5. Two concurrent identical commands produce one event and one receipt; both callers receive the same result.
6. Two concurrent commands using one key with different digests produce one committed command and one conflict.
7. Two concurrent reviewers cannot allocate the same sequence or both decide the same pending proposal.
8. A revoked membership, role change, tenant suspension or authority revocation racing with a command prevents the write.
9. Injected failure before event insert, after event insert, after head update and before commit leaves no partial committed state.
10. Simulated connection loss during commit resolves through the primary-only receipt path.
11. A lagging replica cannot be used to prove receipt absence.
12. Primary outage or unknown topology produces an unknown/unavailable result, not a retry with a new key.
13. A restored backup with a stale event head or security epoch cannot resume trust-expanding writes.
14. Event-chain tampering and head/witness disagreement fail closed.
15. Pool reuse does not leak tenant or actor context across transactions.

The integration harness must use the actual least-privilege runtime role, not a superuser. It must exercise real RLS and constraints, not only inspect SQL strings.

## 8. Open implementation decisions — no defaults assumed

| Decision | Why it blocks implementation |
|---|---|
| Independent control plane and witness operator | Defines who can attest current authority and durable event checkpoints |
| Digest/key custody and rotation | Defines whether keyed integrity or signatures are required and who controls them |
| Restore epoch and anti-rollback authority | Prevents a valid-looking old database restore from erasing revocation |
| Proposer/reviewer/revoker capability model | Defines who may perform each governance transition |
| MFA and step-up transaction semantics | Defines the freshness and scope of privileged approval |
| Primary database topology and failover semantics | Determines whether receipt absence is authoritative |
| Retention, privacy erasure and legal-hold treatment | Defines what immutable records may retain and for how long |
| Claim finalisation privilege model | Defines how a receipt can be atomically completed without granting event mutation |
| Witness availability and recovery procedure | Defines fail-closed behaviour and restoration approval |

These decisions are tracked in the session-security decision register and require explicit approval plus privacy/data-governance and database threat review. This blueprint does not close any decision.

## 9. Implementation sequence after approval

1. Approve the authority, privacy, retention, key-custody, restore and primary-topology decisions.
2. Submit a separately reviewed migration/role/RLS proposal.
3. Implement the schema and least-privilege grants in an isolated test database only.
4. Implement the PostgreSQL adapter with transaction-local principal revalidation, command claim, aggregate lock, append-only event, head update and receipt finalisation.
5. Implement a primary-only uncertain-commit resolver and connection-loss fault injection.
6. Run concurrency, tenant-isolation, privilege, restore and witness tests using the real runtime role.
7. Independently review evidence and only then consider a separate activation decision.

**Current status:** Blueprint only. No PostgreSQL lifecycle ledger, migration, adapter, authenticated route, policy activation or production/customer-data processing has been implemented or authorised.
