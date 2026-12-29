# PostgreSQL identity-boundary prototype evidence — B7

**Status:** Bounded disposable CI evidence only. Not a production security approval.

**Source commit:** `c841b85038d0ae5cb2871dbb477e6fff72cad8d2`  
**Push workflow:** [52158154562](https://github.com/fortisoma/covert-pulse/actions/runs/52158154562)  
**Pull-request workflow:** [52158158829](https://github.com/fortisoma/covert-pulse/actions/runs/52158158829)  
**PostgreSQL jobs:** `161284646468` and `161284662185` — both completed successfully.

## Scope and environment

The evidence below comes from disposable PostgreSQL 16 CI service containers using synthetic tenants, users, roles, records and randomly generated test credentials. The workflow executes the same security experiments independently for push and pull-request events. It does not connect to production infrastructure or process customer data.

## B7 positive-control evidence

Both PostgreSQL jobs completed successfully and emitted the following results:

1. **Independent login identities.** Two distinct PostgreSQL LOGIN roles authenticated over separate TCP connections using independently generated credentials. Forced RLS exposed only the row belonging to each authenticated `session_user`; own-tenant updates succeeded, cross-tenant updates did not. Attempts to assume the other tenant role were denied.
2. **GUC substitution resistance in the login prototype.** Changing caller-settable `app.tenant_id` and `app.user_id` did not change the database-authenticated identity or expand row visibility.
3. **NOLOGIN limitation.** Setting a login role to `NOLOGIN` denied new connections but did not terminate an already-authenticated session. The prototype explicitly confirmed that the existing session completed its subsequent read.
4. **Single-backend revocation.** A separately controlled disposable administrator observed and terminated an authenticated backend. Its in-flight transaction rolled back, no matching backend remained, and `NOLOGIN` denied reconnect.
5. **Multiple-backend revocation.** Two independently authenticated backends were observed and terminated. Both in-flight transactions rolled back, no matching backend remained, and reconnect was denied.
6. **Real node-postgres pool revocation.** One checked-out active connection and one idle connection were terminated. Active work failed, the idle socket was evicted, reconnection was denied, and the in-flight write rolled back.
7. **Independent node-postgres pools.** Two independent pools in one Node.js process each lost one active and one idle connection. Both pools evicted dead clients, rejected reconnects, and rolled back in-flight writes.
8. **Transaction-scoped authority ordering.** Both required shared/exclusive transaction-scoped advisory-lock commit orders passed in the disposable semantics prototype.

## Negative-control findings remain open

The same successful CI jobs also reproduced known weaknesses. These are expected diagnostic outcomes, not security passes:

- **Caller-controlled identity provenance:** replacing both `app.tenant_id` and `app.user_id` with another valid tenant/user pair admitted cross-tenant access in the GUC-based design.
- **Direct SQL authority-lock bypass:** direct RLS-protected SQL that did not acquire the voluntary authority lock committed while revocation held the exclusive lock.
- **REPEATABLE READ stale snapshot:** a transaction retaining a pre-revocation snapshot admitted a protected read after revocation committed.
- **Tenant-suspension preflight race:** a READ COMMITTED transaction passed application preflight, tenant suspension committed concurrently, and a protected enquiry update still succeeded; the diagnostic rolled that update back during cleanup.

The authority-fence prototype demonstrated the intended ordering at READ COMMITTED when protected work and revocation both participate in the lock protocol. That does not force every SQL path to participate.

## What this evidence does not establish

The login-identity and revocation experiments are promising but deliberately bounded. They do not prove:

- complete discovery/fencing of every tenant session across an application fleet;
- absence of races with concurrent connection creation or credential rotation;
- correctness with external poolers, transaction pooling, proxies or managed database gateways;
- termination authority can be safely delegated with least privilege;
- identity-to-tenant connection routing, pool partitioning, user-level attribution or lifecycle operations are production-ready;
- authority changes are serialized against every application and database write path;
- all tables and all SQL paths are covered by the demonstrated RLS/lock controls;
- deadlock-free multi-tenant operations, lock-key collision governance, or SERIALIZABLE isolation behaviour.

In particular, the test uses disposable superuser authority for backend termination. This is not a proposed production privilege model.

## Architecture interpretation

Candidate B (distinct database login identities) now has stronger experimental support as an identity-authenticity mechanism than caller-settable custom GUCs. The experiments also show that identity authenticity and revocation are separate concerns:

- `NOLOGIN` blocks future authentication but does not evict existing sessions.
- Backend termination can evict observed sessions and cause transaction rollback, but the tested administrator-driven mechanism is not yet a safe fleet-wide revocation protocol.
- Pool eviction/reconnection behaviour was demonstrated for direct node-postgres pools in one process, not for a distributed application or external pooler.
- The GUC-based authority-lock prototype still has identity-provenance, direct-SQL bypass and stale-snapshot gaps.

**No candidate is selected or approved by this evidence.** Candidate B must remain under evaluation alongside the signed-context and trusted-gateway options. Any production design needs explicit proof of identity provenance, connection routing, revocation fencing, least-privilege administration, transaction isolation policy, complete SQL-path coverage, failure recovery and auditability.

No provider, database role topology, credential manager, secret, migration, deployment or customer-data permission is authorised by this document.
