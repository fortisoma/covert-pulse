# Metric Lifecycle Governance Ledger — Persistence Design Proposal

**Status:** Proposed technical design; not approved for implementation.  
**Scope:** Durable proposal, review and revocation history for metric-specific lifecycle policies.  
**Current implementation:** Pure-domain proposal/review/history validators only.  
**Activation:** Not authorised. This document is not a database migration, runtime writer, policy registry or production-data approval.

## 1. Purpose and boundary

A more detailed, non-executable PostgreSQL implementation blueprint is maintained in [PostgreSQL Lifecycle Ledger — Implementation Blueprint](./moat-lifecycle-ledger-postgres-implementation-blueprint.md). It refines the logical relations, command-claim concurrency pattern, uncertain-commit state machine, least-privilege/RLS boundary and future integration-test plan. It does not approve or create a migration, adapter or activation.


The current domain validators define a canonical proposal, an independent review decision and a hash-chained history. They do not persist decisions, authenticate actors, enforce reviewer/revoker authority, prevent privileged database rewrites or activate a policy.

This proposal defines the persistence boundary required before those capabilities can be considered. It is deliberately provider-neutral and does not select a PostgreSQL schema, identity provider, key service, control-plane topology or retention period for implementation. Those choices remain subject to the open session-security and data-governance decisions.

The ledger must answer, with independently verifiable evidence:

- Which exact proposal was submitted, by whom, for which tenant, metric, calculation version and source contract?
- Which independently authorised reviewer decided, what was the decision, and which evidence supported it?
- Was the proposal later revoked, by which separately authorised actor, and under what authority?
- Can a retry after a timeout safely recover the original result without creating a second decision?
- Can a restore, privileged rewrite, stale replica or tenant-context error be detected rather than silently accepted?

The ledger records governance decisions. It does not establish that a source provider's history is complete, determine legal erasure obligations, perform entity resolution, or prove that a metric is commercially valid.

## 2. Logical record model

The following are logical records, not approved SQL table definitions.

### 2.1 Proposal aggregate

One immutable proposal identity and canonical proposal body, including:

- tenant ID, proposal ID, policy ID and policy version;
- metric ID and calculation version;
- source-system ID and source-contract ID/version;
- proposer subject and the server-verified identity/authority evidence reference;
- canonical proposal payload, canonicalisation version and SHA-256 digest;
- submission time, current governance state and current event-head reference.

The proposal body is immutable after submission. A change creates a new proposal version and a new proposal identity; it must not overwrite the prior proposal.

### 2.2 Decision and revocation events

Each event contains the canonical fields validated by the domain history module, plus persistence metadata:

- tenant ID, proposal ID, policy ID and sequence;
- unique event ID and event type;
- actor subject, authenticated session/identity reference and authority-decision reference;
- event time and server-recorded time;
- rationale, decision and review-evidence references where applicable;
- canonicalisation version, previous event digest and event digest;
- command/idempotency reference.

The proposal-submitted, review-decided and policy-revoked events are append-only. Rejection is a terminal decision for that proposal; a new attempt requires a new proposal. Revocation is valid only after approval and must have a separately verified revocation authority. Supersession remains unsupported until both proposal histories and their replacement relationship can be verified atomically.

### 2.3 Command receipt

A command receipt binds an idempotency key to:

- tenant and command type;
- authenticated actor and authority context;
- canonical request digest;
- resulting event ID and sequence;
- final command outcome.

The receipt is committed in the same transaction as the event. It is not a substitute for the event history.

### 2.4 Policy activation projection

Approval history and policy activation are separate concepts. A valid approval event does not by itself make a policy executable.

Any future activation record must bind the exact approved proposal digest, metric/calculation/source-contract scope, activation authority, effective time and evaluator compatibility version. It must be rejected if the proposal is revoked, the source contract changes, required security/privacy decisions remain open, or the evaluator has no tested implementation for the approved rules.

The current historical-population evaluator must continue blocking effective-and-known deletion/merge events. No approved policy is currently consumed by that evaluator.

## 3. Tenant isolation and database authority

A future PostgreSQL implementation must use tenant-scoped keys and relationships throughout. Tenant identity must be part of every primary/unique key and every foreign-key relationship where records cross logical aggregates. Cross-tenant references must be structurally impossible, not merely filtered in application code.

Required controls:

1. Forced row-level security on every tenant-owned ledger table.
2. A non-superuser, NOBYPASSRLS runtime role that cannot own protected tables, inherit privileged roles, alter policies, disable triggers or create schema objects.
3. A separate migration/owner role unavailable to the application runtime.
4. No runtime UPDATE or DELETE on event records; no TRUNCATE, trigger, policy or schema-management privileges.
5. A narrow writer boundary for inserting events and command receipts, with all scope and authority checks performed server-side.
6. Transaction-local tenant and actor context set only after a verified principal is established. Browser-supplied tenant IDs remain selection hints, never authority.
7. Composite tenant-aware foreign keys and unique constraints for proposal identity, event identity and sequence allocation.
8. Explicit tests for cross-tenant reads, writes, foreign-key substitution, role escalation, direct mutation, trigger bypass and pooled-connection context leakage.

RLS is defence in depth, not a replacement for authentication. A database session variable set by an application role is not an independent identity proof. The application must establish the principal and authority before invoking the narrow database command; database privileges must limit what a compromised application path can do.

## 4. Transaction, sequencing and idempotency

Every governance command must be one database transaction. No event may become visible without its matching command receipt and updated aggregate head.

A proposed write sequence is:

1. Authenticate the session and resolve the tenant membership from the authoritative membership store.
2. Resolve the requested action against server-side role, capability and policy rules; never accept actor identity or authority claims from the request body.
3. Validate and canonicalise the proposal/review/revocation command; calculate the request digest.
4. Begin a transaction and set transaction-local tenant/actor context.
5. Lock the proposal aggregate row (or a dedicated event-head row) to serialise commands for that proposal.
6. Look up the tenant-scoped command type and idempotency key receipt. If it exists with the same request digest, return the original result. If the key exists with a different digest, reject with an idempotency conflict.
7. Recheck proposal state, current event head, reviewer/revoker separation and authority validity inside the transaction.
8. Allocate the next sequence under the aggregate lock; insert the immutable event and command receipt; update only the mutable aggregate projection/head.
9. Commit once. Return success only after commit acknowledgement.

Unique constraints remain necessary even with row locking. They are the final guard against duplicate event IDs, sequence collisions and duplicate command receipts.

### Uncertain commit recovery

A connection failure during COMMIT does not prove rollback. The caller must not blindly generate a new event or a new idempotency key.

Recovery must query the authoritative primary by the original tenant-scoped idempotency key:

- matching receipt and request digest: return the recorded event/result;
- receipt with a different digest: reject as key reuse;
- no receipt after a bounded, authoritative resolution: retry the same command with the same key;
- primary unavailable or outcome unresolved: return a controlled unavailable/unknown-outcome response and preserve the same key for later resolution.

Do not resolve against a lagging replica. Do not report a failed command when its commit may have succeeded.

## 5. Hashing, immutability and independent tamper evidence

Event digests must use a versioned canonical serialisation. The canonical form must define key order, Unicode normalisation, timestamp precision and UTC representation, null handling, integer representation and digest algorithm. The event digest covers every material event field and the previous event digest.

The hash chain detects accidental or unauthorised content changes only when a trusted head is available. A privileged database operator who can rewrite the entire chain can recompute every digest. Therefore:

- database append-only permissions and independent ownership are mandatory;
- event-head checkpoints must be exported to an independently controlled witness/control plane;
- a checkpoint must bind tenant, proposal, sequence, event digest, canonicalisation version and a monotonic security epoch;
- authentication or policy activation must not rely on a stale, unavailable or rolled-back checkpoint;
- witness outage, stale checkpoint, partition or epoch mismatch must fail closed for trust-expanding actions;
- recovery must reconcile primary history, witness checkpoint and restore epoch before writes resume.

The witness must not receive raw session credentials, keyed session digests, customer business records or unnecessary personal data. Its exact operator, key custody, availability and recovery model remain open security decisions.

## 6. Authority and separation of duties

Distinct user IDs are necessary but not sufficient to prove independent authority. Every command must bind to a server-verified identity and a current authority decision.

Minimum separation requirements:

- proposer cannot approve their own proposal;
- reviewer cannot revoke the same proposal;
- revoker must hold a separately defined revocation capability;
- service accounts and generated agents cannot self-approve or manufacture evidence;
- trust-expanding actions require the approved multi-party rule, where applicable;
- emergency restrictive actions may be handled under a separately approved emergency procedure with subsequent independent review.

Authority must be rechecked at command time, not inferred from a historic role snapshot. Revoked membership, suspended tenant, expired session, revoked session family or stale control-plane state must prevent the command. Exact roles, capabilities, MFA/step-up requirements and two-person rules are unresolved decisions, not assumptions made by this design.

## 7. Restore, rollback and retention

A database restore can reintroduce an older event head or erase a later revocation. A restored ledger must not resume governance writes merely because its local hash chain is internally consistent.

Recovery requires:

1. a new, independently issued restore/security epoch;
2. comparison of restored event heads with the independent witness's latest acknowledged checkpoints;
3. reconciliation of events and command receipts committed after the restored backup;
4. confirmation that revocations and authority changes have not been rolled back;
5. explicit recovery approval before trust-expanding writes or policy activation resume.

Retention must distinguish governance evidence from replay-prevention/idempotency state, session-security state, source evidence and personal data. A hash chain is not a justification to retain personal data indefinitely. Privacy erasure, legal holds, retention expiry, evidence minimisation and whether an event can retain a non-identifying tombstone require a separate privacy/legal decision. Do not embed raw source records or unnecessary personal data in immutable events.

## 8. Required verification before implementation approval

A future implementation proposal must include automated tests and independent review for:

- cross-tenant isolation under real PostgreSQL RLS and runtime-role privileges;
- direct event update/delete/truncate denial and owner/runtime-role separation;
- concurrent approvals/revocations and sequence allocation;
- duplicate command replay with identical payload;
- idempotency-key reuse with a different payload;
- connection loss before commit, during commit and after commit acknowledgement;
- primary outage and lagging-replica rejection during uncertain-commit recovery;
- reviewer/proposer/revoker separation and revoked authority;
- policy revocation racing with activation or measurement;
- chain tampering, full-chain rewrite, witness outage and stale checkpoint;
- restore to an older backup and security-epoch mismatch;
- retention, privacy erasure and evidence-reference revocation behaviour.

Unit tests over an in-memory repository are not sufficient evidence for these properties.

## 9. Explicit non-goals and release gates

This proposal does not authorise:

- a database migration or persistence adapter;
- a production writer, authenticated route or user interface;
- a provider-specific lifecycle policy;
- automatic policy activation or evaluator integration;
- source connector access or customer-data processing;
- a claim of tamper-proof storage or operational readiness.

Implementation remains blocked pending approval of the relevant session-security decisions (including independent control plane, key custody, restore epoch, authority model, persistence/step-up transaction and retention), privacy/data-governance review, database threat review and an explicit implementation decision. Source-specific golden fixtures and metric-level policy review remain independent M1 blockers.

**Current status:** Design proposal only. The pure-domain validators are implemented and CI-tested; durable governance, trusted authority, policy activation and operational use are not implemented or verified.


## 10. Implemented command-envelope validation boundary

A pure-domain command contract now exists at `apps/platform/src/domain/moat-lifecycle-command.mjs`. It creates a deterministic request digest bound to tenant, command type, actor, versioned canonical payload and opaque idempotency key. It resolves an existing receipt as absent, exact replay or key-reuse conflict, and classifies uncertain commit outcomes so an unresolved result is never retried with a new key. Canonical payload handling normalises Unicode, rejects unsupported values and bounds payload size/depth.

This is a validation contract only. It does not authenticate the actor, establish command authority, read a database, persist receipts, enforce uniqueness or perform commit recovery. A caller must obtain receipt state from the authoritative primary and implement the transactional guarantees in sections 3–5. The module's in-memory outputs are not evidence of durable idempotency or exactly-once execution.


## 11. Command-envelope integrity hardening

The pure-domain command-envelope implementation now revalidates the complete envelope before receipt resolution. It recomputes the request digest from the tenant, command type, actor and canonical payload rather than trusting a caller-provided digest. The canonical payload is deeply frozen, object keys are normalised and sorted after Unicode normalisation, duplicate normalised keys are rejected, and prototype-sensitive keys are preserved as ordinary data. Sparse arrays, custom array properties, symbols, non-enumerable properties and unsupported values are rejected.

Receipt timestamps now require strict calendar validity, explicit timezone and supported precision, including correct handling of early calendar years. Envelope and receipt validation rejects symbol and non-enumerable fields as well as unexpected enumerable fields. The uncertain-commit classifier validates replay results and requires an explicit boolean for primary-read authority.

Regression tests cover forged digests, altered payloads, unexpected envelope fields, mutation attempts, Unicode key canonicalisation, prototype-sensitive keys, sparse arrays, invalid offsets/timestamps and malformed replay outcomes.

These are pure-domain input-integrity controls only. They do not authenticate command actors, prove authority, establish the trustworthiness of a database receipt, or provide durable exactly-once execution. Those properties still require the transactional persistence and independent security controls described above.

The uncertain-commit classifier now also validates the complete receipt-resolution envelope and exact replay-result shape. Unexpected, symbol and non-enumerable properties are rejected, and the primary-read-authority flag is type-checked for every outcome rather than only the absent-receipt branch. This prevents callers from smuggling ambiguous state into the classifier through extended in-memory objects. It still cannot establish that a purported primary read was actually performed against the authoritative database; that guarantee belongs to the future repository adapter and its deployment topology.
