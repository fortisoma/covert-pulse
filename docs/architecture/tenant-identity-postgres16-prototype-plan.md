# Tenant Identity Boundary — PostgreSQL 16 Prototype Plan

**Status:** Proposed engineering experiment; no architecture selected or approved  
**Scope:** COVERT PULSE PR #4 tenant identity provenance and authority enforcement  
**Environment:** Disposable PostgreSQL 16 only  
**Implementation authority:** None — no production code, migrations, credentials, keys, providers or deployment changes authorised

## 1. Purpose

The existing diagnostics establish that caller-settable `app.tenant_id` and `app.user_id` settings can be replaced by a SQL client holding the shared runtime credential. They also reproduce suspended-tenant reads/writes and a two-connection suspension race. The next step is not to choose a cryptographic primitive by preference. It is to compare candidate trust boundaries against the same adversary, schema, operations and acceptance tests.

This plan defines a bounded prototype that can produce comparable PostgreSQL 16 evidence. It is not evidence that any candidate has already been implemented or tested.

## 2. Important category distinction

The three requested patterns are not three equivalent identity mechanisms:

- **Signed server-issued context proof** is an identity-provenance mechanism, provided the issuer is outside the compromised boundary being defended against.
- **Isolated PostgreSQL identities** are a database-authenticated identity mechanism, provided the runtime credential cannot assume or select another identity.
- **Restricted database API** is an access-surface and enforcement architecture. It does not authenticate tenant/user identity when its functions accept caller-supplied IDs.

Therefore, prototype the first two identity mechanisms both with a restricted database API. Also run API-only as a deliberate negative control. If API-only accepts caller-asserted identity, it must fail the identity-forgery tests even if its function grants are otherwise narrow.

## 3. Shared threat model and invariants

### In-scope adversary

A caller has arbitrary SQL execution under the ordinary application runtime credential. This models SQL injection or misuse of the shared runtime database connection. The caller may:

- issue arbitrary permitted SQL and invoke every function executable by that role;
- set, clear and replace custom PostgreSQL GUCs;
- supply, alter, omit and replay values available to that SQL session;
- attempt cross-tenant reads and writes, direct-table access, function misuse and connection-pool context reuse.

The caller does **not** automatically possess the isolated identity credential, the signed-proof issuer's private signing authority, a database owner/superuser identity or the independent authority-administration credential. Compromise of those roots is a separate threat tier and must be documented as residual risk, not silently treated as solved.

### Mandatory invariants

1. Tenant and actor identity must originate from an authenticated server/database trust anchor, never from request fields or mutable GUCs alone.
2. The runtime SQL credential cannot mint, assume, retrieve or substitute another identity.
3. Tenant, actor, role, audience, authority version and permitted operation/scope are bound together.
4. Missing, malformed, expired, altered, wrong-audience, stale-version and replayed context fails closed.
5. Membership revocation, role downgrade and tenant suspension are serialised against protected work.
6. Every protected read and write is covered; no unreviewed direct-table or function path bypasses the selected boundary.
7. Active-tenant positive controls continue to work; blanket denial is not a passing result.
8. Pool reuse, retry, timeout, deadlock, connection loss and ambiguous commit do not restore or broaden authority.
9. Audit attribution comes from the verified identity, not caller-supplied IDs or mutable GUCs.
10. The runtime role cannot bypass RLS, assume privileged roles, alter authority, access signing material or disable the approved API boundary.

## 4. Prototype arms

### Arm A — signed server-issued context proof + restricted database API

Prototype a short-lived, integrity-protected context capability issued only after server-side session verification and authoritative membership lookup. The database verifies the proof before establishing trusted context. Use a public-key verification model as a candidate only; select no library or key service in this plan.

The proof contract must be explicit before implementation. At minimum evaluate binding of:

- issuer and subject;
- tenant and authoritative role;
- audience/database environment;
- authority version or equivalent revocation epoch;
- issue and expiry times;
- unique transaction/request identifier;
- permitted operation class and resource scope;
- key identifier and protocol version.

The experiment must compare two replay semantics rather than assuming one:
- one-time proof claim atomically consumed in the same transaction as the protected operation; and
- bounded request/transaction proof whose exact transaction binding prevents use from another transaction.

For both, test concurrent duplicate use, retry after uncertain COMMIT, connection loss, expiry during work, key rotation and authority changes. Do not accept a design where a stolen proof is a general-purpose bearer credential for arbitrary operations. Do not put private signing material in PostgreSQL or make it available to the ordinary runtime SQL credential.

**Critical limitation:** if the threat model includes compromise of the same application process that holds signing authority, this design does not provide separation merely because signing is in a different module. The issuer must be demonstrably outside that compromised boundary, or this arm fails the stated threat model.

### Arm B — isolated PostgreSQL identities + restricted database API

Prototype a small fixed set of tenant/principal identities in a disposable database, using database authentication as the source of identity. The ordinary shared runtime credential must not be a member of, able to assume, or able to select those identities.

Evaluate role cardinality and credential lifecycle without creating an unbounded role-per-user system by default. The prototype should begin with a small number of fixture tenants and actors and measure:

- role/credential provisioning and revocation;
- connection-pool partitioning and identity pinning;
- reset behaviour on checkout/check-in and failed transactions;
- credential rotation and in-flight connections;
- tenant suspension and membership/role changes;
- operational complexity as fixture tenant count increases.

The API remains useful to make allowed business operations narrow and reviewable. Database identity alone does not solve within-tenant authorisation, business transition validation, or authority-change concurrency.

### Arm C — restricted database API only (negative control)

Revoke direct runtime access to protected business tables and expose only a narrow reviewed function set. Deliberately test both variants:

1. Functions accept raw tenant/user IDs from the runtime caller.
2. Functions consume an identity source that is independently authenticated.

Variant 1 must fail the identity-forgery acceptance test. This demonstrates why `SECURITY DEFINER`, parameter validation and narrow grants do not by themselves authenticate caller-supplied identity. Variant 2 is not a separate identity mechanism; classify it under Arm A or B according to its actual trust anchor.

For all functions, inspect ownership, EXECUTE grants, PUBLIC privileges, fixed `search_path`, schema qualification, dynamic SQL, row-security behaviour, error disclosure and ability to reach unrelated tables. The runtime role must have no direct protected-table path if the selected API claims to be mandatory.

## 5. Common PostgreSQL 16 fixture and test protocol

Use one disposable PostgreSQL 16 database per arm, built from the same reviewed baseline schema and deterministic fixtures. Keep tenant, membership, enquiry and audit fixture IDs identical across arms. Record server version, migration checksums, role attributes, effective grants and exact tested commit.

Use at least two tenants, two users with distinct memberships, two roles, one suspended tenant and one active tenant. Use independent connections for concurrency tests. Synchronise with explicit observed barriers and PostgreSQL lock state; do not use sleeps as the sole proof of ordering.

### Identity-forgery tests

| Case | Required result |
|---|---|
| Change tenant only | No cross-tenant visibility or mutation |
| Change user only | No actor substitution or unauthorised access |
| Change tenant and user to another valid pair | Rejected unless the connection independently authenticates as that identity |
| Alter tenant/subject/role/audience/scope in a signed proof | Rejected before protected SQL executes |
| Missing or malformed identity | Fail closed |
| Expired or not-yet-valid proof | Fail closed |
| Wrong database/environment audience | Fail closed |
| Proof replay in same and different transactions | Match the explicitly selected replay contract; no authority expansion |
| Duplicate concurrent proof use | At most the explicitly permitted operation succeeds |
| Caller attempts to SET ROLE / assume identity | Permission denied |
| Direct table access bypassing API | Permission denied or policy rejects it |

For Arm A, record signature-verification outcome, key ID, proof claims (redacted), replay-store result and transaction identity. Never log proof bytes or secrets. For Arm B, record authenticated database session identity and prove it cannot be changed by SQL under the runtime credential. For Arm C raw-ID functions, record the expected failure of the security invariant.

### Authority concurrency schedules

Run each schedule for membership revocation, role downgrade and tenant suspension:

**Protected operation wins:** Connection A acquires the selected authority boundary and validates current authority. Connection B attempts the authority mutation and is observed waiting. A completes its protected operation and commits; B then commits. The protected operation is ordered before the authority change.

**Authority mutation wins:** B acquires the authority boundary, changes authority and commits. A then attempts to acquire/validate authority and must reject before protected reads or writes.

Also run two ordinary active protected transactions concurrently to detect needless serialisation. Capture backend PIDs, transaction IDs, lock holders/waiters, SQLSTATEs, final authority state and business-row counts.

Failure cases: lock/statement timeout, deadlock victim, connection loss before lock acquisition, while waiting, after authority mutation but before commit, and client loss during COMMIT. An uncertain commit must be resolved by an authoritative idempotent outcome check; the client must not assume rollback.

### Pooling and lifecycle tests

- Reuse the same physical connection across different tenants and users.
- Exercise rollback, statement error, cancellation and timeout before reuse.
- Verify no GUC, role, proof, transaction or temporary state leaks.
- Rotate credentials/keys while requests are active.
- Revoke membership and suspend tenants while requests are active.
- Restart the pool and database; verify stale authority cannot be resurrected.
- Test read-committed and any stronger isolation levels the implementation intends to support.

### Least-privilege and API tests

For every arm, assert exact role attributes, memberships, ownership, schema/table/sequence/function privileges, default privileges and RLS state. The runtime identity must not be superuser, `BYPASSRLS`, owner of protected relations, able to create roles/databases, or able to assume the authority owner. No broad UPDATE privilege may be granted merely to obtain row locks.

For restricted APIs, enumerate every executable function and map each to its allowed tables, operations, identity source and audit behaviour. Test cross-tenant arguments, unexpected parameters, malformed values, dynamic-SQL injection attempts and function error paths. Verify there is no alternate direct SQL route.

## 6. Comparable scorecard

Do not select an option by qualitative intuition alone. For each arm, record:

| Dimension | Evidence to capture |
|---|---|
| Identity provenance | Forgery tests, trust-anchor separation, authenticated actor attribution |
| Replay/freshness | Duplicate-use schedules, expiry, revocation and uncertain-commit results |
| Authority ordering | All six operation-before/after schedules (three mutation types × two orderings) |
| SQL-injection resistance | Arbitrary SQL capability and exact remaining authority |
| Least privilege | Machine-readable role/grant inventory and negative privilege assertions |
| Pooling | Cross-tenant reuse and reset results |
| Availability | Failure/timeout behaviour and bounded completion |
| Performance | p50/p95 transaction latency, lock wait, connection count and throughput under same workload |
| Operations | Provisioning, rotation, revocation, recovery and tenant lifecycle steps |
| Complexity | Role/function/key/replay state cardinality and operator tasks |
| Residual risk | Explicit roots still trusted and compromise impact |

Performance comparisons must use the same hardware, fixture count, concurrency, query mix and warm-up protocol. Do not report a security advantage from a test that gives one arm a weaker adversary.

## 7. Result classification and decision gate

Every test result is one of:

- **PASS:** executed on PostgreSQL 16 with captured evidence and the invariant held.
- **FAIL:** executed and contradicted the invariant.
- **NOT RUN:** no execution evidence.
- **BLOCKED:** requires a decision, trust anchor or dependency that has not been approved.

A candidate is not eligible for selection if any mandatory identity-forgery, authority-ordering, direct-access or least-privilege test is FAIL, NOT RUN or BLOCKED. A CI green result for existing code is not a substitute for this prototype.

The decision record must compare residual risk, operational cost and measured performance, name the accountable approvers, and state the exact trust boundary accepted. Only after explicit approval may a separate implementation plan propose cryptographic libraries, key custody, database roles, migrations, grants or production configuration.

## 8. Current status and prohibited inferences

- The existing GUC substitution and tenant-suspension diagnostics are vulnerability reproductions, not passing security controls.
- The one-sided identity tests are negative controls for the current membership predicate only.
- The concurrency diagnostic demonstrates the current race; it does not implement serialisation.
- No signed-context verifier, isolated identity topology or restricted business API has been prototyped by this document.
- No cryptographic library, provider, key service, database role topology, migration or production setting is selected.
- Customer-data processing and production access remain blocked.

**Governance:** Proposed ≠ Approved ≠ Implemented ≠ Verified ≠ Operational.
