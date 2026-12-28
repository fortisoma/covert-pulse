# B18g — drain-authority adversarial acceptance plan

**Status:** proposed next disposable proof; not implemented, not verified, and not production-authorised.  
**Baseline:** B18f exact-head CI passed on `ea138044dbaab9bbd9567928795ba2cdbd0f5f3d` (push `52359284752`, PR `52359292135`).  
**Purpose:** close the difference between B18f's passing core protocol test and the full adversarial acceptance criteria in the B18f plan.

## 1. Review finding

B18f establishes a useful unified protocol in a disposable PostgreSQL 16 fixture: separate registrar/operator/connector LOGINs; `session_user`-derived connector identity; one transaction-scoped instance/generation advisory lock; both registration-first and finalisation-first orderings; incomplete-coverage rejection; stable final receipt; unregistered-identity rejection; and a direct inventory DELETE denial.

It does not yet exercise every acceptance criterion listed in the B18f plan. In particular, the current harness does not demonstrate the complete cross-role API denial matrix, disabled connector and wrong-instance controls, altered idempotency reuse, all direct DML/privilege paths, or function-owner and default-privilege inspection. The current concurrency ordering uses fixed sleeps rather than proving the competing backend is waiting on the intended advisory lock.

These are test-coverage gaps, not evidence that the corresponding production controls exist or fail.

## 2. B18g objective

Extend only the disposable PostgreSQL 16 proof harness. Do not modify application schemas, production roles, credentials, pools, ingress, deployment, secrets, migrations or customer data.

The objective is to establish, with explicit negative controls and deterministic concurrency coordination, that the tested API boundary is least-privilege and that its lock-ordering evidence is not dependent on scheduler timing.

## 3. Required privilege and API matrix

For each tested runtime identity (registrar, operator, connector A/B/C and unregistered connector), test all three API functions:
- registrar function;
- connector acknowledgement function;
- operator finalisation function.

Only the explicitly authorised combinations may succeed. Every other combination must fail with the expected authorization outcome and leave all authority tables unchanged.

For each runtime identity, attempt direct SELECT, INSERT, UPDATE, DELETE and TRUNCATE against each authority table where meaningful:
- connector catalog;
- connector inventory;
- connector acknowledgements;
- instance drain state.

Also verify no runtime identity has schema CREATE, role membership, SET ROLE reachability, or unexpected table/sequence/function privileges. Verify PUBLIC has no execution or table access. Inspect owner attributes and grants for every SECURITY DEFINER function, pinned search_path, row_security setting, and default privileges relevant to the fixture.

The test administrator and NOLOGIN function owner are explicitly outside the runtime identity matrix. Include a clearly labelled owner/superuser bypass negative control only to demonstrate the trust boundary; do not treat it as a runtime mitigation.

## 4. State, identity and retry negative controls

Add isolated cases for:
- connector catalog entry disabled before registration and before acknowledgement;
- connector role mapped to another instance;
- wrong instance argument;
- stale and unknown generation;
- connector A attempting to acknowledge while presenting any caller-selected connector identity (the API must not accept such an identity);
- registrar/operator attempting each other's API;
- connector attempting registration or finalisation;
- registrar attempting acknowledgement;
- operator attempting registration or acknowledgement;
- registration exact retry and altered request reuse;
- acknowledgement exact retry and altered instance/generation reuse;
- finalisation exact retry and wrong-instance/stale-generation retry;
- attempts to mutate or truncate append-only inventory and acknowledgement records.

Where the API is intentionally idempotent, exact retries must return the original receipt. Where a request is not idempotent, altered reuse must fail without changing prior state. Document the intended idempotency key and payload binding rather than assuming a generated receipt alone provides altered-request detection.

For every negative case, snapshot the relevant rows before and after and assert no partial state, inventory, acknowledgement, audit or receipt mutation occurred.

## 5. Deterministic concurrency proof

Replace fixed sleeps as the sole ordering mechanism with explicit PostgreSQL-observed coordination.

For each ordering:
1. Start the first transaction and acquire the shared advisory lock through the intended API.
2. Expose a test-only synchronization point after lock acquisition while retaining the transaction.
3. Start the competing API call on a separate LOGIN/backend.
4. From the disposable administrator connection, observe the competing backend waiting on the expected advisory lock (for example via `pg_stat_activity` and `pg_locks` with exact backend identity and lock key evidence).
5. Assert the wait is observed before releasing the first transaction.
6. Release/commit the first transaction.
7. Assert the second operation's expected result and final database state.

The harness must fail if the competing call never enters the expected lock wait, if the lock keys differ, or if the result could be explained by scheduler ordering alone. Use bounded deadlines to avoid hanging CI. Keep all coordination and observability confined to the disposable fixture.

Required orderings:
- registration obtains lock first; finalisation waits and then sees the new unacknowledged inventory member;
- finalisation obtains lock first; registration and acknowledgement wait and then reject after terminal state;
- acknowledgement obtains lock first; finalisation waits and then sees the committed acknowledgement;
- finalisation obtains lock first; acknowledgement waits and then rejects after terminal state.

## 6. Canonical lock identity review

Review the lock-key derivation and ensure the authoritative instance identity is resolved from protected stored state before lock acquisition. Caller-provided instance/generation values may be lookup selectors but must not become unchecked authority or permit cross-instance lock confusion.

Document hash collision behaviour: collisions may cause unnecessary serialization but must never bypass serialization. Ensure every API uses exactly the same canonical derivation and generation representation.

## 7. Evidence and acceptance output

The test output must identify each positive and negative case, report the exact fixture PostgreSQL major version, and fail closed on missing assertions. CI must pass on both push and pull-request workflows at the same exact commit.

The result is limited to a synthetic direct-PostgreSQL identity fixture. It does not prove production catalog completeness, real connector quiescence, external ingress, pooler/proxy identity, distributed fleet coordination, failover, credential rotation, vendor/cloud control-plane inventory or production operational readiness.

## 8. Approval boundary

B18g authorises only a disposable test-harness increment. It does not authorise production implementation, database migrations, role/permission changes, secret rotation, deployment, merges or customer-data processing. PR #4 remains draft and unmerged pending explicit human approval.
