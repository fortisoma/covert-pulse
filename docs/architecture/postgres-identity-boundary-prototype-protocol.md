# PostgreSQL Identity Boundary Prototype Protocol

**Status:** Proposed engineering experiment. Not an architecture decision, implementation approval, migration plan, or production control.
**Scope:** Disposable PostgreSQL 16 only. No customer data, production credentials, provider selection, cryptographic library selection, or production configuration.
**Parent evaluation:** [Tenant Identity Provenance Architecture Evaluation](./tenant-identity-provenance-architecture-evaluation.md).

## 1. Purpose

Compare three candidate patterns against the same attacker model and acceptance suite:

1. Server-issued signed tenant-context proof.
2. Isolated PostgreSQL identities.
3. Restricted database API.

The experiment must distinguish identity provenance from SQL-surface reduction and from authority freshness. A pattern that solves only one of these is not a complete replacement.

The current caller-settable `app.tenant_id` and `app.user_id` settings remain the negative control. They are not accepted as an identity credential.

### 1.1 Keep identity provenance separate from SQL-surface reduction

These three patterns are not equivalent alternatives. Signed server-issued context and isolated PostgreSQL identities are candidate **identity-provenance mechanisms**. A restricted database API is an **enforcement-surface mechanism**: it narrows which SQL operations the runtime can invoke, but it does not authenticate tenant/user IDs supplied to a function. Therefore:

- Evaluate signed context **with** the restricted API.
- Evaluate isolated PostgreSQL identities **with** the restricted API.
- Keep API-only as a negative control. If its functions trust caller-supplied tenant/user IDs, it must fail the identity-forgery invariant even if direct table access is completely revoked.

A `SECURITY DEFINER` function, narrow EXECUTE grant or validated UUID is not an identity credential. The function must consume an independently authenticated identity source and enforce the same authority/concurrency rules as every other protected path.

The T2 SQL-injection and T3 application-process-compromise cases must be evaluated separately. If T3 is in scope, a signed-proof issuer running inside the same compromised process or sharing all of its credentials does not establish an independent trust boundary. The issuer must be outside that compromise boundary, or the signed-proof arm fails that threat model. State explicitly what remains possible after compromise of the issuer, database identity credential, or privileged database operator.

## 2. Fixed threat model and test fixtures

Use two tenants (A and B), two users (A1 and B1), one active membership per matching pair, one enquiry and one invoice per tenant, and one suspended-tenant fixture. Use disposable roles and synthetic data only.

Attacker capabilities tested separately:

- **T1 — request tampering:** controls browser/request fields but not server identity.
- **T2 — SQL injection:** can execute arbitrary SQL using the ordinary application database credential.
- **T3 — application-process compromise:** can execute as the application process and use credentials available to that process.
- **T4 — credential compromise:** possesses one prototype's ordinary database credential.
- **T5 — privileged database operator:** superuser/table-owner capability; document as residual privileged risk, not a claim that tenant controls resist it.

Do not collapse T2, T3 and T4 into one label. Each prototype must state exactly which capabilities it resists and which it does not.

## 3. Common acceptance suite

Run the same logical cases against each prototype. Record the exact SQL, role, transaction isolation level, expected result, observed result, and evidence artifact.

| ID | Exercise | Required secure outcome |
|---|---|---|
| P01 | Tenant A identity reads A records | Allow |
| P02 | Tenant A identity reads or writes B records | Deny |
| P03 | Caller changes tenant context only | Deny |
| P04 | Caller changes user context only | Deny |
| P05 | Caller changes both context values to valid B identity | Deny unless independently authenticated as B |
| P06 | Missing, malformed, expired or wrong-audience context | Deny |
| P07 | Altered proof / unknown key (proof pattern) | Deny |
| P08 | Replayed or concurrently reused proof (proof pattern) | Deny or apply explicitly approved bounded replay semantics |
| P09 | Membership revoked before protected transaction starts | Deny |
| P10 | Role downgraded before protected transaction starts | Apply downgraded permissions |
| P11 | Tenant suspended before protected transaction starts | Deny reads and writes |
| P12 | Protected transaction races membership revocation | Serializable ordering: either protected transaction completes before revocation commits, or it observes revocation and denies |
| P13 | Protected transaction races role downgrade | Same ordering guarantee; no stale elevated role after downgrade commits |
| P14 | Protected transaction races tenant suspension | Same ordering guarantee; no protected work after suspension commits |
| P15 | Connection returned to pool and reused for another principal | No identity bleed |
| P16 | Timeout, deadlock, connection loss, uncertain commit | Fail closed; retries are idempotent and cannot revive stale authority |
| P17 | Runtime credential attempts privilege escalation / direct table access | Deny beyond explicitly approved minimal grants |
| P18 | Audit attribution | Records authenticated actor/tenant from trusted provenance, not caller-controlled fields |

Positive controls are mandatory. A design that denies every operation does not pass.

For concurrency cases, use two independent PostgreSQL sessions and explicit barriers. Record the serialization point and commit order. Test at least `READ COMMITTED` and the isolation level(s) the eventual application will support. Snapshot conflicts and lock failures must be classified as safe denial, not silently retried with stale authority.

## 4. Prototype A — signed server-issued context proof

### Boundary under test

A separate issuer authenticates the application principal and current membership, then issues a short-lived proof. PostgreSQL verifies the proof before accepting tenant/user authority. The private signing authority must not be available to the ordinary runtime SQL credential.

**Verifier placement is a hard test condition.** Under T2 (arbitrary SQL using the ordinary runtime database credential), verifying the proof only in the application process and then setting GUCs does not close the database trust boundary: injected SQL can bypass the application verifier and call the database directly. The database must authenticate the proof itself, or the architecture must prevent the untrusted SQL caller from reaching any database path that accepts unverified identity. A test that verifies a signature in Node and then trusts caller-set context is an interface test only; it is not a passing T2 security prototype. If PostgreSQL cannot perform the required verification with an independently reviewed, approved mechanism, mark this arm **BLOCKED** rather than substituting a weaker check.

This prototype must not begin with a production cryptographic choice. First prove the interface and trust separation using a test-only issuer/verifier arrangement; any real cryptographic algorithm, library, key service and operational custody require a separate decision.

### Required proof semantics

The candidate proof contract must bind, at minimum:

- issuer and intended database audience;
- subject and tenant;
- authority version or equivalent revocation freshness signal;
- issue and expiry times;
- unique transaction/context identifier;
- key identifier and explicit algorithm policy.

The prototype must explicitly define whether proofs are single-use or transaction-bound, how duplicate requests behave, and how uncertain commits are recovered. A long-lived bearer proof with no current-authority check is not acceptable.

For the prototype, compare the two replay models explicitly rather than leaving them as an implementation detail:

- **Single-use capability:** a durable claim is consumed atomically with the protected transaction. Test concurrent duplicate use, retry after an uncertain commit, replay-store outage and claim cleanup/retention.
- **Transaction-bound capability:** proof is cryptographically bound to a unique transaction/request identity and cannot be presented from another transaction or pooled connection. Prove how the database knows the actual transaction binding; a caller-supplied transaction label alone is insufficient.

For either model, test whether a stolen proof authorises arbitrary SQL or only the exact permitted operation/resource scope. Bind permitted operation class and resource scope where required by the threat model. The proof must not become a general-purpose bearer token for the lifetime of its expiry.

### Experiments

- Prove ordinary SQL role cannot mint, alter, inspect signing material, or invoke issuer-only capabilities.
- Prove the verifier rejects modified claims, unknown keys, wrong audience, expired proof and cross-principal substitution.
- Prove a proof cannot be replayed across tenants, users, transactions or pool borrowers.
- Race proof use against membership revocation, role downgrade and tenant suspension.
- Test key rotation, emergency key disablement, issuer outage, verifier outage, clock regression and uncertain proof-consumption commit.
- Inspect verifier owner, grants, `search_path`, `row_security`, function volatility, error disclosure and audit output.

### Failure conditions

Reject this pattern if the signing authority shares the compromise boundary it is meant to defend against, if the database accepts caller-supplied identity before verification, or if revocation freshness/replay cannot be proven without an unbounded stale-authority window.

## 5. Prototype B — isolated PostgreSQL identities

### Boundary under test

PostgreSQL session authentication establishes a distinct identity for the relevant tenant or principal. Application code must not be able to select another identity merely by changing a GUC, issuing `SET ROLE`, or reusing a pooled connection.

### Experiments

- Create disposable identities for A and B, with no inherited or assumable cross-tenant roles.
- Prove A's credential cannot assume B's identity or read/write B's fixtures.
- Test whether per-tenant or per-principal identity granularity is required for the chosen threat model.
- Test pool partitioning, connection reset, transaction pooling compatibility, reconnect, credential rotation, revocation and stale idle connections.
- Measure role count, connection count, pool fragmentation, credential lifecycle steps and operational failure modes.
- Race identity/role revocation and tenant suspension against protected transactions.
- Verify audit attribution derives from authenticated database identity and cannot be rewritten by ordinary SQL.

### Failure conditions

Reject the tested topology if one shared credential can assume arbitrary tenant roles, if pool reuse can leak identity, or if revocation leaves already-authenticated sessions authorised beyond the explicitly accepted bound.

## 6. Prototype C — restricted database API

### Boundary under test

The ordinary runtime role has no direct access to protected business tables beyond explicitly justified reads. It invokes a narrow, enumerated set of database functions for business operations.

This is a surface-reduction prototype, not an identity mechanism. Every API entry point must consume an independently authenticated principal (from Prototype A or B) or it fails the identity requirement.

### Experiments

- Inventory all protected relations and current runtime grants.
- Revoke direct table access in the disposable prototype and prove the role cannot bypass functions with direct SELECT/INSERT/UPDATE/DELETE.
- Exercise every exposed function with cross-tenant IDs, altered user IDs, invalid transitions, replayed idempotency keys and malformed context.
- Inspect every SECURITY DEFINER function: dedicated NOLOGIN owner, minimal object privileges, fixed safe `search_path`, schema-qualified references, no unsafe dynamic SQL, explicit row-security behaviour, PUBLIC EXECUTE revoked, narrow EXECUTE grants.
- Prove authority check, concurrency serialization, business mutation and audit append occur within the required transaction boundary.
- Prove functions do not expose signing material or permit callers to mint trusted context.
- Test function timeout, deadlock, connection loss and uncertain commit.

### Failure conditions

Reject the design if a function trusts raw caller-supplied tenant/user IDs, if any unreviewed direct-table path remains, or if function ownership/grants create a broader privilege-escalation route.

## 7. Authority-concurrency protocol is a separate gate

All three prototypes must use a documented authority ordering rule. A protected transaction, membership revocation/role change and tenant suspension must share a serialization boundary.

Required invariant:

- If a protected transaction obtains authority first, it may finish before the authority mutation commits.
- If revocation, downgrade or suspension commits first, subsequent protected work must observe the new state and deny or apply the reduced role.
- Lock acquisition and authoritative state read must be inseparable from the protected operation from the caller's perspective.
- The authority lock remains held until the protected transaction commits or rolls back.
- Lock timeout, deadlock, missing context and infrastructure failure fail closed.

Compare advisory locks and narrowly scoped SECURITY DEFINER row-locking only in disposable experiments. Do not grant broad UPDATE privileges to the runtime role to obtain row locks. Validate PostgreSQL's exact column-level privilege requirements, RLS interactions, lock ordering and supported isolation levels.

## 8. Evidence and comparison record

For each pattern, create a result record with:

- exact tested commit and PostgreSQL minor version;
- disposable schema/role/grant manifest;
- test source and command;
- T1–T5 capability matrix;
- P01–P18 pass/fail/not-applicable with rationale;
- concurrency timelines and observed commit order;
- pool/retry/uncertain-commit results;
- operational complexity measurements;
- residual risks and unresolved assumptions.

Compare patterns on: identity authenticity, resistance to arbitrary SQL under runtime credential, authority freshness, replay resistance, least privilege, audit provenance, pool compatibility, recovery behaviour, operational burden and implementation complexity.

Do not produce a single weighted score until decision owners approve the relative importance of these dimensions. Report hard-gate failures separately; a high score cannot compensate for a failed security invariant.

Capture comparable operational and performance evidence using the same PostgreSQL minor version, fixture counts, hardware, query mix, concurrency and warm-up protocol: p50/p95 transaction latency, lock wait, throughput, connection/pool count, role/function/key/replay-state cardinality, provisioning and revocation steps, rotation/recovery steps, and operator interventions. Report measurements per arm; do not turn qualitative assumptions into numeric scores. A weighted score requires prior approval of the dimension weights, and no score can override a hard-gate failure.

## 9. Decision and implementation gates

1. Approve the threat model and attacker capability boundaries.
2. Approve the experiment fixtures and common acceptance suite.
3. Run all three prototypes independently in disposable PostgreSQL 16 environments.
4. Review results, residual risks and operational cost with the designated security/architecture decision owners.
5. Record a formal architecture decision selecting, combining or rejecting patterns.
6. Only after explicit approval, prepare a separate implementation plan and migration review.

Until those gates are met, this protocol authorises documentation and disposable experiments only. It does not authorise production cryptography, key custody, provider selection, database role changes, migrations, production deployment or customer-data processing.

## 10. Current baseline

### Prototype B — first disposable PostgreSQL 16 evidence

At commit `a24292ab2018f7f71e244c200aa7038d9f0f12d4`, the PostgreSQL CI job for pull-request run `52142239941` completed successfully on PostgreSQL 16. The disposable Prototype B harness now has two complementary checks:

- A `SET SESSION AUTHORIZATION` harness confirms that database session identity, rather than caller-controlled `app.tenant_id` / `app.user_id` settings, determines row visibility and mutation authority.
- A real-login harness creates two temporary `LOGIN` roles with independently generated passwords, opens separate TCP-authenticated PostgreSQL connections, and verifies each identity can read/update only its own fixture row. It also verifies GUC substitution does not alter access and that neither login can `SET ROLE` to the other identity. The test removes its disposable schema and roles on exit.

The real-login test is stronger evidence than the simulated session-authorization harness for PostgreSQL authentication and role-assumption semantics. It remains a narrow prototype, not a selected or approved production topology. The same harness also disables Tenant A with `ALTER ROLE ... NOLOGIN` while an authenticated Tenant A connection remains open: the existing connection completes its read, while a new login is rejected. This confirms that disabling future logins is not revocation of active sessions. The experiment does not test a production session-termination/fencing mechanism or its authority boundary. It does not yet test tenant-to-connection routing, pooled connection reuse/reset, transaction pooling, reconnect behaviour, credential rotation, authority-change concurrency, role-count scalability, operational recovery or comparable performance. Those remain explicit Prototype B acceptance work. Any proposed active-session termination mechanism must prove that all relevant backends and pool-held connections are identified and fenced, and that the revocation ordering bound is enforced; a successful `NOLOGIN` command alone is insufficient.

This result does not resolve Prototype A's signed-proof requirements or Prototype C's restricted-API requirements. In particular, it does not prove that the current shared runtime database credential is safe against arbitrary SQL or that the current tenant-suspension and authority-concurrency gaps are closed. The successful CI job is test evidence for this disposable fixture only, not a security audit or production approval.

The existing known-boundary diagnostics demonstrate that caller-settable custom GUCs can be replaced by the runtime role and that current RLS policies do not uniformly enforce active tenant status. Separate concurrency diagnostics demonstrate the current suspension race. Those are vulnerability reproductions, not successful security controls.

The current system therefore remains below the acceptance threshold. No candidate pattern is selected by this protocol.


### Prototype B — single-backend termination experiment (CI pending)

Added `apps/platform/database/tests/isolated-identity-revocation-prototype.sh` and wired it into the PostgreSQL 16 CI job. The disposable harness creates a temporary login identity, starts an authenticated session with an uncommitted row update and a long-running statement, then uses the disposable database administrator to set the role `NOLOGIN` and terminate the observed backend.

The harness requires all of the following before it reports success:

- the backend was observed by its unique application name while executing the test statement;
- the administrative termination command reports success;
- the client session exits unsuccessfully rather than continuing;
- no backend matching the probe identity/application name remains in `pg_stat_activity`;
- the uncommitted row update is absent, demonstrating transaction rollback;
- a fresh login using the same credential is rejected after `NOLOGIN`.

This is intentionally a one-backend proof of PostgreSQL mechanics. It uses disposable superuser authority and does not establish that a production control can safely enumerate and terminate every backend across application instances, poolers or transaction-pooling modes. It does not close races with concurrent connection creation, prove a pool invalidation protocol, establish a least-privilege termination capability, or serialize revocation against all protected transactions. The script is added to CI, but no pass is claimed until the workflow for the exact resulting commit completes.

Even if this test passes, Prototype B remains incomplete and no identity topology is selected. The next acceptance work remains fleet-wide backend discovery/fencing, pool-held connection invalidation, reconnect and credential rotation, authority-change concurrency, and least-privilege operational recovery.


### Prototype B2 — bounded multi-session termination experiment (CI pending)

Added `apps/platform/database/tests/isolated-identity-multi-session-revocation-prototype.sh` and wired it into the disposable PostgreSQL 16 job. It creates one temporary login role and two independently authenticated TCP sessions with distinct application names. Each session holds a different uncommitted row update while sleeping. The harness confirms both backends are visible, sets the role to `NOLOGIN`, enumerates the two named sessions from `pg_stat_activity`, requests termination for each, and checks that both client processes fail, neither backend remains, both writes rolled back, and reconnect is denied.

This is a bounded mechanics experiment, not a complete fleet-fencing proof. The harness knows the two application names and observes a single database snapshot; it does not establish completeness when sessions are created concurrently, when sessions use different pooler identities, when transaction pooling is enabled, or when connections exist across multiple databases or infrastructure boundaries. It also uses disposable superuser authority. No production termination privilege, control-plane design, connection registry, pool invalidation protocol, or authority-change serialization mechanism is selected or approved. The test is not verified until the exact commit's PostgreSQL workflow completes successfully.

Acceptance work remains to define a race-safe revocation boundary, prove all protected transactions and connection-creation paths participate in it, prove stale pool connections cannot be reused, and establish narrowly scoped operational authority and recovery procedures.


### Prototype B3 — actual node-postgres pool invalidation experiment (CI pending)

Added `apps/platform/database/tests/isolated-identity-node-pool-revocation-prototype.mjs`, executed against the disposable PostgreSQL 16 service with the repository's installed `pg` driver. Unlike the shell-only session probes, this creates a real node-postgres `Pool` with a maximum of two clients: one checked-out client holds an in-flight transaction and uncommitted write while a long-running query is active; the second client is returned to the pool in the idle state.

The disposable administrator then sets the temporary login to `NOLOGIN` and terminates both observed pool backends. The harness requires the checked-out query to reject, the checked-out dead client to be explicitly destroyed rather than returned to the pool, the idle-client error to be surfaced and the dead idle socket to be evicted by node-postgres, the pool to fail when attempting a replacement connection, no matching backend to remain, and the uncommitted write to have rolled back.

The CI PostgreSQL job now provisions Node 22 and the platform's `pg` dependency solely to execute this prototype. The script uses random temporary role/schema identifiers and a random credential, and cleanup drops its disposable schema and role. The exact commit's CI result is required before calling the experiment verified.

Scope is deliberately narrow: this tests node-postgres Pool with one checked-out active connection and one idle direct connection in one PostgreSQL database. It does not test PgBouncer or another external pooler, transaction-pooling mode, application-process restarts, multiple independent pools/processes, concurrent new connection attempts, or production revocation privileges. It does not justify changing the runtime pool or production database configuration. Production identity and revocation design remain unselected and unapproved.

### Prototype B3 — CI verification record

At commit `aae779630e92342064b0e671ecae830315cfc691`, pull-request workflow `52143770340` completed successfully:

- `postgres-tenant-isolation` passed, including the step **Prototype node-postgres pool revocation**.
- `build-and-test` passed, including the website production build, platform dependency audit, typecheck, lint, domain/repository tests, platform build and website browser checks.

This verifies the bounded B3 harness on the exact recorded commit and CI environment. It does not expand the experiment's scope: one direct PostgreSQL database, one node-postgres Pool, one checked-out active connection and one idle connection. The disposable administrator still supplies the termination authority. It is not evidence of PgBouncer/transaction-pool behaviour, multiple application processes or pools, connection-creation race closure, least-privilege production revocation, or authority-change serialization.

**B3 result: VERIFIED AS A DISPOSABLE MECHANICS EXPERIMENT ONLY.** Prototype B as a whole remains incomplete; no identity topology or production revocation mechanism is selected or approved.

### Prototype B4 — independent-pool and authority-ordering experiments

Two additional disposable PostgreSQL 16 experiments have been added:

- `isolated-identity-node-multi-pool-revocation-prototype.mjs` creates two independently constructed `node-postgres` pools in one Node.js process. Each pool holds one active transaction and one idle connection. The harness disables new logins, terminates the four observed backends, and checks pool eviction, failed reconnects and rollback. The first CI attempt exposed an unhandled-rejection defect in the test harness: backend termination could arrive before the test awaited the query promise. The promise now receives rejection handling immediately at creation. The corrected exact commit must pass CI before this experiment is verified.
- `isolated-identity-authority-ordering-prototype.mjs` exercises transaction-scoped shared/exclusive PostgreSQL advisory locks using two independent sessions. It tests both required orderings: an earlier protected transaction holds a shared lock while revocation waits for the exclusive lock; and revocation holds the exclusive lock while later protected work waits, then reads the committed inactive membership and does not mutate business data.

The authority-ordering test is deliberately a **database semantics experiment**, not a proposed production architecture. It uses a disposable administrator and demonstrates only that PostgreSQL transaction-scoped advisory locks can provide the tested ordering when both participants voluntarily acquire the same key. It does not prove that all repository methods, direct SQL, RLS policies, SECURITY DEFINER functions, background jobs, maintenance tasks or connection paths are forced to participate. It does not establish collision-free lock-key derivation, tenant-wide lock governance, privilege boundaries, lock-order deadlock freedom, transaction isolation coverage, or safe retry semantics. An advisory lock that one protected path can omit is not an authorization control.

**Required next review:** map every protected operation and every authority mutation to a single unavoidable enforcement boundary, then test bypass attempts. The runtime's current least-privilege grants prohibit casually adding row-update privileges to acquire row locks. A narrowly scoped database API or a separately hardened lock function may be evaluated only as a disposable prototype; no such mechanism is selected or approved.

The multi-pool test remains limited to two pools in one process and one direct database. It is not a multi-host fleet or concurrent connection-creation race proof. Neither B4 experiment changes the known caller-controlled GUC, tenant-suspension, or production authorization findings.

### Prototype B4 — exact-commit verification record

At commit `f7e233fb8d7766b60c84766778676a4440d63749`, GitHub Actions run `52145060615` completed successfully:

- `build-and-test` job `161242696071`: **SUCCESS**, including website production build, dependency audits, platform typecheck, lint, domain/repository tests, platform build, and Chromium/Firefox/WebKit browser checks.
- `postgres-tenant-isolation` job `161242696311`: **SUCCESS**, including independent-pool revocation and transaction-scoped authority-ordering prototypes, plus existing tenant-isolation and diagnostic/prototype steps.

The corrected multi-pool harness handles Node client-level errors from administrator-terminated checked-out sockets. The successful job verifies the corrected harness on this exact commit; it does not make disposable superuser termination an approved or least-privilege production control.

**B4 result: VERIFIED AS DISPOSABLE POSTGRESQL MECHANICS EXPERIMENTS ONLY.** The ordering result proves the tested sessions serialize when both acquire the same advisory lock. It does not prove any production repository, direct SQL, RLS policy, function, trigger, worker, or authority writer is forced to acquire that lock.

The concrete repository inventory confirms that `withTenantTransaction` and its repository methods do not acquire the prototype lock. The next experiment is a negative-control bypass suite: hold the authority lock in one session and attempt protected operations through direct SQL, RLS, SECURITY DEFINER functions, trigger-invoking writes, repository methods and a separate pool that does not acquire the lock. The current implementation is expected to permit paths that do not participate; those tests characterize the bypass and are not security passes.

CI success is build/test evidence, not a security approval. Caller-controlled GUC, tenant-suspension and authority-concurrency findings remain open. No candidate identity topology, lock API, production role topology, cryptographic mechanism, provider, key custody, migration, deployment or customer-data processing is approved.


### Authority-lock integration — direct SQL negative control (CI pending)

Added `isolated-identity-authority-bypass-negative-control.mjs` as an explicit negative control. In disposable PostgreSQL 16 it creates a non-owner, `NOBYPASSRLS` runtime role with direct SELECT/UPDATE access to a forced-RLS business table. The RLS policy checks tenant/user GUCs and active membership, matching the current policy pattern.

The revocation session obtains the exclusive transaction-scoped advisory lock and changes membership to inactive without committing. A second session then executes direct SQL as the runtime role, sets the matching GUC context, and updates the RLS-protected business row **without acquiring the shared advisory lock**. Under `READ COMMITTED`, the uncommitted revocation is not visible to that statement, and the direct write is expected to commit while revocation still holds the exclusive lock. The test asserts this ordering, then allows revocation to commit.

This is an intentionally passing vulnerability reproduction, not a security pass. It demonstrates that PostgreSQL advisory locks do not automatically fence table writes and that an RLS policy which checks membership but does not acquire the same authority lock remains outside the ordering protocol. The runtime role is not a table owner, superuser or `BYPASSRLS` role, so the bypass is not dependent on those privileges. The experiment does not yet test every production relation, trigger, function or role grant; it establishes one concrete direct-SQL bypass path that the eventual design must close.

The new negative control is wired into the PostgreSQL CI job. Its result remains **pending until the exact resulting commit completes CI**. No production authorization code, migration, grants or role topology have been changed. The next experiment must make the authority fence unavoidable rather than relying on repository convention or voluntary advisory-lock participation.


### Authority-fence prototype — RLS-enforced shared/exclusive lock (CI pending)

Added `isolated-identity-authority-fence-prototype.mjs` as a disposable PostgreSQL 16 experiment. Unlike the prior cooperative-lock prototype, the protected table's forced-RLS `USING` and `WITH CHECK` predicates call a `VOLATILE SECURITY DEFINER` authority predicate. That predicate acquires a transaction-scoped shared advisory lock keyed to the tenant before checking both active tenant status and active membership. A dedicated `NOLOGIN`, non-superuser, `NOBYPASSRLS` owner receives only SELECT on the authority tables; the ordinary runtime role receives no direct SELECT on those tables and only EXECUTE on the predicate.

BEFORE triggers on membership INSERT/UPDATE/DELETE and tenant status UPDATE/DELETE acquire the matching transaction-scoped exclusive tenant lock. The intended serialization point is therefore inside the database: direct SQL against the forced-RLS business table cannot obtain a successful row-level predicate without first participating in the shared lock protocol, while authority mutation cannot commit until prior protected transactions release their shared lock.

The prototype exercises:
- A positive control in which an active tenant/member can read through RLS.
- Ordering A: protected direct SQL reads and updates while holding the shared lock; a concurrent membership revocation reaches the trigger and waits for the exclusive lock; protected work commits first, then revocation commits.
- Ordering B: revocation obtains the exclusive lock first; a later RLS read waits; after revocation commits, the VOLATILE predicate re-checks membership and denies the read and write.
- Tenant suspension through the same exclusive lock, with a protected read waiting behind suspension and then being denied.

**Critical snapshot question:** the predicate is VOLATILE and performs its authority SELECT after acquiring the advisory lock. The post-wait integration test is intended to prove that, at READ COMMITTED, the authority SELECT sees the committed revocation/suspension rather than retaining a pre-wait snapshot. This must be demonstrated by the exact CI run; the function volatility declaration alone is not evidence.

This is a prototype, not a selected or approved production design. It currently tests one synthetic tenant, one hash-derived bigint lock key, one database, PostgreSQL 16, and READ COMMITTED only. It does not establish collision governance, deterministic multi-tenant lock ordering, deadlock freedom, complete policy coverage across all production relations, enforcement across all functions/triggers/workers/admin paths, pooler or multi-process fleet behaviour, or compatibility with REPEATABLE READ/SERIALIZABLE. Hash collisions would cause extra serialization, but lock-key derivation and lifecycle still require formal design and tests.

**Identity provenance remains unresolved.** The helper consumes the caller-settable `app.user_id` setting. A caller with arbitrary SQL under the runtime credential may still substitute a different valid tenant/user pair. This experiment tests authority freshness and ordering only; it does not solve GUC forgery or independently authenticate the principal. The production repository, migrations, grants, roles and customer-data boundary are unchanged.

The prototype is wired into PostgreSQL CI. Its result remains **pending until the exact resulting commit completes the full workflow**. A passing result would verify only the disposable mechanics above, not production security or architecture approval.


#### Isolation-level challenge — REPEATABLE READ negative control (CI pending)

The authority-fence prototype has been extended with an explicit REPEATABLE READ challenge. It first establishes a transaction snapshot in a runtime-role transaction, commits membership revocation from another transaction (whose trigger obtains the exclusive tenant lock), and only then issues a protected RLS read in the original transaction. The expected negative-control result is that the stale REPEATABLE READ snapshot still presents the pre-revocation active membership to the VOLATILE SECURITY DEFINER predicate, allowing the read despite successful acquisition of the shared lock after revocation.

This is deliberately an expected vulnerability reproduction, not a desired passing security outcome. It tests whether transaction snapshot semantics defeat the otherwise-correct lock ordering. If reproduced, the tested design must be limited to READ COMMITTED or redesigned so that authority validation is not based on a caller transaction's stale snapshot. SERIALIZABLE behaviour remains untested. Exact-head CI is pending.

The prototype cleanup was also reordered to drop the disposable schema and its dependent policy/trigger functions before clearing remaining role-owned grants, eliminating the dependency warning observed in the previous successful run.


### 1.2 Paired-GUC identity substitution negative control (verified on exact CI head)

The RLS authority-fence prototype now mirrors the application's two-part context more closely: the policy requires both `app.tenant_id` to match the protected row and `app.user_id` to have active membership for that tenant. The runtime test role starts as Tenant A / User A, then attempts tenant-only substitution and user-only substitution; both must return no rows. It then changes both caller-settable settings to the valid Tenant B / User B pair and directly reads Tenant B's record. The expected negative-control outcome is that the complete substitution succeeds.

This is an intentional vulnerability reproduction, not a security pass. It demonstrates that checking the tenant GUC against the row and checking the user GUC against membership does not authenticate who supplied either setting when arbitrary SQL is available under the shared runtime credential. The advisory-lock authority-freshness experiment does not solve identity provenance. The exact-head result is recorded below. The successful test is an expected vulnerability reproduction, not a security pass.


### Prototype B5 — exact-head paired-GUC and authority-fence verification

At commit `6eff2e7e4d119d466703af80af9feee44c8d2127`, both GitHub Actions workflows completed successfully:
- Push workflow `52157167284`: `postgres-tenant-isolation` job `161281408579` and `build-and-test` job `161281408974` both **SUCCESS**.
- Pull-request workflow `52157171442`: completed **SUCCESS** for the same head.

The PostgreSQL job output confirms:
- The corrected node-postgres active/idle pool revocation test passed; the query rejection is observed immediately, both terminated connections are evicted, reconnect is denied after `NOLOGIN`, and the in-flight write rolls back.
- Independent-pool revocation and transaction-scoped authority-ordering experiments passed.
- The RLS authority-fence prototype passed its READ COMMITTED ordering and suspended-tenant denial checks.
- The paired-GUC negative control reproduced the complete substitution: one-sided tenant-only and user-only substitutions were denied, but replacing both caller-settable GUCs with another valid tenant/user pair admitted cross-tenant access.
- The REPEATABLE READ negative control reproduced stale-snapshot admission after revocation committed.

**Interpretation:** B5 is verified as a set of bounded disposable PostgreSQL mechanics experiments only. The complete paired-GUC substitution and REPEATABLE READ admission are successful vulnerability reproductions, not security passes. The authority fence is demonstrated only at READ COMMITTED in the disposable fixture. SERIALIZABLE remains untested. No production identity, role, lock, session, provider, key, migration, deployment or customer-data architecture is approved by these results.


### Prototype B6 — corrected pool event handling and expanded identity-boundary evidence

At commit `3f637488e447dd8047bbbb2af9115ad555d47788`, push workflow `52157742994` completed the `postgres-tenant-isolation` job `161283266896` successfully.

The exact-head PostgreSQL output confirms:
- The node-postgres pool-revocation test passed after moving client error-listener registration to the pool's `connect` event, covering physical clients from creation rather than attaching only to one checked-out client.
- Independent-pool revocation passed for two separate pools.
- Transaction-scoped advisory-lock ordering passed both intended orderings.
- The direct-SQL bypass negative control reproduced the expected missing-lock bypass.
- The RLS authority-fence experiment passed the disposable READ COMMITTED ordering and suspended-tenant denial checks.
- The paired-GUC identity-provenance negative control reproduced the complete valid-pair substitution; one-sided changes were denied.
- The REPEATABLE READ negative control reproduced stale-snapshot admission after revocation committed.
- The tenant-suspension ordering diagnostic reproduced the existing repository preflight race; its attempted enquiry update was rolled back during cleanup.

**Interpretation:** B6 verifies the above disposable PostgreSQL mechanics and expected negative-control reproductions on the exact commit. It does not convert the negative controls into security passes. Identity provenance remains unresolved; the authority-fence result remains limited to READ COMMITTED; SERIALIZABLE is untested; direct SQL can bypass voluntary lock acquisition; and the repository-level tenant-suspension race remains reproducible. The separate `build-and-test` job and pull-request workflow were still running when this evidence entry was written. Do not describe the full workflow as green until both complete on this head. No production design, customer-data processing, migration, provider, key, role or deployment is approved by this evidence.
