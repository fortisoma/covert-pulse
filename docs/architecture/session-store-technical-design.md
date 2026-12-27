# COVERT PULSE session-store technical design

**Status:** Proposed technical design for review; not approved for implementation.
**Scope:** Provider-neutral server-side browser session persistence and verification.
**Related records:** [Session lifecycle contract](./session-lifecycle-contract.md); [session security policy decision record](./session-security-policy-decision-record.md).
**Identity provider/protocol:** Deliberately undecided.
**Implementation status:** Design only. No session schema, store, issuer, verifier or authenticated route is implemented or authorised by this document.

## 1. Design objectives

The session store must provide a small, explicit security boundary for opaque browser credentials. It must:

- Make server-side state authoritative for session validity, expiry, generation and revocation.
- Persist only keyed token digests, never raw bearer credentials.
- Bind a session to a verified external `(issuer, subject)` identity without embedding identity or tenant authority in the cookie.
- Make activity, rotation, logout and revocation safe under concurrency.
- Keep session persistence isolated from customer business data and the ordinary application database role.
- Fail closed on store outages, ambiguous commits, restore uncertainty and malformed state.
- Preserve current active-membership and database-authoritative role checks on every protected request.
- Support scoped, single-use step-up authorisations without allowing step-up to renew a session.

This design does not choose a provider, claim a NIST assurance level, approve policy values, define production infrastructure or authorise customer-data processing.

## 2. Proposed logical components

1. **Provider adapter (future):** completes the selected identity protocol and returns a validated immutable issuer/subject pair plus authentication context. It is not part of the session store.
2. **Session issuer (future):** generates an opaque credential, derives its keyed digest, and asks the store to create the session transactionally. It returns the raw credential only after durable creation.
3. **Session verifier (future):** strictly parses the token envelope, selects one key by its non-secret key identifier, derives the digest, and calls one atomic store operation to validate the credential and record qualifying activity.
4. **Session repository (future):** exposes narrow transactional operations. It does not expose arbitrary SQL or raw database handles to route handlers.
5. **Step-up authorisation service (future):** converts verified recent authentication into a short-lived, action-scoped, single-use grant.
6. **Security operations (future):** revoke sessions, manage retention, rotate keys and perform restore fencing through separately authorised, audited procedures.

The existing authenticated-request boundary remains the HTTP composition seam. It must not be wired to an unimplemented or permissive verifier.

## 3. Logical data model

The following is a logical model, not approved SQL or a migration. Exact names, types, indexes, partitioning and schema ownership require implementation review.

### 3.1 Session family

One family groups credential generations that belong to the same authenticated session lineage.

Suggested fields:
- Internal random family identifier.
- Immutable issuer and subject reference (or a stable internal identity reference derived from them).
- Current generation number.
- Family status: active or revoked.
- Created timestamp, absolute expiry, revoked timestamp and non-secret revocation reason category.
- Optional restore/security epoch captured at issuance.

Invariants:
- A family has one current generation at a time.
- Revocation of a family invalidates every credential generation in it.
- Family identity cannot be reassigned to another issuer/subject.
- Absolute expiry is fixed at initial authentication and cannot be extended by activity, renewal or step-up.
- Family IDs are random identifiers, not bearer credentials.

### 3.2 Session credential generation

One row represents one token generation.

Suggested fields:
- Internal random credential-row identifier.
- Family identifier and generation number.
- Token format version and digest-key identifier.
- Keyed digest of the random token secret.
- Status: current, superseded or revoked.
- Issued timestamp, last qualifying activity timestamp and idle expiry.
- Absolute expiry copied from the family for efficient enforcement.
- Superseded/revoked timestamps and replacement generation reference where applicable.
- Non-secret creation/revocation reason categories.

Invariants:
- Unique constraint on (family, generation).
- Unique constraint on (key identifier, token digest).
- Raw token secret is never stored.
- Superseded credentials are never accepted as fallback.
- A token digest is not returned to application code, logs or telemetry.
- Token key identifiers are strictly parsed selection hints; unknown or retired IDs fail closed without trying other keys.

### 3.3 Step-up authorisation grant

Suggested fields:
- Random grant identifier.
- Internal user reference and immutable external identity reference.
- Session family identifier and exact current generation.
- Action code and resource scope (for example, one export operation for one tenant and bounded resource set).
- Authentication method/context and verified-at timestamp.
- Grant creation and short expiry timestamps.
- Status or consumed timestamp, plus an idempotency/reference to the authorised operation.
- Non-secret audit correlation identifier.

Invariants:
- A grant is bound to one user, one session generation, one action and one resource scope.
- It cannot be transferred to another session, tenant, action or resource.
- It is short-lived and single-use.
- It does not change session idle or absolute expiry.
- The protected operation rechecks current membership and authorisation independently of the grant.
- A stale generation, revoked family, expired session or consumed grant invalidates the grant.

### 3.4 Session security event

Suggested fields:
- Event identifier and trusted event timestamp.
- Event type, actor reference, target family/credential reference.
- Reason category, outcome and non-secret correlation identifier.
- Optional bounded metadata from an allowlist.

Never store raw tokens, token digests, provider secrets, recovery secrets, complete provider assertions or unnecessary personal data. Detailed audit retention and replay-prevention-state retention are separate controls; a compact tombstone or generation record may need to outlive detailed event records.

### 3.5 Restore/security epoch

A restore-fencing mechanism is required before production use. A database-local counter alone is insufficient if the same database backup can roll it backwards.

Proposed model:
- Maintain a monotonically advancing session-security epoch in a control plane that is not rolled back with the session database, or use an equivalent independently durable revocation/key-generation mechanism.
- Stamp new session families with the active epoch.
- The verifier rejects sessions from any epoch other than the current externally authoritative epoch.
- If the authoritative epoch cannot be read, authentication fails closed.
- The exact control plane and its availability/security model remain implementation decisions.

This is a deliberate invalidation mechanism for recovery events, not a substitute for ordinary per-session revocation.

## 4. Token format and cryptographic handling

The session lifecycle contract requires a strictly parsed, versioned opaque envelope containing a non-secret key identifier and a random secret with at least 256 bits of cryptographic entropy.

Before implementation, specify and test:
- Exact version prefix and separator grammar.
- Key-ID character set, maximum length and canonical representation.
- Secret encoding and exact decoded length.
- Total maximum token length.
- Rejection of duplicate separators, whitespace, padding, non-canonical encodings, truncation and unexpected characters.
- Constant-time digest comparison where applicable.
- Digest algorithm and key derivation parameters after cryptographic review.
- Active, overlap, retirement and emergency-compromise key lifecycle.

Verification selects exactly one digest key from the parsed key identifier. It must not trial all historical keys. Unknown or retired key IDs return the same generic unauthenticated response as other invalid credentials. Digest keys remain outside the database and source control, held by a managed key/secret service selected in a separate decision.

## 5. Transaction and concurrency design

All state transitions must be conditional and transactional. The repository should expose semantic operations, not read-then-write primitives that allow callers to bypass concurrency rules.

### 5.1 Verify and record activity

A single operation must:
1. Locate the credential by key identifier and keyed digest.
2. Lock the family and credential in a consistent lock order, or use a rigorously specified compare-and-swap strategy.
3. Confirm the family and credential are active and that the credential is the current generation.
4. Confirm issuer/subject binding and restore/security epoch.
5. Check idle and absolute expiry using trusted server time.
6. Confirm that any required provider-revocation state is acceptable under the approved provider policy.
7. Advance last-activity monotonically and calculate idle expiry without exceeding absolute expiry.
8. Commit before returning a verified identity.

If logout, revocation, rotation or expiry wins the race, verification must fail. A stale activity write must never reactivate a credential or overwrite a revocation. If activity write throttling is later approved, its maximum interval and idle-expiry precision must be explicit and tested.


### 5.1.1 Authentication linearization and in-flight revocation

The successful verify-and-record-activity transaction is the authentication linearization point. It must commit only after confirming the presented credential is current, active, non-revoked, within both expiry bounds, bound to the expected identity and acceptable under the current restore/security epoch. The verifier returns the identity only after commit.

Verification and revocation must serialize against the same authoritative family/generation state:
- If revocation commits first, verification returns unauthenticated.
- If verification commits first, that request is authenticated as of that linearization point. A later revocation blocks subsequent verification but does not inherently cancel application work already in flight.
- The application must define bounded in-flight request behaviour. Long-running, queued or deferred work must revalidate authority at execution time.
- Tenant membership and business role remain independently rechecked inside each protected business transaction.
- A step-up-protected high-impact operation must validate and consume its grant against the exact current session family and generation at the operation boundary. Revocation or generation replacement before consumption makes the grant unusable.
- Where session state and the business mutation do not share an approved atomic transaction, use the reviewed durable action-intent/idempotency protocol. Do not imply cross-store atomic revocation or retroactive cancellation.

This definition prevents two unsafe assumptions: that a revocation racing after a successful verification can retroactively stop arbitrary application code, and that a request principal may be reused indefinitely after the request boundary.

Required concurrency tests must force both serial orders (revoke-before-verify and verify-before-revoke), assert that no verification linearized after revocation succeeds, and prove that a stale step-up grant cannot authorise a mutation after its bound generation is revoked or superseded.

### 5.2 Rotation

Rotation must be one atomic family-generation transition:
1. Lock or compare-and-swap the family at the expected current generation.
2. Verify current credential and expiry.
3. Insert the next generation with a new random secret digest.
4. Mark the prior generation superseded.
5. Advance the family current generation.
6. Commit.
7. Only after durable commit, issue the replacement cookie.

Only one concurrent request may win. A loser receives a conflict outcome and must not issue a cookie. An uncertain commit must not issue a replacement token; the caller must resolve state through a safe re-read/recovery operation that never accepts the superseded token as a fallback. Reuse of a confirmed superseded credential invokes the approved replay response.

### 5.3 Logout and revocation

Logout and revocation must serialize against activity and rotation through the same family/credential state boundary. Once revocation commits, all later verification attempts fail regardless of a stale browser cookie or delayed provider logout.

Operations should include:
- Revoke current credential/family.
- Revoke all families for an issuer/subject.
- Revoke families selected by an authorised security administrator.
- Advance the global restore/security epoch when a controlled recovery procedure requires invalidating all extant sessions.

Administrative operations require explicit authority, reason capture, audit and least privilege. Provider logout redirects are not a revocation mechanism.

### 5.4 Step-up grant consumption

The step-up service must bind the grant to the exact user, session generation, action and resource scope. Consumption must be conditional on:
- Grant not expired or previously consumed.
- Session family and generation still current and active.
- User identity unchanged.
- Requested action and resource exactly within the grant scope.
- Current tenant membership and business authorisation still valid.

Where grant storage and the protected business mutation share one transactional database boundary, consume the grant and commit the protected mutation in the same transaction. Where they do not share an atomic transaction, do not claim atomic single-use semantics: design a durable action-intent/idempotency protocol with explicit reservation, completion, retry and reconciliation states, then security-review it before use. Never solve a cross-store atomicity gap by making grants reusable.

**Privilege-boundary constraint:** Sharing a PostgreSQL database or cluster does not, by itself, make this operation safe or executable under the proposed role separation. The session runtime role must not gain general access to business tables, and the business runtime role must not gain general access to session tables. If a single transaction is required, the implementation must provide a narrowly scoped, security-reviewed transaction coordinator or database function with fixed operations, pinned `search_path`, explicit actor/action/resource validation, least privilege and dedicated negative tests. Do not solve the atomicity requirement by merging the two runtime roles or granting either role broad cross-domain access. If that constrained coordinator cannot be justified, use the durable action-intent/idempotency protocol and document its consistency and recovery semantics.

## 6. Database and service privilege boundaries

Proposed separation:
- Dedicated session schema or persistence boundary.
- Dedicated schema owner/migration role that is not used by the application at runtime.
- Dedicated session runtime role with only the required session-table and narrowly scoped function privileges.
- Separate security-operations role for revocation/retention operations, with controlled access and audit.
- Ordinary business runtime role must not read or modify session records or digest material.
- Session runtime role must not read or modify customer business tables.
- No runtime role may own protected tables, bypass RLS, inherit elevated roles or create roles/databases.
- No broad PUBLIC grants; default privileges must be reviewed.
- Database connections must use TLS where supported, bounded timeouts and safe pool limits.

The existing business-data runtime role guard is not proof of the future session-store privilege model. Add independent catalog-level privilege assertions and negative integration tests for the new roles. Review SECURITY DEFINER functions, search_path pinning, object ownership, extension privileges, default privileges and backup access.

### 6.1 Authoritative identity and membership reads

The membership directory is part of the request's authorization boundary. A membership removal or role downgrade must be effective on the next protected request, so the read must observe committed authoritative state. Do not route this lookup to an asynchronous replica, stale cache or eventually consistent projection unless a separately reviewed consistency/fencing protocol proves that it cannot return a revoked membership as active.

The adapter must document its read linearization point, read-after-write behaviour, failover routing, stale-connection rejection, outage behaviour and the evidence that the responding database is the authoritative writer. A generic pool query or a successful `pg_is_in_recovery() = false` check alone does not prove unique-leader safety, fencing or linearizable failover. The existing primary-read helper is a limited same-connection primary check; it is not a substitute for provider/topology evidence and must not be represented as complete HA authority.

If authoritative membership state cannot be established, deny the request with a controlled service-unavailable outcome rather than falling back to stale data. Tests must show that a committed membership removal and role downgrade are denied on the next request across connection reuse, failover, replica lag, stale routing and authority outage. These are future provider-backed acceptance tests; no production topology or membership-read route is selected here.


## 7. Backup, restore and disaster recovery

A restored session database can reintroduce sessions that were revoked after the backup. This is a security risk, not merely a data-consistency issue.

Proposed restore gate:
1. Disable authenticated traffic and session issuance before restoring session persistence.
2. Restore into an isolated environment; do not expose it to application traffic.
3. Advance the independently durable session-security epoch or rotate to a new digest-key generation that invalidates all credentials from the restored state.
4. Reconcile identity/provider revocation events and security incidents using independent records where available.
5. Verify epoch authority, key availability, schema version, privilege grants, replay tombstones and audit integrity.
6. Run session-store and tenant-boundary security tests.
7. Obtain explicit operational/security approval before re-enabling authentication.
8. Record the restore, invalidation and approval events without recording credentials.

If the independent epoch or key authority is unavailable or its state is uncertain, keep authentication disabled. Recovery time objectives must never override this fail-closed rule. Backup access itself is privileged and must be logged and reviewed.

## 8. Failure and idempotency outcomes

Repository operations should return typed, bounded outcomes such as:
- `verified`
- `unauthenticated` (invalid, expired, revoked, superseded, unknown key)
- `conflict` (stale generation or concurrent state transition)
- `unavailable` (store or key service unavailable)
- `integrity_failure` (malformed or inconsistent persisted state; externally generic)
- `forbidden` (authenticated actor lacks administrative authority)

Do not expose internal database errors, key identifiers, digests or account-existence signals to the browser. Do not map infrastructure outage to invalid credentials. Use stable internal error codes and generic external responses.

Create/revoke/rotate operations that may be retried need idempotency keys or durable operation identifiers. Idempotency records must be scoped to the authenticated actor and operation, have bounded retention, and prevent duplicate issuance or inconsistent double revocation. An uncertain commit must be resolved from durable state, not guessed from a timeout.

## 9. Retention and deletion

Define separate schedules for:
- Active session records.
- Expired/revoked credential generations.
- Family revocation and replay-prevention tombstones.
- Step-up grants and consumed-grant markers.
- Detailed session lifecycle audit events.
- Operational metrics and security incident holds.

Deletion must not remove information required to reject a credential that could still be valid or replayed. Replay-state retention is based on the maximum credential validity and threat model, not the detailed audit retention period. Incident/legal holds and backup expiry require separate handling. Retention values remain open pending privacy/legal review.

## 10. Acceptance and verification plan

Before implementation is accepted, tests must cover at least:

1. Strict canonical token parsing, bounded length, entropy generation and unknown/retired key identifiers.
2. Digest-only persistence and absence of token/digest material in logs, traces, errors, audit and support interfaces.
3. Correct issuer/subject binding and resistance to email/tenant/role substitution.
4. Independent idle and absolute expiry, including no expiry reset on step-up.
5. Atomic activity updates racing against expiry, logout, revocation and rotation.
6. Exactly one winner under concurrent generation rotation.
7. Uncertain-commit recovery without issuing an uncommitted or superseded token.
8. Replay of a superseded generation and approved family response.
9. Current-session, family, all-identity and administrative revocation.
10. Step-up grant binding, expiry, single-use, resource/action scope and replay rejection.
11. Correct current membership/role rechecks for every protected business operation.
12. Session-store role cannot access business tables; business runtime role cannot access session tables.
13. Catalog checks for ownership, grants, inheritance, PUBLIC access, SECURITY DEFINER functions and default privileges.
14. Store/key-service outage, malformed rows, integrity failures and ambiguous outcomes all fail closed.
15. Restore of an old backup invalidates all pre-restore sessions through the independent epoch/key mechanism.
16. Retention jobs preserve replay-prevention state for its full approved window and respect incident holds.
17. Full CI, PostgreSQL integration tests, operational recovery exercise and independent security review.

A green unit-test suite alone is not evidence of production readiness. Verification must include real PostgreSQL concurrency tests and a controlled restore/recovery exercise in a non-production environment.

## 11. Decisions and approvals still required

The following remain explicitly open:
- Identity provider and protocol.
- Final session lifetime, MFA/step-up and rotation policy.
- Store technology, schema and deployment boundary.
- Exact digest construction and key service.
- Activity-write cadence and locking strategy.
- Cross-store step-up action protocol, if required.
- Privileged-role and protected-action inventory.
- Provider revocation semantics and reconciliation.
- Restore/security epoch authority and disaster-recovery runbook.
- Retention, legal basis and incident-hold process.
- Operational owners, alerting and recovery objectives.

Each decision requires an accountable approver, rationale, date and version in the relevant ADR or policy record. This design does not approve those decisions by implication.

## 12. Status

**Proposed design only.** No session-store implementation, provider selection, migration, production configuration or customer-data processing is authorised.

**Status doctrine:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
