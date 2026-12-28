# Retention review persistence and approval contract

**Status:** Proposed engineering contract. Not an approved retention policy, production persistence design, or authority to erase or pseudonymise data.

## 1. Purpose and safety boundary

The retention evaluator is a pure, non-destructive component. This contract defines how its result may be recorded and independently reviewed across requests and process restarts.

The persistence layer may store review candidates and human decisions. It must not execute deletion, pseudonymisation, payment-ledger mutation, audit-history mutation, or legal-hold changes.

An approval in this workflow means only **the candidate may proceed to a separately authorised execution-design/review stage**. It is not a deletion instruction, execution token, database permission, or grant of authority to a worker.

No retention duration is selected here. Unapproved, absent, expired, or mismatched policy data must never produce a review candidate.

## 2. Record model

### 2.1 Retention review candidate

Persist a minimised, immutable snapshot containing:

- reviewId: opaque, stable identifier.
- tenantId: server-derived tenant boundary.
- recordRef: opaque reference, never a contact detail or free-text value.
- recordClass and purpose: controlled classification values.
- recordVersion: source-record version observed by the evaluator.
- policyId, policyVersion, and policyDigest: exact approved policy identity.
- evaluationId, evaluatorVersion, and evaluatedAt.
- dueAt and candidateAction from the evaluator.
- legalHoldEvidenceRef and restrictionEvidenceRef, where supplied by trusted adapters.
- status, version, createdAt, and updatedAt.

Do not persist names, email addresses, telephone numbers, enquiry summaries, task descriptions, quote/invoice references, payment references, or arbitrary source-record payloads in this workflow.

The candidate snapshot records what was evaluated; it does not become a substitute for re-reading authoritative source state before any later action.

### 2.2 Review decision

Persist each decision with:

- stable decisionId supplied by the trusted caller for retry safety;
- reviewId, tenantId, and expected review version;
- decision (approve or reject);
- authenticated human reviewer identity and role provenance;
- original proposer identity;
- rationale and governed evidence references;
- decision timestamp and resulting review version.

The reviewer must be independent of the proposer. Machine actors, anonymous callers, browser-supplied principals, and caller-supplied tenant identity are not valid authority.

### 2.3 Append-only event

Append a controlled event for candidate creation, approval, rejection, supersession, or cancellation. Events contain opaque IDs, controlled event types, versions, actor references, timestamps and evidence references only. They must not duplicate customer content.

## 3. Repository transaction contract

A future tenant-scoped transaction adapter must expose the equivalent of:

- insertRetentionReview(candidate)
- getRetentionReviewForUpdate(reviewId)
- resolveRetentionReview(reviewId, expectedVersion, resolution)
- findRetentionDecisionById(decisionId)
- appendRetentionEvent(event)

The names are proposed interface requirements, not claims that these methods or a production adapter exist.

The governance service also requires two trusted adapter callbacks. Both receive the active tenant transaction (`tx`) and must perform their authoritative reads through that same transaction; opening a separate connection or relying on caller-supplied state would reintroduce a check-then-write race. `verifyEvaluation` must return a structured attestation built from authoritative tenant, source-record, approved-policy, taxonomy, legal-hold and restriction reads, together with a server-side evaluator result. The service persists only fields from that attestation, never caller-supplied record versions, classes, purposes, policy digests or evidence references. The attestation must bind policy status, record class, purpose, policy identity/version and approval evidence to the evaluated record. Unknown or unapproved classes fail closed. `verifyCurrentReview` must re-read and compare the source-record version, policy identity/digest, taxonomy approval, legal-hold state and restriction state before a new decision is accepted, again through the active transaction. A stale candidate is rejected for reevaluation; a previous approval cannot carry across changed state.

The adapter must guarantee:

1. Tenant scope is derived from a verified server-side principal and enforced in the database transaction; every lookup and write is tenant-scoped.
2. Candidate insertion and its event append are atomic.
3. Decision persistence, candidate resolution and event append are atomic.
4. Review rows are locked or updated with an optimistic version predicate; concurrent decisions cannot both win.
5. A uniqueness constraint scopes decision IDs to the tenant and prevents duplicate decisions.
6. A transaction rollback leaves no partial candidate, decision or event.
7. An uncertain commit is resolved by reading the stable decision ID in a new authenticated transaction; the caller must not blindly repeat a different decision.
8. Cross-tenant identifiers return no record and disclose no existence information.

The exact SQL schema, indexes, RLS policies, database roles and authenticated database identity dependency require a separate reviewed migration design. No migration is authorised by this document.

### 3.1 Tenant-scoped decision lookup and uniqueness

`findRetentionDecisionById(decisionId)` is invoked only on a transaction opened for the authenticated principal. Its implementation must query by **both** the principal-derived tenant ID and the decision ID; it must never perform an unscoped global lookup and then return or compare another tenant's row. The same composite scope applies to the decision uniqueness constraint: `UNIQUE (tenant_id, decision_id)`. Reuse of the same opaque decision ID in a different tenant is independent and must not reveal whether another tenant has used it. Within one tenant, an exact retry returns the original decision and altered content returns a generic idempotency conflict without returning stored decision content.

The decision index must be written atomically with the review resolution and append-only event. The transaction adapter must use the authenticated transaction context for lookup, insertion and conflict handling; application-side tenant predicates alone are not a substitute for database-enforced tenant isolation.

## 4. Decision and idempotency rules

- Only a pending review can receive its first decision.
- Approval and rejection are mutually exclusive terminal decisions for that review version.
- Repeating the exact same decision with the same decisionId, reviewer, decision, rationale and evidence returns the original result without appending a second event.
- Reusing a decisionId with altered content fails with an idempotency conflict.
- A different decision ID after a terminal decision fails with REVIEW_ALREADY_DECIDED.
- Self-review fails closed.
- A stale expected version fails with a version conflict.
- If policy version, record version, classification, purpose, restriction state or legal-hold state changes, the candidate must be superseded and reevaluated. Approval cannot carry across changed source state.
- Approval never grants an executor permission. A future execution stage would require a new explicit authority model, fresh hold/restriction checks, exact record scope, separation of duties, idempotency, audit evidence and a separate approval gate.

## 5. Legal holds and restrictions

A candidate cannot be created when legal-hold state or restriction state is absent, ambiguous, stale or unauthenticated.

An active legal hold blocks review. A released hold is accepted only when the trusted source supplies a hold ID, attributable releasing actor, valid effective release timestamp and traceable release-decision evidence. Missing or malformed release evidence blocks the candidate.

A hold created or reinstated after candidate creation invalidates the candidate. Any later execution-stage design must re-check the authoritative hold and restriction state immediately before acting; a previous review decision is not a waiver.

Hold creation, scope change and release remain separate human-governed operations. This workflow does not manage legal holds.

## 6. Protected record classes

The initial contract must explicitly exclude immutable payment-ledger entries and append-only security/audit events from automated erasure or pseudonymisation candidates.

A future policy may identify narrowly scoped identity mappings or redundant copies for separate review, but it must not mutate or delete the underlying financial/audit evidence through this workflow. Financial corrections remain compensating events, not edits to historical ledger entries.

The protected-class list must be centrally versioned and fail closed. Unknown record classes are ineligible.

## 7. Operational lifecycle

Proposed candidate lifecycle:

1. pending_review — evaluator has identified a candidate; no action is authorised.
2. approved_for_next_stage — independent human review approved only progression to a separately governed stage.
3. rejected — reviewer declined the candidate.
4. superseded — source, policy, hold or restriction state changed; a new evaluation is required.
5. cancelled — authorised cancellation; no action is performed.

There is deliberately no delete_pending, delete_authorised, deleted or pseudonymised state in this increment. Those require a separate approved execution architecture.

## 8. Acceptance gates before persistence implementation

- Approved record-class taxonomy and protected-class registry.
- Approved purpose and lawful-basis mapping.
- Approved retention policy governance and approver roles.
- Approved legal-hold source of truth and release authority.
- Verified tenant-principal and authenticated database-session boundary.
- Reviewed tenant-scoped schema, RLS, least-privilege grants and append-only event design.
- Concurrency, replay, uncertain-commit, restore and cross-tenant tests.
- Data minimisation and operational logging review.
- Independent security/privacy review.

Until these gates are met, the evaluator remains a non-destructive in-process contract. No background worker, scheduler, database deletion permission, production migration, or real customer-data processing is authorised.