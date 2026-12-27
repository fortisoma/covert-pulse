# PostgreSQL Authenticated Tenant Context — Design Options (Proposed)

**Status:** Research and design evaluation only. No option is selected or approved. No production implementation, key, provider, role, migration, deployment or customer-data permission is authorised.

## 1. Problem statement

The current repository sets transaction-local `app.tenant_id` and `app.user_id` values and performs membership and tenant-status preflight queries. The RLS prototype additionally compared the tenant setting to the protected row and checked membership through a restricted predicate.

The exact-head disposable tests establish four separate facts:

1. Transaction-scoped advisory locks can order protected work and authority changes at PostgreSQL READ COMMITTED when every relevant path uses the same lock protocol.
2. A direct SQL path that does not acquire the lock can bypass that voluntary ordering.
3. A REPEATABLE READ transaction can retain a pre-revocation authority snapshot and admit a protected read after revocation commits.
4. Both custom GUC values are caller-settable. Checking a valid tenant/user pair does not authenticate who supplied it; arbitrary SQL can replace both with another valid pair.

Therefore **identity provenance**, **authority freshness**, and **complete enforcement coverage** are independent requirements. Solving only one does not solve the others.

## 2. Required security properties

Any candidate must demonstrate all of the following before production consideration:

- **Authenticity:** the database enforcement boundary can distinguish a server-authenticated principal from caller-asserted values.
- **Binding:** proof binds issuer, internal subject, tenant, effective role/authority version, audience, expiry, and a transaction/request nonce. No proof for one principal or tenant is valid for another.
- **Integrity:** runtime SQL cannot mint, modify, widen, or re-sign proof.
- **Freshness:** membership revocation, role downgrade, tenant suspension, session revocation and emergency deny take effect according to a documented maximum staleness bound.
- **Isolation-level correctness:** behaviour is safe at every supported isolation level; a design must not rely on a stale transaction snapshot for current authority.
- **Coverage:** SELECT, INSERT, UPDATE, DELETE, views, functions, triggers, background jobs, maintenance paths and all tenant-owned relations are protected by an unavoidable boundary.
- **Least privilege:** runtime credentials cannot read signing secrets, alter trust registries, disable RLS, assume privileged roles, or bypass the verifier.
- **Failure safety:** missing, malformed, expired, replayed, revoked or unverifiable proof fails closed; uncertain commits and verifier outages have explicit behaviour.
- **Operational recovery:** rotation, compromise, restore/rollback, key revocation, fleet propagation and incident response are testable.
- **Auditability:** the system records trusted actor, tenant, authority version, proof/key identifier and decision outcome without recording reusable proof or secrets.

## 3. Candidate A — Server-signed transaction context, verified in PostgreSQL

### Shape

A trusted application boundary resolves the authenticated session and active membership, then signs a short-lived canonical context envelope using a private signing key held outside PostgreSQL and outside the runtime database credential. The envelope binds at least:

- issuer and audience;
- internal user and tenant IDs;
- effective role and authority-version/revision;
- issued-at and expiry;
- unique request/transaction nonce;
- protocol and canonicalisation version.

The application supplies the signed envelope to the database transaction. RLS calls a narrowly scoped verifier that validates the signature using a public verification key, checks the envelope scope and time window, and checks current authority state through a freshness-safe mechanism. The runtime role receives no signing capability and cannot update verifier keys or authority records.

### Strengths

- Separates identity proof from caller-controlled GUC values.
- A public-key verifier avoids placing a signing secret in PostgreSQL.
- The same protocol can be provider-neutral and bind human, agent or service actor types explicitly if future policy allows them.
- Can preserve shared runtime infrastructure without granting the runtime role cross-tenant role memberships.

### Critical design questions

- PostgreSQL needs a reviewed, maintained signature-verification implementation. Extension availability, cryptographic implementation, algorithm policy, key parsing and upgrade support must be evaluated; do not assume a built-in Ed25519 verifier exists.
- A public key stored in the database is not secret, but its trust-registry updates must be controlled independently from the runtime role.
- A signed token in a GUC is still caller-readable and replayable. The nonce and transaction binding must make replay harmless or reject it. A proof must never be transferable to a different tenant, subject, role, request or authority version.
- The verifier must obtain current authority under a snapshot model that remains correct for supported isolation levels. The REPEATABLE READ negative control rules out assuming that a VOLATILE function plus advisory lock alone refreshes a transaction-wide snapshot.
- Key rotation and emergency revocation need a current, independently protected trust-state check; a cached old public key or signed old authority assertion must not revive a revoked identity.
- SQL injection within an already authenticated request may be able to reuse that request's own proof. The threat model must distinguish same-principal request compromise from cross-principal impersonation.

### Required proof before selection

Prototype signature verification using the intended PostgreSQL deployment/version; prove that the runtime role cannot forge, alter, replay across principal/tenant/transaction, or bypass the proof; test authority changes under READ COMMITTED, REPEATABLE READ and SERIALIZABLE; test key rotation, key revocation, restore rollback and verifier outage.

**Assessment:** promising candidate for further research, not selected.

## 4. Candidate B — Distinct database identities / tenant-scoped credentials

### Shape

Use distinct database login identities or credentials for security domains, with the database deriving identity from the authenticated connection rather than caller-settable context. This could mean per-tenant identities, per-service identities, or a more granular model.

### Strengths

- Database-authenticated role identity is a stronger provenance anchor than a caller-settable custom GUC.
- RLS can bind access to `session_user` or a role mapping rather than trusting an asserted user ID.
- Does not require an in-database signature verifier.

### Critical design questions

- A shared application credential that can `SET ROLE` into every tenant role is not a meaningful isolation boundary against compromise of that credential.
- Per-tenant/per-user role and credential cardinality, pool partitioning, connection churn, rotation, provisioning, revocation, restore and operational complexity may be substantial.
- Tenant role identity may not identify the human user; user-level attribution still needs a separate trusted mechanism.
- Poolers and transaction pooling can alter session identity assumptions and must be tested explicitly.
- Cross-tenant administration and support access require carefully bounded, independently audited elevation paths.

### Required proof before selection

Demonstrate that compromise of one tenant's runtime credential cannot assume or authenticate as another tenant; test pooler semantics, connection reuse, revocation latency, role lifecycle, operational scale and trusted user attribution.

**Assessment:** strong database identity primitive, but potentially high operational cost and does not alone solve human actor attribution.

## 5. Candidate C — Trusted database gateway / query broker

### Shape

Application workloads do not receive direct PostgreSQL credentials. A separately trusted gateway authenticates the application workload, validates signed tenant context and mediates all database operations. Direct database network access is restricted to the gateway and approved administration paths.

### Strengths

- Centralises identity verification and can make it difficult for arbitrary application SQL to reach PostgreSQL outside the policy boundary.
- Can enforce request/transaction context, connection identity, statement policy, rate limits and audit.
- Could support a narrow database API instead of exposing direct table access.

### Critical design questions

- The gateway becomes a high-value trusted computing base and must be hardened, independently deployed, observable and resilient.
- If application services can bypass it with retained database credentials, the boundary is illusory.
- SQL parsing/rewriting is not a substitute for database-enforced row/authority policy.
- Availability, latency, connection multiplexing, transactions, streaming, prepared statements and failover require careful design.
- The gateway still needs a safe authority-freshness mechanism and tenant-specific authorization.

### Required proof before selection

Network and credential tests proving no bypass route; adversarial SQL tests; transaction and prepared-statement compatibility; multi-instance failure and failover tests; independent security review.

**Assessment:** potentially robust enforcement choke point, but substantial infrastructure and operational scope.

## 6. Candidate D — Narrow stored-procedure / database API boundary

### Shape

Remove direct runtime table privileges and expose a constrained set of database functions or procedures. The application calls only these APIs; each operation derives or validates authenticated context and applies tenant and authority policy inside the database.

### Strengths

- Reduces the number of SQL paths requiring review.
- Can centralise transaction ordering and authority checks.
- Limits accidental omission of tenant predicates in application queries.

### Critical design questions

- SECURITY DEFINER ownership, search_path, EXECUTE grants, function volatility, dynamic SQL and owner bypass must be reviewed rigorously.
- A function that merely accepts caller-supplied tenant/user IDs or copies them into GUCs does not authenticate identity.
- Every exposed function must share the same identity and freshness protocol.
- Function API evolution and application delivery may become more tightly coupled to database migrations.

### Required proof before selection

Prove runtime roles have no direct table access; all procedures enforce authenticated context and freshness; no function grants unintended authority; verify concurrency and isolation-level behaviour.

**Assessment:** useful as an enforcement complement; not an identity provenance solution by itself.

## 7. Comparative view

| Candidate | Principal provenance | Arbitrary SQL resistance | Freshness problem | Main cost |
|---|---|---|---|---|
| A. Signed context | Cryptographic proof | Strong if verifier is unavoidable | Still must be solved | Crypto verifier and key lifecycle |
| B. DB identities | Authenticated DB login | Strong within credential boundary | Revocation and pool lifecycle | Role/credential scale |
| C. Gateway | Gateway-authenticated caller | Strong only if direct DB bypass is impossible | Still must be solved | New trusted infrastructure |
| D. Stored procedures | Depends on supplied proof | Reduces direct SQL paths | Still must be solved | API and DB coupling |

These candidates are composable rather than mutually exclusive. For example, signed context plus a narrow stored-procedure boundary may reduce verifier exposure; a gateway may front distinct tenant credentials. No combination is selected.

## 8. Mandatory adversarial acceptance matrix

Before production design approval, automate at least:

1. Tenant-only GUC substitution.
2. User-only GUC substitution.
3. Complete valid tenant/user pair substitution.
4. Altered role or authority-version claim.
5. Cross-tenant proof replay.
6. Cross-user proof replay.
7. Same proof replay in a second transaction.
8. Expired, not-yet-valid, malformed and wrong-audience proof.
9. Revoked key and retired key use.
10. Membership revocation racing protected SELECT and mutation.
11. Role downgrade racing privileged mutation.
12. Tenant suspension racing every protected relation.
13. Direct SQL, prepared statement, view, function, trigger and background-worker paths.
14. READ COMMITTED, REPEATABLE READ and SERIALIZABLE.
15. Pool reuse, independent pools, multiple processes and supported poolers.
16. Connection creation racing revocation.
17. Multi-tenant operations in opposing lock orders and deadlock recovery.
18. Key rotation, primary restore, stale backup restore and rollback attempts.
19. Verifier/authority-store outage and uncertain commit.
20. Runtime credential compromise with no access to signing authority or trust-registry mutation.

Expected outcomes must be explicit per case; tests that reproduce a vulnerability must remain labelled negative controls.

## 9. Current decision and gates

- **No candidate selected.**
- Do not implement a signature scheme, install a PostgreSQL extension, provision roles, create keys, select a provider, change grants or migrate production data under this document.
- Keep the existing authenticated-principal resolver and session contracts as application-level abstractions; they do not yet authenticate the PostgreSQL custom settings against arbitrary SQL.
- Keep customer-facing routes, real customer-data processing and production deployment blocked.
- Next research increment: produce a minimal threat-modelled proof-of-concept for Candidate A and compare it with a two-tenant database-login prototype for Candidate B. Use disposable databases and synthetic identities only. Do not select based on prototype convenience alone.

## B7 prototype evidence update

The bounded disposable PostgreSQL 16 evidence from both exact-head CI runs is recorded in [PostgreSQL identity-boundary prototype evidence — B7](./postgres-identity-boundary-b7-evidence.md). Distinct database login identities resisted GUC substitution in the tested forced-RLS fixture; direct PostgreSQL backend termination and node-postgres pool eviction/reconnection denial were demonstrated for bounded observed sessions. The evidence also confirms that `NOLOGIN` alone does not terminate existing sessions. These results do not select Candidate B or establish a production fleet-wide revocation protocol. Known GUC identity-provenance, direct-SQL authority-lock bypass, REPEATABLE READ stale-snapshot and tenant-suspension preflight gaps remain open.

## B8 mandatory database API evidence update

The bounded disposable PostgreSQL 16 B8 experiment is recorded in [PostgreSQL mandatory database API boundary — B8 evidence](./postgres-mandatory-database-api-b8-evidence.md). The tested runtime role had no direct SELECT, UPDATE, DELETE or TRUNCATE access and could use its specifically granted read function. The paired-GUC negative control still admitted a different valid tenant/user pair, confirming that the database API boundary does not authenticate identity context. Both push and pull-request PostgreSQL jobs passed on tested head `77ffacf43e4de1bbaf11934d0ca8ab047641e8dc`. This supports Candidate D only as an enforcement complement; it does not select a design or authorise production use.
