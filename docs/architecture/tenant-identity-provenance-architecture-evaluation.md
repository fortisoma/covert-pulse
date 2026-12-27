# Tenant Identity Provenance — Architecture Evaluation

**Status:** Evaluation only — no option selected or approved  
**Scope:** PostgreSQL tenant identity and row-level security for the COVERT PULSE platform  
**Applies to:** PR #4, draft and unmerged  
**Implementation authority:** None

## 1. Decision to be made

The current repository transaction adapter sets transaction-local PostgreSQL custom settings:

- `app.tenant_id`
- `app.user_id`

It then checks active membership and tenant status before running repository work. Transaction-local settings reduce accidental connection-pool context leakage, but they are still caller-settable by any client holding the shared runtime database credential. PostgreSQL RLS policies that trust those values therefore do not independently authenticate the caller's tenant or user.

The current diagnostic has reproduced both read and write access after replacing the settings with another valid fixture identity. This establishes a database trust-boundary limitation for a caller able to issue arbitrary SQL under the shared runtime role. It does **not** establish that an unauthenticated internet caller can connect directly to PostgreSQL.

The architecture decision must explicitly state whether arbitrary SQL execution under the shared runtime credential (including SQL injection or a compromised application process) is inside the threat model. If it is, GUC values alone cannot be treated as authenticated identity.

## 2. Security invariants

Any selected design must demonstrate all of the following:

1. The tenant and user used by PostgreSQL are derived from a server-verified principal, not accepted as caller assertions.
2. A runtime SQL caller cannot change tenant/user identity by setting custom GUCs or calling an alternate SQL path.
3. Context is bound to a specific issuer, subject, tenant, audience, authority version and validity interval.
4. Replaying or altering context cannot grant another principal's authority. Replay semantics must be explicit and tested.
5. Membership revocation, role downgrade and tenant suspension have a defined ordering against in-flight protected transactions.
6. All protected read and write paths enforce the same authority predicate; repository-only checks are insufficient if direct table SQL remains available.
7. Failure, timeout, stale authority, malformed context and uncertain commit outcomes fail closed.
8. The runtime role retains least privilege. It cannot mutate membership/tenant authority, assume privileged roles, read key material, disable RLS or bypass the approved database API.
9. Audit attribution records the verified actor and tenant, not untrusted request fields or mutable GUCs.
10. Connection pooling, retries, transaction boundaries and operational recovery do not weaken these invariants.

## 3. Candidate patterns

### A. Shared runtime role with caller-settable GUCs

**Description:** Current pattern. Application code writes tenant/user values with transaction-local `set_config`; RLS policies compare rows against those values.

**Strengths**
- Simple and inexpensive.
- Works naturally with pooled connections when transactions are correctly scoped.
- RLS can catch missing tenant predicates and ordinary application query mistakes.

**Limitations**
- The settings are not credentials and can be replaced by a SQL caller with the runtime role.
- Does not defend against arbitrary SQL execution under that role.
- Repository-level membership and suspension checks can be bypassed by direct SQL unless equivalent rules are unavoidable in database enforcement.

**Assessment:** Useful defense-in-depth only. Not acceptable as the sole identity boundary if arbitrary SQL under the runtime role is in scope.

### B. Database identity per tenant or principal

**Description:** PostgreSQL authenticates distinct database roles or identities and policies derive authority from the authenticated database session identity, with a controlled mapping to application principals.

**Strengths**
- Identity is established by database authentication rather than caller-settable custom settings.
- Can make tenant identity difficult to forge from SQL executed under a different role.
- Clear database-native audit attribution is possible.

**Costs and risks**
- Role cardinality, lifecycle, provisioning, credential rotation and connection-pool partitioning can become substantial.
- Session pooling and role switching must not allow identity to bleed between requests.
- A shared application credential that can freely `SET ROLE` or assume tenant roles would defeat the purpose.
- User-level roles may create operational complexity disproportionate to the product's scale.

**Evidence required**
- Demonstrate the exact role topology and prove the runtime credential cannot assume another tenant's role.
- Test pool reuse, connection reset, revocation, role removal, credential rotation and concurrent authority changes.
- Prove that the application cannot select an arbitrary identity merely by issuing SQL.

**Assessment:** Strong database-native provenance when implemented with genuinely isolated credentials/roles, but operational and pooling costs must be measured.

### C. Server-issued signed tenant-context proof

**Description:** A trusted server-side issuer creates a short-lived, integrity-protected proof after verifying the external session and authoritative membership. PostgreSQL verifies the proof before trusting tenant/user context. A public-key signature model is a candidate because the database verifier needs only public verification material; private signing authority remains outside the database.

A proof would need to bind at least issuer, subject, tenant, audience, authority version, issued-at/expiry, and a unique context or transaction identifier. The exact fields and replay model are undecided.

**Strengths**
- Separates identity issuance from SQL caller control.
- Can preserve a shared database connection pool without granting the runtime SQL role authority to mint proofs.
- Public-key verification avoids placing a signing secret in PostgreSQL.

**Costs and risks**
- Requires a protected signing service/key boundary and key rotation/revocation operations.
- The database must validate proof authenticity and freshness using a narrowly scoped, hardened verifier.
- A signed proof is a bearer capability: theft and replay must be addressed.
- One-time proof claims introduce durable state, contention, retry and ambiguous-commit handling.
- A proof that is valid for too long may remain usable after revocation unless authority version/freshness is checked against current authoritative state.
- Putting the signing key in the same application process that is assumed compromised by the threat model may not provide the required separation.

**Evidence required**
- Demonstrate that runtime SQL credentials cannot obtain signing authority or access private key material.
- Verify proof signature, audience, tenant, subject, authority version, expiry, malformed encodings and key-state changes.
- Test cross-tenant/user substitution, replay, duplicate use, concurrent use, revocation, suspension, clock failure, key rotation and uncertain commit.
- Prove the database verifier does not trust caller-supplied claims before cryptographic validation.
- Review verifier ownership, EXECUTE grants, `search_path`, RLS behaviour, error disclosure and key custody.

**Assessment:** Promising shared-pool candidate if the issuer is genuinely outside the compromised runtime SQL boundary and the replay/freshness protocol is tractable. Not selected.

### D. Restricted database API with no direct business-table access

**Description:** Revoke direct runtime access to protected tables and expose a small set of reviewed database functions/procedures for business operations.

**Strengths**
- Reduces the SQL surface and makes enforcement points easier to inventory.
- Can centralise row locking, tenant-status checks, audit writes and atomic business transitions.
- Prevents accidental direct-table access where grants are correctly configured.

**Limitations**
- A function receiving tenant/user IDs from the caller does not authenticate those IDs.
- SECURITY DEFINER does not make caller-supplied identity trustworthy.
- SQL injection can still invoke functions available to the runtime role, so each function must independently authenticate context and validate arguments.
- Function ownership, grants, search path, row_security, dynamic SQL and error handling become critical security boundaries.

**Evidence required**
- Exact function inventory and minimal grants; no direct table DML/SELECT where not required.
- Verified identity input (e.g. an approved signed proof or authenticated database role), not raw IDs.
- Adversarial tests against every exposed function, including cross-tenant arguments and replay.
- Hardened SECURITY DEFINER review and proof that privileged functions cannot be assumed or repurposed.

**Assessment:** Valuable as a complementary surface-reduction measure. Not a complete identity solution by itself.

### E. Separate database per tenant

**Description:** Tenant data is isolated into distinct databases and credentials/pools, potentially with a shared control plane.

**Strengths**
- Strong blast-radius reduction between tenants when credentials and network boundaries are genuinely separate.
- Tenant context is less dependent on row predicates for cross-database separation.

**Costs and risks**
- Provisioning, migrations, backups, restore, monitoring, connection management and cross-tenant reporting become more complex.
- Shared credentials or broad control-plane access can reintroduce cross-tenant risk.
- Does not by itself solve user authentication or within-tenant authorisation.

**Assessment:** Potentially appropriate for higher-assurance or larger tenants, but likely a heavier operating model. No decision.

## 4. Cross-cutting concurrency requirement

Identity provenance and authority freshness are separate problems. A valid proof or database role must not keep authority alive indefinitely after membership revocation, role downgrade or tenant suspension.

The selected design must define one serialisation boundary shared by:
- protected tenant transactions,
- membership revocation and role changes,
- tenant suspension/reactivation.

A protected transaction that obtains authority first may complete before the authority mutation commits. If the authority mutation commits first, subsequent protected work must reject. Lock acquisition and authority read must be inseparable from the caller's perspective and held in the same transaction as the protected work.

Candidate lock mechanisms already documented (including advisory-lock and narrowly scoped SECURITY DEFINER row-lock approaches) remain evaluations only. Their exact PostgreSQL privilege requirements, RLS interactions, lock ordering, transaction isolation behaviour and failure modes require disposable PostgreSQL 16 proof. Do not add broad UPDATE grants to the runtime role merely to obtain row locks.

## 5. Comparative summary

| Pattern | Resists forged GUCs | Pooling complexity | SQL-injection boundary | Operational burden |
|---|---|---|---|---|
| Caller-set GUCs | No | Low | No protection against arbitrary SQL under shared role | Low |
| Per-tenant/principal DB identity | Yes, if role separation is real | High | Stronger, bounded by that role's grants | High |
| Signed server context | Yes, if signer is isolated and DB verifies proof | Medium | Can resist caller-forged identity; SQL can still exercise that caller's valid authority | Medium–high |
| Restricted DB API | Not by itself | Low–medium | Reduces surface; does not authenticate caller alone | Medium–high |
| Database per tenant | Strong cross-database boundary if credentials are isolated | High | Limits cross-tenant reach; within-tenant authority remains | Very high |

These are qualitative design assessments, not measured results or guarantees.

## 6. Provisional evaluation direction (not a decision)

For a shared-database, pooled-connection platform, the most promising pattern to investigate first is:

1. a server-issued, short-lived signed context proof with private signing authority isolated from the ordinary runtime SQL credential;
2. a narrow database verifier that validates proof authenticity and binds the verified principal to current membership/tenant authority;
3. restricted database APIs or RLS policies that make the verified context unavoidable for every protected operation;
4. a separately proven concurrency mechanism for revocation, role changes and tenant suspension.

This is a research order, **not an approved architecture**. It must be compared against isolated database identities using a concrete threat model, operational cost and PostgreSQL 16 proof. If the signing authority cannot be separated from the compromised component in scope, this candidate is not sufficient.

## 7. Required decision record before implementation

The decision owner must explicitly resolve:

- Whether arbitrary SQL under the runtime database credential is in scope.
- Whether application-process compromise, SQL injection, database-role compromise and privileged DBA compromise are separate threat levels.
- The chosen identity source, issuer and cryptographic/database trust anchor.
- Proof lifetime, replay semantics, revocation freshness and authority-version handling.
- Key custody, rotation, emergency revocation, recovery and audit.
- Database role/function ownership and exact grants.
- Connection-pool and transaction behaviour.
- Concurrency protocol and PostgreSQL isolation-level support.
- Operational failure, timeout, retry and uncertain-commit semantics.
- Residual risk accepted and evidence required for release.

No provider, cryptographic library, key service, database role topology, migration or production configuration is selected by this document.

## 8. Acceptance gate

Before customer data can be processed, the approved implementation must pass the PostgreSQL 16 security-proof matrix in `session-lifecycle-contract.md`, including:
- forged tenant/user context rejection;
- proof tampering, replay, expiry and revocation tests (if proof-based);
- direct-table and database-function adversarial tests;
- suspended-tenant read and write rejection;
- two-connection revocation, role-change and suspension ordering;
- active-tenant positive controls;
- least-privilege runtime-role assertions;
- lock timeout, deadlock, connection loss and ambiguous-commit tests;
- exact migration, role/grant and test evidence tied to the tested commit.

Until then, current RLS is defense-in-depth only for ordinary application query mistakes, and customer-data processing remains blocked.


## 9. Controlled prototype protocol

The three candidate patterns are to be compared using the common PostgreSQL 16 experiment protocol in [PostgreSQL Identity Boundary Prototype Protocol](./postgres-identity-boundary-prototype-protocol.md). It defines the shared attacker model, positive and negative controls, replay/pooling/concurrency exercises, hard-gate failures and evidence record. The protocol authorises disposable experiments only; it selects no architecture and grants no implementation authority.
