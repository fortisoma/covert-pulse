# COVERT PULSE provider-neutral session lifecycle contract

**Status:** Proposed contract; not an implementation or approval to enable authentication.
**Scope:** Server-side browser sessions for the Contractor Growth Platform.
**Identity provider:** Deliberately undecided.
**Related code:** `apps/platform/src/infrastructure/tenant-principal.mjs`, `authenticated-request-boundary.mjs`, `authenticated-route-handler.mjs`.

## 1. Purpose and boundary

Define the security behaviour required of a future session adapter without selecting an identity provider, adding provider dependencies, issuing sessions, provisioning a session database, or enabling customer access.

The existing request boundary accepts an opaque session cookie and delegates verification to an injected `sessionVerifier.verify(token)`. The verifier must return a verified identity (`issuer`, `subject`) and an expiry in Unix epoch milliseconds only after it has established that the server-side session is valid, active and not revoked. The tenant-principal resolver then obtains the internal user, tenant and role from the active PostgreSQL membership directory.

A valid identity session is not tenant authority. Every request still requires active membership for the selected tenant, and the database repository independently rechecks membership and role inside tenant transactions.

That transaction check must also be concurrency-safe against membership revocation, role downgrade and tenant suspension. A plain initial read followed by business work is not sufficient: a concurrent authority change must not take effect while an already-authorised transaction continues on stale authority without a defined ordering. The implementation must establish a serialisation boundary shared by protected tenant transactions and the corresponding authority-change operations (for example, a narrowly scoped row-locking protocol or an equivalently proven database mechanism). The exact mechanism must respect least-privilege grants; do not grant broad membership-table write privileges merely to obtain row locks. If the required lock cannot be acquired or its outcome is uncertain, the business transaction must fail closed. The acceptance test must demonstrate both orderings: an in-flight transaction that has acquired authority first completes before revocation commits, while a revocation that commits first causes the subsequent transaction to reject.

The request-boundary resolver must also re-check the verifier-returned effective expiry after the membership lookup and immediately before returning a trusted principal. This prevents a slow membership query from carrying a session past its expiry into the protected route. The expiry boundary is exclusive: `expiresAt <= trustedNow` is expired. A clock failure or invalid clock reading at either check fails closed as an authentication-service availability error. The second trusted-time reading must not be earlier than the first; a backwards clock movement during principal resolution is treated as unavailable rather than allowing time validity to be extended.

**Authoritative membership-read consistency:** The active-membership lookup is an authorization decision, not an eventually consistent convenience read. It must observe committed membership removals and role changes before returning a trusted principal. The production adapter must use a proven authoritative read path with the required read-after-write/linearizable semantics; it must not use an asynchronously replicated read replica, stale cache or fallback snapshot unless an independently reviewed protocol proves the same revocation guarantee. If the authoritative read path cannot be established, authentication fails closed as unavailable. The current direct `pool.query` membership adapter is a composition seam and does not, by itself, prove primary identity, unique-writer fencing or linearizable failover behaviour.


### 1.1 Candidate PostgreSQL serialization protocol (design evaluation only)

The current repository performs an ordinary active-membership SELECT inside the tenant transaction. The runtime role has SELECT but deliberately has no INSERT, UPDATE or DELETE privilege on `tenant_memberships`; the identity-directory SECURITY DEFINER function is read-only. Consequently, adding `SELECT ... FOR UPDATE` to the runtime query is not an acceptable shortcut: PostgreSQL row-locking reads require update privilege, and broadening the runtime grant would violate the existing privilege boundary.

A candidate that preserves that boundary is a transaction-scoped advisory-lock protocol, subject to database-specific review and real PostgreSQL acceptance tests:

1. Every protected tenant transaction acquires a shared transaction-level advisory lock for the tenant authority scope, then a shared transaction-level advisory lock for the exact (tenant, user) membership scope. Both locks are acquired before reading membership or tenant status and are held until commit/rollback. Shared membership locks allow concurrent requests by the same user while still conflicting with an authority mutation.
2. Every membership status/role mutation (revoke, suspend, reactivate, role change) runs only through a narrowly scoped privileged database function. That function acquires the exclusive transaction-level lock for the same (tenant, user) membership scope before changing the row and commits the change in the same transaction. The ordinary runtime login receives EXECUTE only on the protected-transaction authorization function; it receives no membership-table mutation privilege.
3. Tenant suspension/reactivation runs only through a separate narrowly scoped privileged function. It acquires the exclusive tenant authority lock, which conflicts with the shared tenant lock held by every protected transaction for that tenant.
4. The protected-transaction function should combine shared-lock acquisition and the authoritative active-membership/tenant-status read into one SECURITY DEFINER operation, returning only the minimum trusted role/authority result. This prevents callers from accidentally separating the lock from the read. Membership and tenant mutation functions must acquire their exclusive lock before the corresponding write; functions touching both scopes follow the same tenant-then-membership order. Function owners, EXECUTE grants, search_path, row_security behaviour and audit attribution require independent privilege review. Lock waits have bounded statement/transaction deadlines; timeout, deadlock, connection loss or uncertain outcome fails the protected operation closed.
5. Lock keys are derived by one reviewed, immutable SQL helper/definition shared by the transaction and mutation paths. Any hash collision may cause unnecessary serialization but must never produce different keys for the same authority scope. Namespace separation, key derivation, PostgreSQL-version stability and collision/DoS considerations require explicit review.

This protocol defines the intended ordering: a protected transaction that obtains its locks first may finish before the authority mutation commits; if the revocation or suspension commits first, the subsequent protected transaction obtains the locks and reads the new inactive/changed authority, then rejects. It does not retroactively cancel a transaction that already acquired authority. Long-running/deferred work must revalidate when execution begins.

### Alternative evaluated: database row-lock gate under a dedicated function owner

A second candidate may be simpler and stronger than advisory locks for this schema: a narrowly scoped `SECURITY DEFINER` function owned by a dedicated `NOLOGIN` authority-lock role. The function would acquire PostgreSQL row-level `FOR SHARE` locks on the tenant row and then the (tenant, user) membership row, in that fixed order, and return only the active status and authoritative role needed by the repository. The caller invokes it inside the same business transaction before any protected read/write. The row locks remain held until commit/rollback. Concurrent protected transactions can hold compatible shared row locks; ordinary privileged UPDATE/DELETE operations on either authority row conflict automatically and wait.

To preserve least privilege, the function owner would receive only the required SELECT columns and narrowly scoped UPDATE privilege on dedicated inert lock-version columns (one on tenants and one on tenant_memberships), solely because PostgreSQL row-locking SELECT clauses require UPDATE privilege on at least one column of each locked table. The function would not update those columns. The owner would be NOLOGIN, non-superuser, BYPASSRLS only if required for the fixed lookup, have no membership in the runtime role, own no application tables, and own only the fixed reviewed function. PUBLIC EXECUTE would be revoked; only the dedicated runtime role would receive EXECUTE. The runtime role itself would retain no membership or tenant write privileges. Function hardening must include a fixed `search_path`, schema-qualified relations, no dynamic SQL, bounded lock/statement timeouts, safe error mapping, and an explicit row_security policy.

This approach avoids advisory-key derivation and collision analysis, and importantly causes every database UPDATE/DELETE of the protected authority rows to conflict with the in-flight shared row locks, even if the writer is an administrative SQL path rather than a new mutation function. It still cannot protect against a superuser/table owner deliberately disabling or bypassing the protocol; privileged operational access therefore remains a separately governed trust boundary. If an authority change touches both tenant and membership rows, it must acquire them in the same tenant-then-membership order to avoid deadlocks.

### Additional trust-boundary limitation: application-set tenant GUCs are forgeable by the database role

The current policies derive tenant and user context from `current_setting('app.tenant_id', true)` and `current_setting('app.user_id', true)`. The repository sets these values with transaction-local `set_config(..., true)`, which prevents connection-pool context leakage when transactions are correctly managed. However, custom PostgreSQL settings are not an authentication primitive: a SQL client holding the runtime database credentials can itself call `set_config` for these names. Therefore the present RLS design is valuable protection against missing tenant predicates and ordinary application mistakes, but it must not be represented as a hard boundary against arbitrary SQL execution or SQL injection under the shared runtime role. A caller able to execute arbitrary SQL as that role may choose another known tenant/user context, subject to the policy's membership checks.

Before any production/customer-data approval, the threat model must explicitly choose and test the intended boundary. If protection against arbitrary SQL execution under the runtime role is required, evaluate a server-authenticated, tenant-and-user-bound context proof (for example, a keyed signature generated outside PostgreSQL and verified only by a narrowly scoped database function whose key is unavailable to the runtime role), or a materially different database identity/connection architecture. A signature must bind issuer, subject, tenant, role/version, expiry or transaction nonce as appropriate; be non-replayable across principals; fail closed; and avoid exposing the signing key through function definitions, logs, errors, settings or grants. Merely moving the same GUC assignment into a SECURITY DEFINER function does not make caller-supplied identity trustworthy. Do not implement cryptography or change role architecture without a separate design review and approval.

Add adversarial integration tests proving a runtime-role SQL client cannot change tenant/user identity by overwriting GUCs, cannot reuse a valid context proof for another tenant or user, and cannot read or mutate protected records after authority revocation/suspension. Until the selected threat model and tests are complete, describe RLS accurately as defence-in-depth against application query mistakes, not isolation from a compromised runtime credential or arbitrary SQL execution.

### Additional blocker found: tenant suspension is not consistently enforced by RLS

Inspection of migrations 001–006 found that the repository checks `tenants.status = 'active'` before business work, but the RLS policies on several tenant-owned business tables (including enquiries, follow-up tasks, activities, quotes, invoices, payment entries and payment idempotency claims) check active membership without also checking active tenant status. The tenant metadata policy is stricter, but that does not automatically protect direct access to each business table. Consequently, a SQL path using the application role and a matching tenant/user context could still satisfy those business-table policies for a suspended tenant if it bypassed the repository's explicit tenant-status query.

This is a separate defence-in-depth gap from the revocation race. The row-lock gate must not be described as complete if it is only called by `withTenantTransaction`. The design must either (a) make the same authoritative, lock-and-check predicate unavoidable in every protected RLS policy (including both `USING` and `WITH CHECK` where applicable), or (b) remove direct table access and expose only a separately reviewed narrow database API. Any policy function must be tested for SECURITY DEFINER ownership, RLS recursion/bypass, transaction lock lifetime, planner/evaluation behaviour, and lock ordering. It must fail closed on missing or malformed tenant/user context. The runtime role's existing table grants and every SQL access path must be inventoried before claiming full coverage.

Add explicit integration tests proving a suspended tenant cannot read or write every protected table through the runtime role, including direct SQL that does not use the repository; prove active tenant access remains correctly tenant-scoped; and prove suspension/revocation races obey the same transaction ordering. Until those tests pass, tenant suspension enforcement is a blocking authorization gap and the row-lock design remains only a candidate.

The candidate requires a disposable PostgreSQL 16 proof before selection: verify exact `FOR SHARE` privilege requirements with column-level grants; prove two concurrent protected readers proceed; prove membership UPDATE/DELETE and tenant UPDATE wait; prove a committed authority change is observed by the next transaction; prove REPEATABLE READ/serializable snapshot conflicts fail closed; and exercise timeout, deadlock and connection-loss behaviour. Also test RLS interaction and ensure the function cannot be used to read arbitrary identity data beyond its minimal return value. Do not assume the function's SECURITY DEFINER status alone establishes safety.

This is a candidate design, not an approved mechanism. No lock helper, mutation function, role grant, migration, runtime SQL change or revocation endpoint is authorised by this contract update. Before implementation, verify PostgreSQL advisory-lock semantics, privilege ownership and function search paths; ensure only designated security administrators can invoke authority mutations; add audit and idempotency semantics; and run real two-connection race tests for both orderings, tenant suspension, role downgrade, membership revocation, lock timeout, deadlock and connection loss. If those guarantees cannot be established, retain fail-closed behaviour and do not enable customer routes.

## 2. Security invariants

1. **Opaque bearer credential:** Use a cryptographically random opaque token with at least 256 bits of entropy. Do not put user IDs, tenant IDs, roles, permissions or provider claims in it.
2. **Server-side authority:** Session validity and revocation are decided by the server-side session store, not browser state or a self-asserted client payload.
3. **No plaintext persistence:** Persist only a keyed digest of the random token secret, never the raw token. Keep digest keys outside the database and source control. Use a non-secret key identifier in a strictly parsed, versioned token envelope so the verifier can select the correct key without trying every historical key. The envelope grammar, separator rules, key-ID character set and length, secret encoding, canonical encoding rules and total maximum length must be specified and tested before implementation. Reject duplicate separators, padding or alternate encodings unless explicitly part of the approved grammar. The secret portion must retain at least 256 bits of cryptographic entropy. Unknown or retired key identifiers fail closed and return the same generic unauthenticated outcome.
4. **Provider-neutral identity:** Bind the session to the verified external `(issuer, subject)` pair. Never use email as the immutable identity key.
5. **Bounded lifetime:** Enforce idle expiry and absolute expiry. Exact durations remain policy decisions pending risk and usability review.
6. **Revocable:** Support revocation of one session, a session family, or all sessions for an external identity.
7. **Rotation and replay resistance:** Rotate at defined security boundaries. Reuse of a superseded credential must not silently create a fresh session.
8. **Fail closed:** Store outage, malformed records, unknown key IDs, failed integrity checks or ambiguous rotation state deny authentication.
9. **No credential leakage:** Never log, trace, return, email or expose raw tokens, token digests or provider credentials.
10. **No tenant authority in session:** Do not store an authoritative active tenant or application role in the session. Resolve these from current membership on every request.

## 3. Issuance

Issuance is permitted only after a future provider adapter completes the selected protocol's security checks. If OIDC is selected, validate the documented flow including state, nonce, PKCE, issuer, audience/client ID, signature and relevant time claims. Provider and protocol remain an ADR decision.

After successful identity verification:
1. Resolve the stable issuer and subject from validated provider data.
2. Apply account eligibility and any required MFA/step-up policy.
3. Generate a new opaque token with a cryptographically secure random source and at least 256 bits of entropy.
4. Compute a keyed digest using the active server-held digest key; persist the digest, key version and metadata transactionally.
5. Set issued-at, last-activity, idle-expiry and absolute-expiry from server time.
6. Associate the session with a unique family ID and generation.
7. Return the raw token exactly once in the secure cookie.

Do not persist provider authorization codes or access/refresh tokens in the browser session record. Any future provider tokens require a separate encrypted credential store with independent scopes, ownership, rotation and revocation controls.

## 4. Cookie and request transport

The existing cookie baseline is `__Host-cp_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, with no `Domain`. Preserve the `__Host-` requirements and use HTTPS in production. Never expose the raw token to browser JavaScript or place it in local storage, session storage, URLs or rendered page state.

Cookie issuance, renewal and clearing must share one tested policy. On logout or failed renewal, clear the cookie using matching name, path and security attributes.

The current request boundary requires an exact canonical Origin match for state-changing methods and rejects present Fetch Metadata values other than `same-origin`. Preserve these checks. SameSite is not the only CSRF defence. Any cross-origin workflow requires separate design and review, not a weakened boundary.

## 5. Verification contract

The future adapter implements the existing asynchronous shape:

```js
sessionVerifier.verify(token) -> Promise<{
  issuer: string,
  subject: string,
  expiresAt: number // Unix epoch milliseconds; effective session expiry
}>
```

For every call it must validate token-envelope syntax and size; select the indicated key identifier; derive the keyed digest from the random secret; retrieve the matching record; confirm active, non-revoked, non-superseded status; enforce idle and absolute expiry using trusted server time; verify immutable issuer/subject binding and record integrity; and apply the approved provider-revocation policy. Unknown, expired, revoked, malformed and unknown-key tokens must produce the same generic unauthenticated outcome. The key identifier is only a key-selection hint, never identity or authority.

Return only verified issuer, subject and effective expiry. Never return tenant IDs, internal user IDs or application roles as authority. Membership remains the PostgreSQL directory's responsibility.

### 5.1 Idle-time accounting

The implementation must define how successful authenticated activity updates `last_activity_at`. Merely checking an old timestamp without safely recording activity can expire active users; updating it without concurrency controls can accidentally revive a revoked, superseded or expired session.

The store operation that records activity must therefore be atomic and conditional on the same credential still being active, current-generation, non-revoked and within both expiry bounds at the time of the write. It must never extend absolute expiry. A concurrent logout, revocation or rotation must win over a stale activity update. Activity timestamps must be monotonic and derived from trusted server time.

Whether activity is recorded on every request or under a bounded write-throttling interval is an unresolved performance/security policy decision. If throttled, the maximum interval and its effect on idle-expiry precision must be explicit and tested. The verifier's successful result must not be returned until the required activity-state operation has safely completed or the approved policy explicitly defines an equivalent atomic operation.

If provider revocation relies on back-channel events, define delivery authentication, replay protection, retry and reconciliation. Do not claim immediate provider-side revocation if the provider only offers delayed events or bounded-lifetime credentials.


### 5.2 Authentication linearization and in-flight revocation

A successful session-verification operation must have a defined linearization point: the durable commit of the atomic operation that confirms the presented generation is current, active, unexpired and acceptable under the current security epoch, and records any required qualifying activity. Verification must not return an identity before that operation commits.

Session revocation and verification must serialize against the same authoritative family/generation state. If revocation commits first, verification fails. If verification commits first, that request was authenticated at the verification linearization point. A later revocation prevents subsequent verification but cannot, by itself, guarantee cancellation of application work that has already passed the request boundary.

This is an explicit limit, not permission to ignore revocation:
- Protected business operations must still recheck current tenant membership and role inside their business transaction.
- High-impact operations that require step-up must validate and consume a grant bound to the exact current session family and generation at the protected-operation boundary. If revocation or generation change wins before grant consumption, the operation must not proceed.
- If session-state and business mutation cannot be checked atomically within one approved transaction boundary, use the reviewed durable action-intent/idempotency protocol. Do not claim immediate cancellation or atomic revocation across independent stores.
- A request that has already crossed its authentication linearization point may complete only under the application's explicit in-flight request policy. Long-running, queued or deferred work must revalidate the relevant authority when execution begins, rather than inheriting a stale request principal indefinitely.

Acceptance evidence must include both race orderings: revocation commits before verification (verification denied), and verification commits before revocation (the request is identified as already in flight, while every subsequent verification is denied). Also prove that a step-up-protected operation cannot consume a grant after the bound session generation has been revoked or superseded.

## 6. Renewal and rotation

Renewal must not extend the absolute session lifetime. It should occur only under an approved policy, such as when idle expiry approaches and the user remains eligible.

Rotation is an atomic state transition:
1. Validate the current token and lock or compare-and-swap the session-family generation.
2. Create a new random token and digest.
3. Mark the old credential superseded and bind the replacement generation.
4. Commit before returning the replacement cookie.
5. Ensure only one concurrent rotation wins.

A superseded token presented again is a replay signal. The default response is to revoke the affected session family and require fresh authentication. Any bounded concurrency accommodation must be explicitly designed, tested and justified; it must never reactivate an old credential.

Rotate after authentication and policy-defined security events. Password/MFA changes, account recovery, suspected compromise and provider security events should trigger the relevant revocation or reauthentication policy. The event matrix remains to be approved.

## 7. Logout and revocation

- **Current-session logout:** Revoke server-side state before reporting success; clear the browser cookie even if the store reports an error. Never claim revocation succeeded when the store is unavailable.
- **All-sessions logout:** Revoke all active sessions for the verified external identity, subject to authentication and any step-up requirement.
- **Security revocation:** Support revocation by session/family and by issuer/subject for recovery, compromise, membership/security events and incident response.
- **Provider logout:** Treat provider logout and local revocation as separate operations. Local revocation must not depend on a third-party redirect completing.
- **Audit:** Record actor, target reference, reason category and timestamp. Never include raw tokens or token digests.

Revoked sessions must remain unusable if their browser cookie is replayed. Retention and deletion periods for revoked metadata belong in the data-retention policy.

## 8. Session-store adapter boundary

The eventual implementation exposes a narrow interface for: creating a session; finding and validating a session by presented token digest; atomically validating and recording authenticated activity; atomically rotating/superseding a generation; revoking one session or family; revoking all sessions for a verified issuer/subject; and recording lifecycle events without credentials. The interface must make transaction boundaries and conflict outcomes explicit; a caller must not be able to perform a read followed by an unconditional activity update that races with revocation or rotation.

Store operations must be parameterised, transactional for state transitions, timeout-bounded and protected by a dedicated least-privilege database role. Session storage is a security domain and must not receive broad access to customer business tables. Schema, owner, grants, encryption, backup and retention require a separate migration and security review.

## 9. Failure behaviour and observability

- Invalid, expired, revoked, superseded or unknown tokens return the same generic unauthenticated outcome.
- Session-store outage is represented by the verifier using the stable internal error code `SESSION_STORE_UNAVAILABLE`; the resolver maps it to a generic `SESSION_SERVICE_UNAVAILABLE` 503 response. Never fall back to cached or unverified identity. Other unexpected verifier errors must not expose internal details.
- Rotation conflict or uncertain commit outcome must not issue a token until the new state is safely established.
- Rate-limit login, verification, recovery and session-management endpoints without revealing account existence.
- Metrics may count issuance, verification, renewal, replay, revocation and store failures. Logs use non-secret correlation IDs and redacted identity references.
- Audit issuance, rotation, logout, revocation, replay and administrative intervention without credentials.

## 10. Decisions still required

Do not guess or silently fix: identity provider/protocol; idle and absolute lifetimes; renewal threshold and rotation cadence; MFA/step-up requirements; provider revocation guarantees; session-store schema, encryption and key management; concurrent-rotation recovery; retention periods; rate limits and incident thresholds. Each requires an ADR or explicit security-policy approval before implementation.

## 11. Future implementation acceptance criteria

Automated tests must prove:
- Invalid, malformed, unknown, expired and revoked tokens are rejected.
- Idle and absolute expiry are independently enforced; activity updates cannot revive revoked, superseded or expired sessions, race past rotation, or extend absolute expiry.
- Token-envelope parsing is strict, bounded, versioned and canonical, with key-ID selection that never falls back to trialling historical keys.
- Issuer/subject binding cannot change after issuance.
- Raw tokens never appear in persistence, logs, traces or errors.
- Rotation is atomic under concurrent requests.
- Superseded-token replay revokes the required family and cannot restore access.
- Logout revokes server-side state and clears the cookie.
- All-session revocation covers every active session for the issuer/subject.
- Store outage and uncertain transaction outcomes fail closed.
- Cookie attributes and exact-Origin/Fetch-Metadata protections are enforced.
- Session identity still requires current active tenant membership and database-authoritative role on every request.
- Concurrent membership revocation, role downgrade and tenant suspension are serialised against protected business transactions; tests prove the operation-before-revocation and revocation-before-operation orderings, including lock timeout/failure behaviour.
- Full platform and PostgreSQL tenant-isolation CI pass, followed by independent security review.

**Status rule:** Proposed contract only. It does not implement authentication, select a provider, create a session store, enable routes, authorise production access or permit customer data. Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.


## 12. PostgreSQL enforcement inventory and verification gaps

This section records the source-level state of migrations 001–006 and the current tenant-isolation test. It is an implementation inventory, not approval of a replacement database design.

| Relation | Current RLS predicate | Active tenant status enforced by RLS? | Additional observation |
|---|---|---:|---|
| `app_users` | Current `app.user_id` matches row ID | No | Self-row policy only; not tenant-scoped. |
| `tenants` | Current `app.tenant_id` matches row and caller has an active membership | No | A member can still read its tenant metadata row when that tenant is suspended. |
| `tenant_memberships` | Current tenant/user context matches an active membership | No | Membership status is checked; parent tenant status is not. |
| `enquiries` | Current tenant plus active membership | No | Both `USING` and `WITH CHECK` depend on the membership predicate. |
| `follow_up_tasks` | Current tenant plus active membership | No | Write check also constrains assignee and creator to the current user. |
| `enquiry_activities` | Current tenant plus active membership | No | Actor is constrained on writes; append-only trigger is separate. |
| `audit_events` | Current tenant plus active membership | No | Actor is supplied by repository context; append-only trigger is separate. |
| `quotes` | Current tenant plus active membership | No | Creator is constrained on writes. |
| `invoices` | Current tenant plus active membership | No | Creator is constrained on writes. |
| `invoice_payments` | Current tenant plus active membership | No | Ledger mutation trigger is separate. |
| `invoice_payment_idempotency` | Current tenant plus active membership | No | Creator is constrained on writes; mutation trigger is separate. |

All these tenant-context policies depend on the custom `app.tenant_id` and/or `app.user_id` settings. The repository sets them transaction-locally, but a client holding the shared runtime database credential can set them itself. Consequently, these policies do not authenticate the caller's tenant identity against arbitrary SQL execution under that credential.

The current `withTenantTransaction` repository path separately reads active membership and active tenant before executing repository work. That protects this particular path when its checks are correct, but it does not make those checks unavoidable for direct SQL paths. The membership and tenant reads are also not yet serialized against concurrent revocation, role change or suspension. These are three distinct requirements: identity provenance, current authority state, and concurrency ordering. Passing one does not prove the others.

### Test-suite coverage boundary

The current `apps/platform/database/tests/tenant-isolation.sql` fixture creates a separate `covert_pulse_test_runtime` role and grants it a test-oriented privilege set. In particular, it grants DELETE on `enquiry_activities`, `audit_events` and `invoice_payments` so immutable-trigger behaviour can be exercised. The production startup guard in `assertPostgresRuntimeRole` expects the actual runtime login to have no DELETE privilege on those relations and checks a larger exact privilege contract.

The fixture role is also NOLOGIN, whereas the startup guard expects the actual runtime login to be LOGIN. The SQL test therefore demonstrates important RLS, membership-revocation and append-only-trigger behaviours, but it is not evidence that the actual production runtime role has the exact intended grants. The current test does not create a suspended-tenant fixture, test direct business-table access after suspension, exercise GUC identity substitution, or establish two-connection revocation/suspension ordering.

### Required evidence before this boundary can be called verified

1. Run the real startup privilege guard against a disposable role provisioned with the exact intended runtime grants. Separately assert that every unexpected table, schema, sequence, function, ownership and role-membership privilege is absent.
2. Add a suspended-tenant fixture and direct-SQL read and write attempts through the runtime role for every protected business relation listed above. Include tenant metadata and membership metadata expectations explicitly.
3. Test the selected GUC threat model. If arbitrary SQL under the runtime role is in scope, prove that a caller cannot substitute another tenant/user or replay a context proof. If it is out of scope, document the residual risk and compensating controls rather than describing RLS as a hard isolation boundary.
4. Exercise membership revocation, role downgrade and tenant suspension against protected transactions using two independent PostgreSQL connections. Prove both serialization orderings and fail-closed timeout, deadlock, connection-loss and uncertain-outcome behaviour.
5. Ensure all application SQL access paths are inventoried. A repository-only check is insufficient if the runtime role can reach protected tables directly.

**Current status:** the source audit confirms that the active-tenant RLS predicate, server-authenticated tenant-context provenance, and authority-change serialization are not yet implemented or verified end-to-end. The existing CI suite passing does not close these gaps. Do not enable customer-data processing or production access on the strength of the current tests alone.

### PostgreSQL 16 security-proof execution matrix (acceptance contract)

The existing `tenant-isolation.sql` CI test is a baseline isolation/privilege test, not the complete security proof. The following matrix is the required next proof deliverable. Run it against a disposable PostgreSQL 16 database created from migrations 001–006 and the production-shaped LOGIN role; do not reuse a developer or production database.

**Protected relation inventory and required suspension assertions**

| Relation | Direct runtime-role read assertion | Direct runtime-role write assertion |
|---|---|---|
| `tenants` | Active tenant visible only in its own context; suspended tenant row not visible | Runtime role cannot change status |
| `tenant_memberships` | Only the current active membership is visible | Runtime role cannot insert, revoke, suspend or change role |
| `enquiries` | Active tenant fixture visible; suspended tenant fixture invisible | Every granted INSERT/UPDATE path rejected for suspended tenant |
| `follow_up_tasks` | Same | Every granted INSERT/UPDATE path rejected |
| `enquiry_activities` | Same | Granted INSERT rejected; UPDATE/DELETE remain privilege/immutability denied |
| `audit_events` | Same | Granted INSERT rejected; UPDATE/DELETE remain privilege/immutability denied |
| `quotes` | Same | Every granted INSERT/UPDATE path rejected |
| `invoices` | Same | Every granted INSERT/UPDATE path rejected |
| `invoice_payments` | Same | Granted INSERT rejected; UPDATE/DELETE remain privilege/immutability denied |
| `invoice_payment_idempotency` | Same | Every granted INSERT/UPDATE path rejected, including one-time settlement |

For each relation, assert both row visibility and DML outcome. A SELECT returning zero rows is not sufficient evidence for write denial: test INSERT, UPDATE of an existing fixture row, and DELETE where the runtime role has the corresponding privilege. For tables where DELETE is not granted, separately assert the privilege denial. Verify the active tenant can still perform its legitimate operations so a blanket deny policy cannot pass the suite. Include all policy predicates in both `USING` and `WITH CHECK` where those clauses apply. Include malformed and absent context as separate fail-closed cases.

**Identity-context substitution is a separate adversarial test**

The present design uses caller-settable custom GUCs. A test that sets `app.tenant_id` and `app.user_id` to a different *valid* tenant/user pair is expected to demonstrate the current limitation, not pass as an isolation guarantee. The current schema does not cryptographically bind those settings to the server-verified principal. Record this as a failing acceptance criterion until a separately reviewed trust mechanism or database-identity architecture is implemented. After that design is approved, test at minimum: replacing only tenant, replacing only user, replacing both with another valid pair, replaying a context proof across tenant/user pairs, expired proof, altered role/version, missing proof, malformed proof, and proof reuse after revocation/suspension. The SQL test must not silently downgrade this criterion to "GUCs are transaction-local".

**Two-connection authority-ordering schedules**

Use two independent PostgreSQL connections and explicit barriers (not sleeps as the sole synchronisation mechanism). Run each schedule for membership revocation, role downgrade, and tenant suspension:

1. **Protected transaction wins:** Connection A begins and acquires the selected authority boundary, validates current authority, then pauses before its business write/commit. Connection B begins the authority mutation and must be observed waiting on the conflicting authority boundary. A completes and commits; B then completes and commits. A's work is ordered before the authority change.
2. **Authority mutation wins:** B acquires the authority boundary, changes authority and commits. A then begins/acquires its boundary and must reject before any protected business read/write. Verify no partial business mutation exists.
3. **Concurrent normal traffic:** Two protected transactions for the same active membership must both make progress; a design that serializes all same-user requests unnecessarily must be measured and justified.
4. **Failure paths:** Exercise lock acquisition timeout, statement timeout, deadlock victim, connection loss before authority acquisition, connection loss while waiting, connection loss after mutation but before commit, and ambiguous client-side commit outcome. Protected work must fail closed when its authority result is unavailable or uncertain. A client must not infer rollback from a lost connection during COMMIT; use an idempotent, authoritative outcome check before retrying any authority mutation.

Capture backend PIDs, transaction IDs, lock waits/holders from PostgreSQL lock views, SQLSTATEs, final authority rows and business-row counts. Assert bounded completion and the expected ordering; do not infer blocking solely from elapsed wall-clock time. Run under the exact production-shaped role grants and separately exercise the narrowly scoped privileged authority-change identity. Verify the privileged role/function cannot be assumed by the runtime role and cannot access unrelated tenant data.

**Required result classification**

- `PASS`: the exact assertion was executed on PostgreSQL 16 and its result was captured.
- `FAIL`: the test ran and contradicted the invariant.
- `NOT RUN`: no execution evidence exists.
- `BLOCKED BY DESIGN`: the test cannot pass until the identity/authority mechanism is selected and approved.

A passing baseline CI job must never be reported as a passing security proof while any required assertion remains `FAIL`, `NOT RUN`, or `BLOCKED BY DESIGN`. The proof report must include the PostgreSQL version, migration checksums, role attributes/grants, test command, connection schedule, captured outcomes and the exact commit SHA. No customer data, provider selection, production credentials, deployment or customer route enablement is part of this proof.



### Known-boundary diagnostic harness (reproduction evidence only)

The disposable PostgreSQL 16 workflow now runs
`apps/platform/database/tests/known-boundary-diagnostics.sql` immediately after
the baseline tenant-isolation test. It deliberately reproduces the two known
limitations above: business/tenant records that remain visible after tenant
suspension where the runtime role has SELECT privilege, and caller substitution
of both custom tenant/user GUCs with another valid fixture identity.

The diagnostic checks SQL SELECT grants before querying each relation. A
relation such as `audit_events`, for which the runtime role has no SELECT
grant, is reported as a privilege denial rather than misclassified as an RLS
result. This distinction matters: a missing SQL grant is an effective denial
even when a table's RLS predicate is incomplete.

The workflow step is explicitly labelled **diagnostic only; not a security
pass**. Its successful completion means only that the expected known-boundary
behaviour was reproduced against disposable fixtures. It does not mean tenant
suspension isolation or authenticated identity provenance has passed. The
diagnostic transaction rolls back its tenant-status change and does not modify
the application schema or runtime role. It does not replace the acceptance
matrix or the required two-connection concurrency proof.

The identity-substitution diagnostic now separates the two context dimensions
before testing a complete alternate identity. It first changes only
`app.tenant_id` while retaining Tenant A's user, then changes only
`app.user_id` while retaining Tenant A's tenant. Each mixed pair has no active
membership and is expected to expose zero enquiry rows. It then changes both
settings to Tenant B's valid fixture pair and expects Tenant B records to
become visible and writable. These one-sided checks are negative controls for
the current membership predicate; they do not make either custom setting an
authenticated identity claim.

#### Diagnostic write-path coverage

The diagnostic harness also attempts two rollback-only writes through the production-shaped runtime fixture role:

- While Tenant A is suspended, it updates Tenant A's existing enquiry directly. This tests whether the incomplete active-tenant predicate affects writes as well as reads.
- After replacing both caller-set context GUCs with Tenant B's valid fixture pair, it updates Tenant B's existing enquiry while the connection began the diagnostic under Tenant A's context. This demonstrates whether the same identity-substitution weakness crosses the write boundary.

Each update must affect the expected fixture row or the diagnostic fails. The enclosing transaction is rolled back, so the test does not persist fixture changes. These are deliberately expected reproductions of the current weakness, not desired behaviour and not passing security assertions. The acceptance matrix remains unchanged: the future security proof must instead assert that these writes are rejected for the correct reason while active-tenant positive controls continue to work.

#### Concurrent tenant-suspension ordering diagnostic (reproduction only)

The PostgreSQL CI workflow also runs
`apps/platform/database/tests/tenant-suspension-ordering-diagnostic.sh`.
It coordinates two independent PostgreSQL sessions with an observed advisory-lock
barrier rather than relying on a fixed sleep:

1. The application-shaped session starts a READ COMMITTED transaction, assumes
   the production-shaped runtime fixture role, establishes its transaction-local
   context, and completes the same active-membership/active-tenant preflight
   currently performed by the repository adapter.
2. That session pauses at the barrier while the controller session commits
   `tenants.status = 'suspended'`.
3. The controller releases the barrier; the first session attempts to update
   its existing enquiry and rolls the transaction back.

The expected diagnostic outcome is that the update still affects one row,
because the current enquiry RLS policy checks active membership but does not
check active tenant status. The script restores the tenant status on exit and
rolls back the enquiry update. It is explicitly labelled a known-gap
reproduction, not a security pass. The test does not implement or imply an
approved lock protocol. It provides concrete two-connection evidence that the
repository's preflight tenant-status read is not serialised against suspension
and that the current RLS predicate does not close the race.
