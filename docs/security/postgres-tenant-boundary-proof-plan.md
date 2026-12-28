# PostgreSQL tenant-boundary proof plan

**Status:** Verification specification only. Not an implementation, approval, migration, or claim that the current database boundary is secure.

**Target:** PostgreSQL 16, using the production-shaped runtime login role and two or more independent database connections.

**Branch context:** COVERT PULSE PR #4, `feat/contractor-growth-platform-v1`.

## 1. Purpose and proof standard

This plan turns the tenant-boundary gaps found in migrations 001–006 into executable acceptance evidence. The proof must exercise direct SQL under the runtime role, not only repository methods. It must distinguish:

- identity provenance: who the server has authenticated;
- tenant authority: whether that identity currently has an active membership and what role it has;
- tenant lifecycle: whether the tenant is currently active;
- concurrency ordering: which operation wins when authority changes race with protected work;
- database privilege boundaries: what the runtime login can and cannot do independently of RLS.

A passing repository/unit test is not a substitute for these PostgreSQL proofs. A passing proof against a NOLOGIN fixture role is not evidence of production runtime-role parity.

## 2. Protected relation inventory

The current tenant-owned relation inventory to test is:

| Relation | Runtime-role operations to exercise | Current policy gap to prove/fix |
|---|---|---|
| `tenants` | SELECT | Policy checks membership but not tenant active status. |
| `tenant_memberships` | SELECT | Context is caller-settable; own-row policy does not establish authenticated identity. |
| `enquiries` | SELECT, INSERT, UPDATE | Membership predicate does not include active tenant status. |
| `follow_up_tasks` | SELECT, INSERT, UPDATE | Membership predicate does not include active tenant status. |
| `enquiry_activities` | SELECT, INSERT | Membership predicate does not include active tenant status. |
| `audit_events` | SELECT, INSERT (subject to actual grants) | Membership predicate does not include active tenant status; append-only trigger remains independently required. |
| `quotes` | SELECT, INSERT, UPDATE | Membership predicate does not include active tenant status. |
| `invoices` | SELECT, INSERT, UPDATE | Membership predicate does not include active tenant status. |
| `invoice_payments` | SELECT, INSERT | Membership predicate does not include active tenant status; ledger immutability remains independently required. |
| `invoice_payment_idempotency` | SELECT, INSERT, UPDATE | Membership predicate does not include active tenant status. |

The test setup must first assert the actual connected role and effective privileges. An operation denied by a missing table privilege proves the grant boundary, not the RLS predicate. Record those outcomes separately.

## 3. Fixture topology

Create at least:

- Tenant A, active, with User A active as owner and User B active as a lower-privilege member.
- Tenant B, active, with User C active.
- Tenant C, suspended, with User D still holding an active membership.
- A second membership for User A in Tenant B only if multi-tenant identity selection is explicitly supported by the fixture.
- At least one representative row in every protected business relation for each tenant where schema constraints permit it.

Use deterministic UUIDs and fixture cleanup. Run the assertions after migrations 001–006 have been applied to a clean PostgreSQL 16 database. Run as the actual production-shaped LOGIN/NOSUPERUSER/NOBYPASSRLS runtime role, not as the migration owner or a superuser.

## 4. Active-tenant positive controls

For Tenant A / User A, establish the intended context using the currently supported server-side path, then execute direct SQL against every relation in section 2.

Expected:

1. SELECT returns only Tenant A rows and no Tenant B/C rows.
2. Permitted INSERT operations can create rows only with Tenant A tenant_id and the expected actor attribution.
3. Permitted UPDATE operations can affect only Tenant A rows and cannot move a row to another tenant.
4. A missing tenant or user setting yields no rows and rejects writes.
5. A malformed UUID context fails closed; it must not broaden access or fall back to an unscoped query.
6. The runtime role cannot mutate tenant status or membership authority, grant itself privileges, or inherit an elevated role.

These controls must be checked independently of repository-level tenant filters.

## 5. Suspended-tenant direct-SQL negative controls

Set Tenant C to suspended using the privileged fixture/setup connection while leaving User D's membership active. Then connect as the runtime role and set the context to Tenant C / User D.

For every relation in section 2:

- SELECT must return no protected rows.
- INSERT must be rejected.
- UPDATE must affect zero rows or be rejected, and must not alter any row.
- Any permitted write attempt must be checked by reading back through the privileged fixture connection.
- The tenant metadata and membership metadata expectations must be explicit; a suspended tenant must not remain visible merely because membership.status is active.

Do not accept a test that only calls `withTenantTransaction`: the point is to prove the direct-SQL/RLS boundary without repository checks.

A denied INSERT due solely to a missing privilege is recorded as a grant denial, not as proof that the RLS policy enforces suspension. Where the runtime role has the privilege, the policy itself must deny it.

## 6. Cross-tenant and forged-context adversarial controls

The current design uses application-defined settings `app.tenant_id` and `app.user_id`. PostgreSQL custom settings can be assigned by a client holding the runtime database credentials. Therefore, with the current implementation, a test that calls `set_config` with another known tenant and an active member's user ID may succeed. That is a known limitation, not a passing security property.

The proof must include two distinct stages:

### 6.1 Characterise current behaviour

As the runtime role, overwrite both settings with Tenant B / User C, then query the protected relations directly.

- Capture whether Tenant B data becomes visible or mutable.
- Mark a successful substitution as a **security-proof failure / known exposure**, not as an expected pass.
- Verify that transaction-local settings do not leak to a later pooled transaction after commit, rollback, cancellation and connection reuse.

### 6.2 Verify the selected future trust model

Before claiming resistance to arbitrary SQL under the shared runtime role, an explicit design decision is required. Candidate families include a server-authenticated context proof verified inside PostgreSQL, or a materially different database identity/connection architecture. Neither is selected or authorised by this document.

After a design is separately approved and implemented, test:

- Missing, malformed, expired and altered proof.
- Proof issued for Tenant A replayed for Tenant B.
- Proof issued for User A replayed for User C.
- Role or authority-version substitution.
- Cross-transaction replay where the design claims transaction binding.
- Proof reuse after membership revocation, role downgrade and tenant suspension.
- Key/service outage, rotation overlap and uncertain verification result.
- No secret material in function definitions, database settings, logs, errors, traces or grants.

A plain SECURITY DEFINER wrapper around caller-supplied tenant/user settings is not proof of identity provenance.

## 7. Two-connection authority-ordering tests

Use independent connections and explicit barriers so the order is deterministic and reproducible. Record transaction IDs, isolation level, lock wait duration, SQLSTATE and final committed state.

For each authority mutation, test both orderings:

### 7.1 Protected transaction obtains authority first

1. Connection A begins a protected transaction.
2. A acquires the selected authority serialization mechanism and completes the authoritative tenant/membership check.
3. A pauses at a barrier before business work.
4. Connection B attempts the authority mutation.
5. B must wait for A's authority boundary.
6. A performs its protected operation and commits.
7. B may then commit the authority mutation.
8. A new transaction must observe the changed authority and reject the next protected operation.

Repeat for:
- membership revocation;
- membership suspension;
- role downgrade;
- tenant suspension.

### 7.2 Authority mutation commits first

1. Connection B acquires the authority mutation boundary and commits revocation, suspension or role downgrade.
2. Connection A then begins its protected transaction.
3. A must read the committed authority state and reject before any protected business read/write.
4. Verify no business side effect was committed.

### 7.3 Lock ordering and contention

- Two normal protected transactions for the same active member should be able to proceed concurrently where the chosen mechanism intends shared access.
- A tenant suspension must conflict with all protected transactions for that tenant.
- A membership mutation must conflict with protected transactions for that exact tenant/user membership.
- Operations touching tenant and membership scopes must use one documented lock order.
- Exercise two users in one tenant and one user across two tenants to detect accidental over-serialization or incorrect lock-key scope.
- If advisory locks are selected, test namespace separation, key derivation stability and collision-induced contention. A collision may cause extra waiting but must never create a bypass.
- If row locks are selected, prove exact column-level privileges and RLS behaviour under the actual function owner.

## 8. Isolation levels and failure behaviour

Run the concurrency suite at READ COMMITTED and at every stronger isolation level the application may use (at minimum REPEATABLE READ; include SERIALIZABLE if enabled).

The protected operation must fail closed when any of the following occurs:

- lock acquisition timeout;
- statement or transaction timeout;
- deadlock;
- serialization failure or stale-snapshot conflict;
- connection loss before authority is established;
- connection loss during protected work;
- connection loss during COMMIT / unknown commit acknowledgement;
- helper function error, missing function, permission denial or unexpected return shape;
- malformed context or proof;
- database failover / primary change during the operation, if supported by the test topology.

No infrastructure failure may be converted into “no membership” in a way that grants access, nor into a success-shaped empty result that allows business logic to continue. An uncertain commit must be resolved using durable idempotency state; it must not be guessed.

## 9. SECURITY DEFINER review checklist

For every privileged helper introduced by a future approved design, record and assert:

- Dedicated NOLOGIN, NOSUPERUSER owner; BYPASSRLS only if specifically required and justified.
- No ownership of application tables and no membership in the runtime role.
- Exact column/table privileges; no broad grants for convenience.
- PUBLIC EXECUTE revoked; EXECUTE granted only to the designated runtime login.
- Fixed `search_path`; schema-qualified object references; no dynamic SQL.
- Explicit `row_security` behaviour and proof against RLS recursion/bypass.
- Minimal return values; no arbitrary identity-directory query capability.
- Bounded lock/statement timeouts and safe SQLSTATE mapping.
- Authority-change audit attribution, actor authorization and idempotency.
- Default privileges and PUBLIC grants reviewed, not just direct grants.

Do not repurpose `covert_pulse_identity_lookup_owner` for broader authority or lock duties without a separate privilege review. Its existing function is a narrowly scoped identity-to-membership lookup.

## 10. Evidence required for acceptance

The evidence bundle must include:

1. PostgreSQL version and clean migration sequence.
2. Effective runtime-role attributes, memberships, ownership and relation/function privileges.
3. Per-relation positive and negative SQL results.
4. Suspended-tenant read/write results for every protected relation.
5. Current GUC-substitution characterisation and the approved future-proof result, if that threat is in scope.
6. Two-connection traces for both operation orderings for each authority mutation.
7. Isolation-level, timeout, deadlock, connection-loss and uncertain-commit outcomes.
8. Test command, runner version, complete logs and commit SHA.
9. Independent review of privileged functions, grants and threat-model residual risks.

## 11. Current disposition

**Not yet proven.** The current migrations do not consistently enforce active tenant status in business-table RLS predicates, and the current custom GUC context is caller-settable by the runtime database role. Authority changes are not yet serialized against protected transactions.

This plan does not implement or approve a lock mechanism, signed context, new database role, grant, migration, provider, deployment or customer-data processing. Keep PR #4 draft, open and unmerged until the selected design is approved and the complete PostgreSQL 16 evidence bundle passes review.


## 11. Next disposable experiment — mandatory database API boundary (B8)

The direct-SQL negative control demonstrates that a voluntary advisory-lock convention is insufficient while the runtime role retains direct access to tenant-owned tables. The next bounded experiment should test whether a narrow database API can make the convention unavoidable without prematurely selecting a production design.

### Hypothesis

A runtime role with no direct privileges on tenant-owned relations, and only EXECUTE on a reviewed set of narrowly scoped database functions, cannot bypass tenant authorization or authority serialization by issuing arbitrary table SQL.

This is a disposable PostgreSQL 16 prototype using synthetic tenants and data. It does not authorize a production migration, new production role, credential, provider, or deployment.

### Prototype construction

1. Create a non-owner, non-superuser runtime role with NOBYPASSRLS, no schema CREATE, no role membership, and no direct SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES or TRIGGER privileges on tenant-owned relations.
2. Revoke PUBLIC execution on the prototype API functions. Grant the runtime role only the exact EXECUTE privileges required for tested operations.
3. Implement a minimal set of SECURITY DEFINER functions for representative enquiry read, create, update, membership revocation and tenant suspension operations. Do not accept caller-supplied tenant/user identity as authenticated facts.
4. Pin a safe search_path on every definer function, schema-qualify referenced objects, use a non-login least-privilege function owner, keep RLS enabled and forced, and prove the function owner does not bypass RLS. Avoid dynamic SQL in the first prototype.
5. Ensure each protected function acquires the shared authority lock before reading current authority and touching tenant data. Authority-changing functions acquire the corresponding exclusive lock before mutation. Define one deterministic lock ordering for tenant and membership scopes.
6. Check current tenant lifecycle and membership state inside the protected database operation. Do not rely on a preflight performed in an earlier application request.
7. Reject unsupported isolation levels explicitly in the prototype. At minimum, test READ COMMITTED and REPEATABLE READ. A function running inside a REPEATABLE READ transaction cannot be assumed to escape the caller's transaction snapshot; do not claim that moving SQL into a function solves stale-snapshot admission by itself.

### Required positive controls

- The runtime role can perform only the explicitly granted API operations.
- The API derives or validates tenant and actor identity from an independently authenticated source; merely copying custom GUCs into local variables is not sufficient.
- A Tenant A API operation cannot read or mutate Tenant B records.
- Membership revocation and tenant suspension serialize against protected operations using the same mandatory database path.
- Concurrent connection creation, repeated API calls in one transaction, lock timeout, deadlock, cancellation and connection loss have deterministic outcomes.
- All business relations and every supported operation are inventoried; no untested direct relation or alternate function path remains.

### Required negative controls

- Direct SELECT, INSERT, UPDATE, DELETE, TRUNCATE, DDL and trigger creation by the runtime role fail at the privilege boundary.
- Calling an ungranted function fails; PUBLIC cannot execute privileged functions.
- A function cannot be tricked into another tenant by changing both custom GUC values.
- Forged actor, tenant, role, authority version and replayed proof are rejected.
- A function with an unsafe search_path, an over-privileged owner, dynamic SQL injection, or unintended object resolution is detected by static review and adversarial tests.
- REPEATABLE READ stale-snapshot attempts are rejected or otherwise proven safe; they must never silently pass.
- Direct access through views, materialized views, sequences, inherited privileges, role membership, partition children and background-job identities is tested explicitly.

### Interpretation boundary

A passing prototype would demonstrate that a database API can close the direct SQL coverage gap for the tested operations. It would not, by itself, prove authenticated identity provenance, revocation freshness, safe isolation-level semantics, complete relation coverage, production least privilege, or operational readiness. Candidate D remains a research candidate and may need to be composed with an independently authenticated context mechanism.



## 12. B9 composition experiment — authenticated login identity inside mandatory database API

B8 established that removing direct table privileges and exposing a narrow SECURITY DEFINER function blocks the tested direct SQL paths, but the function still trusted caller-settable GUC identity. B9 tests a composition of two independently demonstrated primitives: an authenticated PostgreSQL LOGIN identity and a narrow database API.

### Hypothesis

A SECURITY DEFINER API function can use the immutable connection-authenticated `session_user` as the tenant identity anchor, resolve it through a protected login-to-tenant mapping, and enforce that mapping through forced RLS. Changing caller-settable custom GUCs must not change the tenant visible through the API.

### Disposable fixture and assertions

- Create two separate LOGIN roles and authenticate over independent TCP connections using their own disposable credentials.
- Create a non-login, non-superuser, NOBYPASSRLS API owner; it is not a member of either runtime role.
- Store the login-to-tenant mapping in a table unavailable to runtime logins.
- Use a SECURITY DEFINER identity resolver that derives its lookup key from `session_user`, not `current_user`, caller parameters or custom GUCs.
- Force RLS on the synthetic tenant data table. Its policy calls the protected resolver.
- Expose only a narrow read function to the two tenant login roles. Revoke PUBLIC execution and keep the resolver itself ungranted to runtime logins.
- For each authenticated connection, attempt to read both tenant records after deliberately forging both `app.tenant_id` and `app.user_id` to the other tenant.
- Assert own-tenant access, zero cross-tenant rows, direct table SELECT denial, cross-tenant SET ROLE denial, and direct resolver execution denial.

### Interpretation boundary

A passing B9 experiment would demonstrate identity provenance for the tested PostgreSQL LOGIN + function + forced-RLS composition. It would not establish human-user attribution, membership revocation, tenant suspension, write safety, authority serialization, credential lifecycle, fleet-wide revocation, pooler compatibility, or production role/secret management. It also would not prove every protected relation and operation is covered.

B9 uses disposable CI credentials and roles only. No production login, role, password, credential provider, migration, grant, deployment or customer-data permission is authorised. If B9 passes, the next experiment should add mutation and authority-changing functions and test their concurrency/revocation ordering; do not infer those properties from a read-only test.

### Observed B9 evidence — 2026-12-27

The read-only B9 experiment passed in both PostgreSQL CI jobs on exact head `850b01226f909a31f84f1067738870c9e42ebdf9`.

- Push workflow: https://github.com/fortisoma/covert-pulse/actions/runs/52166092388 (PostgreSQL job 161310105156).
- Pull-request workflow: https://github.com/fortisoma/covert-pulse/actions/runs/52166097298 (PostgreSQL job 161310108596).
- Both authenticated tenant connections retained own-tenant visibility and saw zero foreign-tenant rows after forging both identity GUCs.
- Push logs explicitly record direct table SELECT denial, cross-tenant role-assumption denial, and direct identity-resolver execution denial for each tenant login.
- Both complete PostgreSQL jobs concluded successfully, including the preceding B7/B8 and negative-control steps. Negative-control completion means the expected diagnostic outcome was observed, not that the diagnosed weakness was fixed.

Earlier B9 failures were test-harness defects: the second connection attempted to assume its own role instead of the other tenant's role, and a shell default-variable escaping defect was corrected before the successful runs. These corrections must not be interpreted as changes to PostgreSQL's security model.

The result is limited to the synthetic read function and tested PostgreSQL 16 CI environment. It does not prove write authorization, membership freshness, tenant suspension, human attribution, credential lifecycle, pooler compatibility, or production readiness. B10 remains the next disposable proof obligation: authenticated identity plus narrowly granted mutations and authority changes, with two-connection ordering and explicit isolation-level rejection or proof. No production roles, grants, migrations, credentials, or customer-data permissions are approved by this evidence.


## 13. B10 — authenticated mutation and authority-ordering experiment (proposed, not executed)

B10 extends B9's independently authenticated LOGIN identity and mandatory API boundary to one representative business mutation. It is a disposable PostgreSQL 16 experiment, not a production role, migration, provider, or credential decision.

### Candidate construction

- Use a separate synthetic schema, two tenant LOGIN roles, and a dedicated NOLOGIN, NOSUPERUSER, NOBYPASSRLS function owner. Do not reuse the production runtime role or identity helper.
- Resolve the tenant from session_user through a protected mapping. Treat the login as a tenant principal only, not a human actor. Do not accept tenant, actor, membership or authority state from GUCs or API arguments.
- Keep business rows behind forced RLS. Revoke direct DML and grant only narrowly scoped API execution. Review default privileges, PUBLIC grants, inherited memberships and owner attributes.
- Store synthetic tenant status and membership status separately. For the first experiment, map one login to one synthetic membership; this does not establish human attribution.
- The protected mutation function must reject isolation levels other than READ COMMITTED before touching business data. Acquire the tenant authority shared transaction lock, then read current tenant and membership status, then perform the protected mutation. Do not treat an application preflight as authorization.
- The authority-changing control path must acquire the same tenant authority lock exclusively before changing either membership or tenant status. For this prototype, serialize both changes on the tenant lock rather than introducing unverified multi-key ordering.
- Use transaction-scoped locks and bounded lock/statement timeouts. A timeout, cancellation, deadlock, connection loss or unexpected error must abort the operation, not produce a successful empty result.
- Do not assume that a PL/pgSQL function automatically refreshes an old snapshot. Test the actual PostgreSQL 16 behavior with independent connections and verify that the authority read after lock acquisition observes the committed state. If it does not, the candidate fails.

### Mandatory two-connection evidence

For each authority change (membership revocation and tenant suspension), test both orderings:

1. **Protected mutation first:** session A begins READ COMMITTED and performs the protected mutation while retaining its shared lock. Session B begins and attempts the exclusive authority lock. Observe B waiting through pg_stat_activity, verify authority remains active before A commits, then commit A and verify B completes its authority change. A later mutation must be denied.
2. **Authority change first:** session B obtains the exclusive lock and changes authority without committing. Session A begins READ COMMITTED and calls the mutation API. Observe A waiting. Commit B; A must reject the mutation, and the business row must remain unchanged. This is the decisive stale-snapshot admission test.

Use backend PIDs and observed lock waits, not sleep alone, to establish ordering. Bound all waits and release transactions in finally cleanup. Record exact test command, commit, PostgreSQL version and complete push/PR logs.

### Additional mandatory controls

- Authenticate each tenant using independent TCP credentials. Forge both app.tenant_id and app.user_id and verify neither changes the authenticated tenant.
- Attempt foreign-row mutation and verify no foreign business row changes.
- Verify direct INSERT, UPDATE, DELETE, SELECT and TRUNCATE on protected relations are denied to tenant logins.
- Verify direct authority-table access, internal resolver execution, foreign SET ROLE and PUBLIC function execution are denied.
- Test READ COMMITTED positive admission before revocation, then reject REPEATABLE READ and SERIALIZABLE explicitly. Establish a REPEATABLE READ snapshot before revocation and verify the API still rejects the isolation level rather than relying on stale state.
- Test lock timeout while the exclusive authority lock is held and verify no mutation commits. Test rollback of an admitted mutation and verify the business row remains unchanged.
- Verify the API owner is not the protected table owner, has NOBYPASSRLS, cannot bypass forced RLS, and holds only the privileges required by the tested functions.

### Acceptance and residual risks

B10 is accepted only if all positive and negative controls pass in both push and PR PostgreSQL 16 jobs on the exact head, with logs and independent review of the function and grants. Any unexpected success, timeout, missing assertion, or test-harness error is a failed or inconclusive experiment, not evidence of safety.

Even a passing B10 does not establish human attribution, connection revocation, pooled credential isolation, production role administration, multi-region revocation, complete business-relation coverage, idempotency under uncertain commit, or production readiness. Keep PR #4 draft and unmerged. No production credentials, roles, grants, migration, deployment or customer-data access are authorized by this experiment.

### Observed B10 CI evidence — 2026-12-27

Executed test: `node apps/platform/database/tests/authenticated-mutation-b10-prototype.mjs`.

Source head: `b10060bd2974a74dfcadb0f8e7c7f665150d8003`.

- [Push run 52171413830](https://github.com/fortisoma/covert-pulse/actions/runs/52171413830): completed successfully; PostgreSQL job 161327243600 and application job 161327243132 passed.
- [Pull-request run 52171419593](https://github.com/fortisoma/covert-pulse/actions/runs/52171419593): completed successfully; PostgreSQL job 161327266485 and application job 161327266857 passed.
- Both PostgreSQL logs explicitly report both authority orderings passing for membership revocation and tenant suspension, followed by successful authenticated mutation, authority ordering, isolation rejection, rollback and timeout checks.
- Earlier direct-SQL authority-lock bypass and stale-snapshot negative controls reproduced their expected diagnostic weaknesses. They are not B10 successes.
- Earlier B10 timeouts were caused by querying a backend PID on the same queued client after issuing its blocking operation. The corrected runner obtains the PID before submitting the blocking operation and uses bounded timeouts.

**Evidence status: CI-verified, acceptance review pending.** The successful jobs establish the executable assertions that actually ran. The runner does not independently assert every role attribute, effective PUBLIC privilege, function-owner privilege, or all controls against both tenant logins. Add these or independently review them before claiming complete B10 acceptance. The authority-changing path is an administrative fixture, not a hardened production API. No production readiness or authorization follows.

### B10 least-privilege acceptance assertions — 2026-12-27

Code head: `9d86e4104681dc70ee439a000d074224d1006f21`.

The B10 disposable PostgreSQL runner now asserts API-owner role attributes (NOLOGIN, NOSUPERUSER, NOBYPASSRLS, no database/role creation or replication), absence of inherited role memberships, non-ownership of the protected enquiries table, required narrow owner privileges, both tenant logins' lack of direct table/identity privileges, resolver non-executability, mutation API executability, exact mutation function ownership and absence of PUBLIC EXECUTE.

- Push workflow [52172595144](https://github.com/fortisoma/covert-pulse/actions/runs/52172595144): PostgreSQL job 161331076411 and build-and-test job 161331076852 passed.
- Pull-request workflow [52172603908](https://github.com/fortisoma/covert-pulse/actions/runs/52172603908): PostgreSQL job 161331097556 and build-and-test job 161331097311 passed.
- Both PostgreSQL logs include the B10 pass assertions for membership and tenant authority ordering, plus authenticated mutation, isolation rejection, rollback and timeout.

**Status: disposable PostgreSQL CI-verified.** This is not production role approval, independent security review, or evidence that the administrative authority path is production-safe. Provider/pooler compatibility, durable identity lifecycle, revocation integration, production migration/operations and customer-data controls remain open.

### B11 proposed next experiment: least-privilege authority mutation API

B10 proves the shared/exclusive advisory-lock protocol only when the authority-changing actor voluntarily follows the fixture's lock sequence. The current administrative fixture performs direct table updates after acquiring the lock. This does not prove that the lock protocol is mandatory for every authority mutation.

B11 should test a separate, narrow authority API rather than grant the mutation API owner authority to change membership or tenant state:

1. Introduce a distinct NOLOGIN, NOSUPERUSER, NOBYPASSRLS authority-function owner with only the column-level authority-update privileges required by the test. It must not own protected tables or inherit other roles.
2. Expose a SECURITY DEFINER authority function with a pinned search_path, row_security enabled, PUBLIC execution revoked, and EXECUTE granted only to a synthetic authority-operator login.
3. The function must acquire the exclusive transaction-scoped authority lock itself before changing membership or tenant state. Callers must not be able to update authority columns directly or assume the authority owner role.
4. Keep the B10 mutation function owner separate and verify it cannot change membership or tenant state. Tenant logins must not execute the authority function.
5. Repeat both B10 concurrency orderings through the authority API, including operator API calls racing with an admitted mutation and a mutation waiting behind a committed revocation/suspension.
6. Assert effective privileges for PUBLIC, both tenant logins, the mutation owner and the authority operator; verify role membership, table ownership, function owner, SECURITY DEFINER attributes and pinned function settings.
7. Include a negative control demonstrating that direct authority-table UPDATE is denied to all non-owner application/operator roles. Ensure no fixture grants a broad table UPDATE privilege to either function owner.
8. Preserve bounded lock/statement/connection timeouts and deterministic cleanup. Run only in disposable PostgreSQL 16 CI.

B11 is proposed, not implemented or accepted. Even a passing prototype would not establish production operator authentication, approval separation, human attribution, emergency recovery, durable audit, connection revocation, provider/pooler compatibility or operational safety. No production authority roles, credentials, migrations or deployment are authorised.

### Observed B11 implementation and CI evidence — 2026-12-27

**Status: disposable PostgreSQL 16 CI-verified on exact source head `823af687f76200714488a9e3acfe9f26d87f1`; acceptance review and production design remain open.** This section supersedes the earlier “B11 proposed, not implemented or accepted” status above.

Executed command in both PostgreSQL jobs: `node apps/platform/database/tests/authenticated-mutation-b10-prototype.mjs`. The runner now composes the B10 authenticated mutation path with a separate authority operator LOGIN and separate NOLOGIN/NOSUPERUSER/NOBYPASSRLS authority-function owner. The authority API is SECURITY DEFINER, pins `search_path=pg_catalog,b9`, sets `row_security=on`, revokes PUBLIC execution, grants EXECUTE only to the synthetic authority operator, and obtains its own exclusive transaction-scoped advisory lock before updating authority.

The authority owner has only column-level SELECT on `tenant_id`, `membership_active`, and `tenant_active`, and column-level UPDATE on the two authority columns. The runner explicitly asserts that table-wide SELECT and UPDATE are false. It also asserts role attributes and absence of inherited memberships/table ownership; that the mutation owner, tenant logins and operator cannot directly update authority columns; that only the operator can execute the authority API; that PUBLIC cannot execute it; and that the function owner, SECURITY DEFINER flag and pinned settings are exact. Direct authority-table updates by application/operator roles are expected to fail. The no-op call is expected to raise SQLSTATE `22023` with `B11_NO_AUTHORITY_CHANGE`.

The runner drives both authority-ordering cases for both `membership_active` and `tenant_active` through the authority operator's API connection, not through a direct fixture UPDATE. It verifies that an admitted protected mutation can complete before the exclusive authority operation, and that a protected mutation waiting behind the committed authority change is rejected with no business-row change. The assertions are part of the runner; successful process exit in both jobs is the evidence that they passed.

- Push workflow [52187564840](https://github.com/fortisoma/covert-pulse/actions/runs/52187564840): PostgreSQL job **161379414658** passed; build-and-test job **161379414952** passed.
- Pull-request workflow [52187571795](https://github.com/fortisoma/covert-pulse/actions/runs/52187571795): PostgreSQL job **161379436552** passed; build-and-test job **161379436182** passed.
- Both PostgreSQL logs show the B10 membership and tenant ordering assertions and the final authenticated mutation / authority-ordering / isolation-rejection / rollback / timeout pass output. The expected `B11_NO_AUTHORITY_CHANGE` exception and permission-denied statements are negative-control outcomes, not job failures.
- The exact-head change corrected the authority owner's column-level SELECT grant: PostgreSQL evaluates existing column values in the UPDATE expressions, so the function owner needs SELECT on those specific columns. The grant remains column-scoped; no table-wide SELECT or UPDATE was added.

**Residual limitations:** this is synthetic PostgreSQL 16 CI evidence only. It does not establish operator authentication or approval separation in production, human attribution, durable audit, emergency recovery, credential lifecycle, connection revocation, pooler/fleet compatibility, all-relation coverage, independent security review, or production readiness. The B9 caller-settable GUC paired-substitution negative control and the REPEATABLE READ stale-snapshot negative control remain known limitations in their separate experiments. The authority API is not approved for production use. PR #4 remains draft, open and unmerged; no production roles, credentials, grants, migrations, deployment or customer-data access are authorised by this evidence.

### B10/B11 rerun after deterministic rejection-handler correction — 2026-12-27

**Exact code head:** `5a0f746dc6e21531ce85e73c1683f2f9c6d95453`.

A CI-only timing defect in the B10 runner was corrected. The test previously started a blocked PostgreSQL query, waited for the authority lock to release, and only then attached `assert.rejects`. The query could reject immediately after the first transaction committed, briefly leaving an unhandled rejection under Node's strict CI policy. The assertion is now attached at query creation and awaited after the lock ordering is exercised. This changes test-harness rejection handling only; it does not change the authority protocol or production application behaviour.

- Push workflow [52188100920](https://github.com/fortisoma/covert-pulse/actions/runs/52188100920): PostgreSQL job **161381189233** passed; build-and-test job **161381189551** passed.
- Pull-request workflow [52188104064](https://github.com/fortisoma/covert-pulse/actions/runs/52188104064): PostgreSQL job **161381240792** passed; build-and-test job **161381241074** passed.
- Both PostgreSQL logs show the B10 membership and tenant authority-ordering assertions, authenticated mutation / isolation rejection / rollback / timeout pass output, and the B11 disposable authority-fence pass output.
- Both logs also reproduce the expected identity-provenance negative control (paired caller-settable GUC substitution admits a cross-tenant identity) and REPEATABLE READ negative control (a stale snapshot can retain a pre-revocation view). These are documented vulnerabilities/limitations, not security passes.
- Both build-and-test jobs completed, including the platform test suite (69 browser checks passed in the PR run).

**Status:** B10/B11 disposable PostgreSQL prototype is reproducibly CI-verified on this exact code head across push and pull-request events. Production security remains unproven. The identity-provenance weakness, REPEATABLE READ limitation, direct-SQL bypass boundary, incomplete production relation/role/pooler/fleet coverage, and operational controls remain open. PR #4 is still draft, open and unmerged. No production use is authorised.


### B11 correction: column-minimal authority owner — 2026-12-28

**Exact code head:** `2ceaff4dadd2a05490da1128995a7731f1d664a7`.

This entry supersedes the earlier B11 implementation note above wherever it says the authority owner has SELECT on `membership_active` or `tenant_active`. The earlier implementation used CASE expressions that read those existing column values and therefore required the extra column-level SELECT grants. The corrected function no longer reads either status column.

The authority function now has three explicit update branches: revoke membership only, suspend the tenant only, or apply both changes. The authority owner retains only column-level SELECT on `tenant_id` for row targeting and column-level UPDATE on `membership_active` and `tenant_active`. The runner asserts that SELECT on both status columns is false and that table-wide SELECT and UPDATE are both false. This is the narrower privilege boundary intended by B11.

The API remains revocation-only: a request with both change flags false is rejected with SQLSTATE `22023`. The authority function obtains the exclusive transaction-scoped advisory lock itself. The two concurrency orderings for membership revocation and tenant suspension continue to execute through the synthetic authority operator API.

**Exact-head CI evidence:**

- Push workflow [52277909377](https://github.com/fortisoma/covert-pulse/actions/runs/52277909377): PostgreSQL job **161670774090** passed; build-and-test job **161670773781** passed.
- Pull-request workflow [52277916599](https://github.com/fortisoma/covert-pulse/actions/runs/52277916599): PostgreSQL job **161670802666** passed; build-and-test job **161670803261** passed.
- Both PostgreSQL logs show successful completion of the B10/B11 runner, including both authority orderings for `membership_active` and `tenant_active`, isolation rejection, rollback and timeout checks. The expected no-op rejection and permission-denied statements are negative-control outcomes.
- Both push and PR jobs completed successfully on this exact code head.

**Status: B11 disposable PostgreSQL 16 CI-verified with column-minimal authority-owner privileges.** This is not an independent security review or production approval. It does not establish operator authentication/approval separation, human attribution, durable audit, emergency recovery, production credential lifecycle, connection revocation, pooler/fleet compatibility, complete relation coverage, or operational safety. Existing identity-provenance and isolation-level limitations remain open. PR #4 remains draft, open and unmerged. No production roles, credentials, grants, migrations, deployment or customer-data access are authorised by this evidence.


### B11 operator-role isolation assertions — 2026-12-28

**Exact code head:** `493c19625125cd3fa702970b2cbe7b0e76c852ec`.

The B11 runner now explicitly verifies the synthetic authority operator's role attributes: LOGIN is enabled, while superuser, RLS bypass, database creation, role creation and replication privileges are disabled. It asserts that the operator inherits no roles and that no other role inherits the operator. It also verifies the operator has no direct SELECT, INSERT, UPDATE, DELETE or TRUNCATE privilege on `tenant_identity`, and no direct SELECT privilege on `enquiries`. The operator's authority is therefore limited to the explicitly granted authority-function EXECUTE path in this fixture.

The runner emits distinct B11 pass lines for the membership and tenant-status concurrency orderings, and a final B11 summary line. This corrects the earlier misleading B10 labels for those assertions.

- Push workflow [52280131970](https://github.com/fortisoma/covert-pulse/actions/runs/52280131970): PostgreSQL job **161678143934** passed; build-and-test job **161678144306** passed.
- Pull-request workflow [52280139398](https://github.com/fortisoma/covert-pulse/actions/runs/52280139398): PostgreSQL job **161678148410** passed; build-and-test job **161678148136** passed.
- Both PostgreSQL logs explicitly include the B11 concurrency pass lines for `membership_active` and `tenant_active`, and the final B11 summary line. Expected direct-access permission denials and the no-op SQLSTATE `22023` are negative-control outcomes.

**Status: B11 operator-role isolation assertions CI-verified in disposable PostgreSQL 16.** This remains synthetic test evidence only. It does not establish real operator authentication, human identity attribution, independent approval or dual control, durable tamper-evident audit, emergency recovery, credential lifecycle, connection revocation, pooler/fleet compatibility, full tenant-relation coverage, or production readiness. No production authority roles, credentials, grants, migrations, deployment or customer-data access are authorised by this evidence.


## 14. B12 — dual-control authority approval and attributable audit (proposed)

B11 demonstrates a restricted synthetic operator path, but a single operator login can still invoke a revocation API without independent approval or human attribution. B12 is the next disposable PostgreSQL proof obligation. It must not weaken B11's revocation-only boundary.

### Objective

Demonstrate that a sensitive tenant membership revocation or tenant suspension requires two independently authenticated principals: one requester and a different approver. The database must enforce separation of duties, serialize approval against tenant mutations, and produce an append-only, attributable audit record in the same transaction as the authority change.

### Candidate construction

1. Use distinct synthetic LOGIN roles for requester and approver. Map each authenticated `session_user` to a stable synthetic principal identifier and explicit role. Do not accept requester, approver, tenant, or authority identity from caller-settable GUCs or function arguments.
2. The requester API may create a pending request only. It must not change membership or tenant status. Require a bounded reason, a unique idempotency key, target tenant, requested revocation/suspension flags, and a database-generated request timestamp.
3. The approval API must reject self-approval by comparing the authenticated requester and approver principals from protected mappings. It must reject missing, expired, already-decided, malformed, or mismatched requests.
4. Only the approval API may apply the authority change. It must acquire the same exclusive transaction-scoped tenant authority lock used by B11 before re-reading request and current authority state, then apply revocation-only updates. No reactivation path is permitted.
5. The approval function must append an audit event containing request ID, tenant ID, action, requester principal, approver principal, reason, idempotency key, prior and resulting authority state, and database timestamp. The authority mutation, request decision and audit append must commit or roll back atomically.
6. Keep audit storage behind a separate owner and narrowly scoped function privileges. Application/requester/approver roles must have no direct UPDATE, DELETE or TRUNCATE rights on audit events. Do not describe a database-owner-controlled table as cryptographically immutable.
7. Test duplicate submission, duplicate approval, replayed idempotency keys, self-approval, cross-tenant request substitution, forged GUCs, direct table access, role inheritance, PUBLIC execution, and function owner/settings. Concurrent approval attempts must result in exactly one decision and one audit event.
8. Test both orderings against B10 mutation: an admitted mutation completes before approval obtains the exclusive lock; a mutation waiting behind a committed approval is denied. Preserve READ COMMITTED-only mutation semantics and bounded lock/statement timeouts.
9. Use only disposable PostgreSQL 16 roles, schemas, credentials and synthetic rows. Record exact source head and full push/PR logs.

### Acceptance criteria

B12 is accepted only when the database—not an application preflight—enforces requester/approver separation, authenticated principal attribution, request state transitions, replay protection, one-time approval, atomic audit, and the B11 lock ordering. Both push and PR PostgreSQL jobs must pass the full positive and negative test matrix on the exact same commit. Inspect actual grants and function definitions independently of test output.

### Residual boundary

A passing B12 prototype would still not establish production identity proofing, human account lifecycle, MFA, external approval workflow, privileged break-glass recovery, audit export/retention, key management, alerting, operational monitoring, provider/pooler compatibility, or legal/compliance sufficiency. Any production deployment would require a separate reviewed architecture, operational runbooks, explicit human approval and migration plan.

**Historical status at proposal time.** This proposal was subsequently implemented and verified as a disposable prototype; see Section 15 for the current B12 evidence and residual boundary. It remains unapproved for production.


## 15. B12 — dual-control authority prototype evidence — 2026-12-28

**Exact source head:** `742547e83e8e85eb2e0f0c9fea4953ae37572360`.

The disposable PostgreSQL 16 runner `apps/platform/database/tests/dual-control-authority-b12-prototype.mjs` now implements and exercises the B12 proof obligation. It reuses the B9 synthetic authenticated-login fixture and a B10-style mutation API; it creates no production objects.

### Implemented prototype controls

- Requester and approver are separate PostgreSQL LOGIN roles. Protected principal mappings bind each `session_user` to a synthetic principal ID, role and tenant. Caller-settable tenant/user GUCs do not supply authority identity.
- Request creation is requester-only and tenant-scoped. It validates non-empty revocation actions, a bounded reason and idempotency-key length. A unique tenant/requester/key constraint plus payload comparison returns the original request for an identical retry and rejects key reuse with a different payload.
- Approval is approver-only, tenant-scoped, READ COMMITTED-only and serialized by the same exclusive advisory lock used by B11. The function locks and re-reads the pending request, rejects expiry, self-approval, already-decided requests and already-revoked authority, then applies revocation only.
- Request status, authority change and audit insertion execute in one transaction. A rollback test proves all three effects roll back together.
- Concurrent approval tests use two independently authenticated approver roles. Exactly one approval succeeds; the other observes a non-pending request; exactly one audit event is written.
- The audit table has a separate NOLOGIN owner. The authority function owner receives INSERT but not UPDATE or DELETE on the audit table. Requester and approver roles have no direct table privileges. This is database privilege separation, not cryptographic immutability against a database owner/superuser.
- The runner tests self-approval via a second login mapped to the same principal, cross-tenant request/approval, forged GUCs, direct table access, role attributes/inheritance, PUBLIC function execution, expiry, idempotency conflict, and both B10 mutation/approval lock orderings.

### CI evidence

- Push workflow [52282259765](https://github.com/fortisoma/covert-pulse/actions/runs/52282259765): PostgreSQL job **161685266515** passed; build-and-test job **161685267232** passed.
- Pull-request workflow [52282267002](https://github.com/fortisoma/covert-pulse/actions/runs/52282267002): PostgreSQL job **161685338487** passed; build-and-test job **161685338895** passed.
- Both PostgreSQL logs contain all three explicit B12 PASS lines: identity/scope/idempotency/self-approval; one-time approval/atomic rollback/audit grants; and both authority-lock orderings.

**Status: B12 disposable prototype implemented and CI-verified.** This is not production approval. Synthetic principal mappings do not establish real human identity proofing, MFA, account lifecycle or external approval assurance. The audit table is not tamper-proof against its owner or a database superuser. No production roles, credentials, grants, migrations, deployment or customer-data access are authorised. PR #4 remains open, draft and unmerged.


## 16. B13 — principal registry runtime-integrity evidence — 2026-12-28

**Exact prototype source head:** `e3ae54f025ecb3969bc1455ce4af2306df0aead7`.

B13 adds explicit checks to `apps/platform/database/tests/dual-control-authority-b12-prototype.mjs` for the trust boundary beneath B12's requester and approver identities.

### Verified controls

- `b9.authority_principal` is owned by the dedicated `b12_principal_owner` role, which is `NOLOGIN`, non-superuser, non-bypass-RLS and has no role memberships.
- No role is a member of the registry-owner role; runtime identities therefore cannot assume it through role membership.
- The B12 authority-function owner has registry SELECT only. It has no INSERT, UPDATE, DELETE or TRUNCATE privilege.
- PUBLIC has no registry-table ACL grants.
- The disposable test assumes the authority-function owner and proves that attempted registry INSERT, UPDATE and DELETE statements are rejected with SQLSTATE `42501`.
- Requester and approver logins continue to have no direct privileges on the principal registry or the other protected authority tables.

### CI evidence

- Push workflow [52283785416](https://github.com/fortisoma/covert-pulse/actions/runs/52283785416): PostgreSQL job **161690292599** passed; build-and-test job **161690293090** passed.
- Pull-request workflow [52283794721](https://github.com/fortisoma/covert-pulse/actions/runs/52283794721): PostgreSQL job **161690331813** passed; build-and-test job **161690332112** passed.
- Both PostgreSQL logs emitted `B13 PASS: principal registry has NOLOGIN isolated ownership and no runtime provisioning or mutation path`.

**Status: B13 runtime registry-integrity proof implemented and CI-verified.** This does not establish a complete identity lifecycle. The synthetic bootstrap operation remains an administrative trust root; real-world identity proofing, operator authentication, MFA, credential provisioning/rotation, personnel offboarding, emergency recovery, and independently approved registry changes remain open proof obligations. The prototype is not a production migration or deployment approval.

## 17. B14 — identity provisioning, credential rotation and explicit reactivation proof

**Status: prototype added; CI verification pending.** This is a disposable PostgreSQL 16 test, not a production identity-management design.

The new runner `apps/platform/database/tests/isolated-identity-lifecycle-b14-prototype.sh` exercises the lifecycle mechanics that are not established by the earlier session-revocation tests.

### Proof sequence

1. Provision a synthetic LOGIN identity with a random initial credential and assert it has no superuser, database-creation, role-creation, replication, bypass-RLS or inherited-role capability.
2. Authenticate with the initial credential and hold a real PostgreSQL backend open.
3. Fence new sessions with `NOLOGIN`, separately terminate the already-authenticated backend, and verify no backend for that identity remains.
4. Rotate the credential while LOGIN remains disabled.
5. Prove the rotated credential cannot connect while the role remains NOLOGIN; password rotation must not implicitly reactivate the identity.
6. Explicitly reactivate LOGIN as a separate administrative operation.
7. Prove the old credential is rejected and the new credential succeeds.

### CI integration

The B14 runner is added to the PostgreSQL tenant-isolation job in `.github/workflows/quality.yml`. Acceptance requires both push and pull-request PostgreSQL jobs to execute the B14 PASS assertion on the same source head, with all existing B7–B13 checks remaining green.

### Boundaries not established

- The disposable CI superuser is the provisioning, credential-rotation, termination and reactivation authority. No least-privilege production lifecycle operator or independently authorised recovery path is proven.
- Synthetic role creation is not human identity proofing, MFA, operator authentication, HR/offboarding integration or approval workflow.
- The test does not integrate a secrets vault, demonstrate secure credential delivery, or prove rotation across external poolers, multiple databases, or a distributed application fleet.
- The test verifies one observed pre-rotation backend; the earlier B7-derived multi-session and multi-pool prototypes cover bounded known sessions but do not prove race-free fleet-wide discovery or a production revocation SLA.
- A production lifecycle still needs an independently reviewed authority model, dual-control provisioning/recovery, audit and alerting, operational runbooks, bounded revocation objectives, and explicit human approval.

**No production identity, secret, role, database migration or deployment is changed or authorised by this prototype.**

## 18. B15 — scoped backend termination API (prototype; CI verification pending)

**Objective:** test whether an application-facing revocation operator can terminate an explicitly registered PostgreSQL backend without receiving direct, general-purpose backend-signal or role-administration authority.

### Prototype boundary

The new disposable runner `apps/platform/database/tests/isolated-identity-signal-api-b15-prototype.sh` creates:

- A dedicated `NOLOGIN`, non-superuser function owner with no `CREATEROLE`, no database-creation, replication or RLS-bypass privilege, and only the predefined `pg_signal_backend` membership.
- A separate LOGIN operator with no role memberships and only EXECUTE on one SECURITY DEFINER function.
- Two independently authenticated synthetic target sessions.
- A protected termination queue populated by the disposable administrator with one PID and its expected authenticated role.

The function pins `search_path`, enables row security, atomically claims the requested PID using `DELETE ... RETURNING`, confirms that the live `pg_stat_activity.usename` matches the registered role, and invokes `pg_terminate_backend` with a bounded wait. The owner receives table DELETE plus column-level SELECT on `backend_pid` and `target_role` only; it has no table-wide SELECT, INSERT, UPDATE or TRUNCATE privilege. The predicate reads `backend_pid` and RETURNING reads `target_role`, so both columns require SELECT. Using DELETE ... RETURNING avoids the UPDATE privilege required by SELECT FOR UPDATE, while an exception rolls the queue deletion back with the function statement. The test expects the operator's direct call to `pg_terminate_backend` to fail, an unregistered PID to be rejected, the registered target to be terminated, and the unrelated session to remain alive. It also attempts role creation and unrelated role alteration after `SET ROLE` to the function owner; both must fail because `CREATEROLE` and target-role administration are absent.

### Why this is a separate proof

PostgreSQL 16 separates role-attribute administration from backend signalling. `pg_signal_backend` permits signalling non-superuser backends, while `CREATEROLE` plus `ADMIN OPTION` is required to alter most attributes of an existing non-superuser role. The prototype deliberately does not grant `CREATEROLE` to the signal owner. Therefore this function is a bounded session-termination primitive, not a complete identity lifecycle controller. (See the PostgreSQL 16 documentation for [predefined roles](https://www.postgresql.org/docs/16/predefined-roles.html), [administration functions](https://www.postgresql.org/docs/16/functions-admin.html), and [ALTER ROLE](https://www.postgresql.org/docs/16/sql-alterrole.html).)

### Residual proof obligations

- The disposable superuser still discovers and registers PIDs; the trusted discovery/registration controller is not implemented.
- A separate authority is still required to set `NOLOGIN`, rotate credentials and perform independently approved reactivation.
- `pg_signal_backend` is a powerful capability. The NOLOGIN owner, SECURITY DEFINER function, protected queue, grants, audit and deployment model require independent security review.
- This test does not establish fleet-wide session discovery, pooler invalidation, cross-database coordination, dual-control approvals, tamper-evident audit or a production revocation SLA.

**Status: B15 prototype implemented and PostgreSQL CI-verified on both push and pull-request workflows at the corrected exact head.** The push workflow completed successfully, and the PR workflow's PostgreSQL job passed; the PR build-and-test browser checks were still running at the time of the next B16 implementation. The original `SELECT ... FOR UPDATE` required UPDATE on the queue. The first `DELETE ... RETURNING` correction then omitted SELECT on the predicate column `backend_pid`; PostgreSQL correctly rejected the operation. Commit `618d45d606776aa764f03748bbb37b1b53be839f` grants column-level SELECT on exactly `backend_pid` and `target_role`, retaining no table-wide SELECT, INSERT, UPDATE or TRUNCATE. The next exact-head CI run must pass before B15 can be described as verified. No production role, grant, credential, migration, deployment or customer-data access is authorised.


## 19. B16 — exact backend-incarnation binding (prototype; CI verification pending)

**Objective:** strengthen B15 so a queued PID cannot authorise termination of a later PostgreSQL backend if the operating system reuses that PID. A process identifier alone is not a stable session identity.

### Implemented disposable proof

The runner `apps/platform/database/tests/isolated-identity-signal-api-b16-prototype.sh` binds each queued authorisation to five fields:

- `backend_pid` — backend process identifier;
- `backend_start` — observed start timestamp for that backend incarnation;
- `target_role` — authenticated PostgreSQL role (`pg_stat_activity.usename`);
- `target_datid` — database OID;
- `target_database` — database name.

The signal API atomically claims the queue row with `DELETE ... RETURNING`. It then invokes a separate SECURITY DEFINER identity-verification function, which compares the complete tuple in `pg_stat_activity`, and only then calls `pg_terminate_backend`. An identity mismatch raises within the outer function statement, rolling back the queue deletion.

### Privilege separation correction

The first exact-head CI attempt failed on the positive control: the stale tuple was correctly rejected, but the restored tuple was also rejected. This exposed a real PostgreSQL visibility constraint. Without `pg_read_all_stats`, a normal role can see general session properties such as role and database, but sensitive statistics fields such as another session's `backend_start` are hidden. The original design incorrectly expected the signal owner to compare that timestamp while also having no broad statistics-reading capability.

The corrected prototype separates these capabilities:

- The signal-function owner is `NOLOGIN`, has `pg_signal_backend`, and retains only DELETE plus column-level SELECT on the five queue columns. It has no `pg_read_all_stats` or `pg_monitor` membership.
- A separate `NOLOGIN` verifier owns the narrow SECURITY DEFINER comparison function and is a member of `pg_read_all_stats`. It has no `pg_signal_backend` membership and no queue access. The function returns only a boolean tuple-match result.
- EXECUTE on the verifier is granted only to the signal-function owner. The application operator cannot call the verifier directly and receives only EXECUTE on the single termination API.

This is a prototype privilege boundary, not a claim that `pg_read_all_stats` is intrinsically narrow. The verifier's broad underlying statistics capability remains a privileged trust component; its NOLOGIN ownership, function body, search path, grants and operational governance require independent review.

### Negative and positive controls

1. Register a live target tuple, deliberately alter only its queued `backend_start`, and invoke the API. The call must reject the stale incarnation.
2. Verify the stale call leaves the target alive and preserves the queue entry.
3. Restore the exact observed `backend_start` and invoke the API again. The matching target must be terminated.
4. Verify the unrelated authenticated backend remains alive.
5. Attempt replay after successful termination; the consumed authorisation must be rejected.
6. Verify the operator cannot call the identity verifier directly.
7. Assert the signal owner has no statistics-reader membership and the verifier has no signal privilege.
8. Attempt termination under SET ROLE to the verifier; it must be denied.
9. Verify no test backend or queue row remains after cleanup.

### CI integration and acceptance

The B16 runner is integrated into the PostgreSQL 16 tenant-isolation workflow. Acceptance requires both push and pull-request PostgreSQL jobs to execute the B16 PASS assertion on the same exact source head, while all pre-existing checks remain green. Browser/build workflow completion is tracked separately.

**Status: B16 disposable prototype implemented and exact-head CI-verified.** Exact tested head: `41d35c9dff41b0639e3bb3440fe5366ee9acb954`. Push workflow `52301421932`: PostgreSQL job `161749156057` and build-and-test job `161749155385` both passed. Pull-request workflow `52301428403`: PostgreSQL job `161749171521` and build-and-test job `161749172315` both passed. The initial push run `52300458773` and pull-request run `52300466379` failed the positive control because the original signal owner could not see the target's `backend_start`. The correction is committed in `a63adaf568fceccfa638c537d9ac7b2765fe00fa` and `d7e085ee589a76ad15ec819940fd3ac853b6daf8`. A further negative control explicitly attempts termination under `SET ROLE` to the verifier and requires permission denial (`360c1a083d52f3e71bf79b0e184401c439317c43`). The shell-heredoc delimiter correction is committed in `41d35c9dff41b0639e3bb3440fe5366ee9acb954`. No production role, grant, credential, migration, deployment or customer-data access is authorised.

### Residual boundary

The disposable superuser still discovers and registers the identity tuple. The live-tuple comparison and subsequent `pg_terminate_backend(pid)` call are separate PostgreSQL operations; this prototype does not prove an atomic compare-and-signal primitive or eliminate every theoretical PID-reuse race between those operations. It rejects stale queued incarnations observed at validation time, but must not be represented as a formal race-free guarantee. This proof does not establish a trusted production discovery/registration controller, race-free fleet-wide discovery, role NOLOGIN fencing, credential rotation, dual-control approval, durable audit, pooler invalidation, cross-database coordination, or a production revocation SLA. The `pg_signal_backend` capability and the separate statistics-verifier trust component both require independent security review. A CI pass is prototype evidence, not production approval.



## 20. B17 — trusted discovery and constrained registration (disposable prototype; PostgreSQL verification passed)

**Objective:** remove the disposable-superuser registration dependency without giving an application-facing identity or revocation operator unrestricted authority to enqueue arbitrary PostgreSQL PIDs.

**Status:** implemented and verified as a disposable PostgreSQL 16 prototype in `apps/platform/database/tests/isolated-identity-registration-b17-prototype.sh`, wired into the PostgreSQL tenant-isolation CI job. Exact-code-head `5fcdfd4403fd53335244f36b890194284ccd2453` passed the PostgreSQL job in both push run `52307080304` (job `161768058577`) and pull-request run `52307090536` (job `161768093105`). Both full workflows completed successfully: push run `52307080304` and pull-request run `52307090536`. In each, the PostgreSQL tenant-isolation job passed, including B17; the build-and-test job also passed. All objects and credentials are synthetic and created only in the disposable CI database; no production role, grant, migration, credential, deployment or customer-data authority is approved.

### 20.1 Required authority separation

B17 must distinguish four authorities, with no single application-facing principal able to discover arbitrary sessions, create arbitrary termination authorisations, and signal sessions:

1. **Discovery / identity-verification authority.** A dedicated `NOLOGIN` statistics-reader role may own narrowly scoped SECURITY DEFINER functions that inspect `pg_stat_activity` and return or compare only the backend identity fields required by the lifecycle controller. It must have no `pg_signal_backend`, no termination-queue access, and no authority-registry mutation. Its underlying `pg_read_all_stats` membership is broad and must be treated as a privileged trust component, not described as a narrow PostgreSQL grant. The discovery function should be executable only by the dedicated NOLOGIN registration-function owner and expose only the tuple fields needed for the validated intent. The registration SECURITY DEFINER entrypoint validates its own effective `current_user` against its catalog owner and resolves the registrar through `session_user`; the nested discovery SECURITY DEFINER function validates its own definer identity. Its EXECUTE ACL is restricted to the registration owner, which has no LOGIN capability, role memberships, schema CREATE or alternate callable function that exposes discovery. The application operator must not receive direct statistics access or EXECUTE on the discovery function.
2. **Registration authority.** A separate registration-function owner may create termination-queue rows only from a durable, independently authorised lifecycle intent. It must not have `pg_signal_backend`, `pg_read_all_stats`, role-administration attributes, or general table mutation. Its only queue write should be the minimum INSERT capability required by the registration function; queue rows must be constrained by uniqueness and immutable intent binding.
3. **Execution authority.** The B16 signal-function owner remains separate: `NOLOGIN`, the required `pg_signal_backend` capability, and only the exact queue read/delete privileges needed to consume and execute a registered tuple. It must not approve or register intents and must not administer login roles.
4. **Approval authority.** Sensitive revocation intents must be created and independently approved through the separately authenticated requester/approver pattern proven synthetically in B12/B13. Requester and approver identities must be bound to authenticated PostgreSQL `session_user` mappings; self-approval and cross-tenant approval remain rejected. Approval must bind to the exact immutable action digest and environment.

The application-facing registration login should receive EXECUTE on a single registration API only. It must not be able to call the statistics reader, verifier, queue table, approval tables or signal function directly.

### 20.2 Registration must accept an intent, not a PID

The registration API must not accept a caller-supplied PID or backend identity tuple as authority. It should accept only an opaque, stable lifecycle-intent identifier plus an idempotency key. Within one transaction, the protected function must:

- resolve the authenticated registration principal from `session_user`;
- load and validate an approved, unexpired, not-yet-registered intent;
- verify environment, tenant, explicit target class, action, reason, approval digest, approver separation and revocation scope; reject any target class other than `database_runtime_principal` before creating a PostgreSQL queue row;
- derive the target database login role and database/environment scope from a protected runtime-principal registry, not from a human subject, request metadata or caller input;
- invoke the restricted discovery function to obtain the current live backend tuple(s) for that exact mapped role/database scope;
- reject ambiguity, human/session or membership target classes, unsupported shared-role scope, missing target sessions or stale lifecycle generation rather than guessing;
- insert exact B16 tuples together with intent ID, target identity, discovery timestamp and a one-time registration ID;
- atomically claim the intent and append an audit event, with unique constraints that make exact retries idempotent and altered-payload key reuse fail;
- return only a bounded registration receipt, not arbitrary statistics or queue contents.

A shared database login used concurrently by multiple human principals cannot, by itself, identify which human owns each PostgreSQL backend. Caller-settable `application_name`, custom GUCs, client-supplied PIDs and unverified connection metadata are not acceptable substitutes. Under the recommended B17 scope, the database queue is exclusively for an approved database runtime-principal revocation; it must never be used as a substitute for revoking an individual human's application session or tenant membership. A future per-human database identity model would require a separate architecture decision and proof.

**Current repository constraint:** `apps/platform/src/infrastructure/postgres-runtime.mjs` creates one application pool from a single `DATABASE_URL` and uses the static application name `covert-pulse-platform`; the verified application principal is resolved separately in `tenant-principal.mjs`. There is no demonstrated binding from a human principal/session to an individual PostgreSQL backend. Therefore the current runtime topology cannot support a claim that a discovered backend belongs to a particular human. B17 must not infer that relationship from the pool's `application_name`, custom GUCs or request metadata. Principal-specific backend revocation remains blocked until a separately reviewed backend-binding architecture is designed and proven.

**Engineering conclusion — split the revocation target, not just the roles:** the current system has two different security objects that must not be conflated:

- **Human/application session and membership:** revoke the authenticated session in the session authority and revoke or downgrade the tenant membership through the B11/B12-style authority path. Every protected request must re-resolve current session and membership authority. This is the correct control for one human leaving an organisation or losing access.
- **PostgreSQL runtime login and its backends:** fence the database login with `NOLOGIN`, then terminate every backend authenticated as that database login across the relevant database instances, and prevent pool reconnection until the credential/role is deliberately restored or replaced. This is a service/runtime-principal revocation, not a human-session revocation. B7's bounded multi-session and multi-pool experiments provide mechanics evidence, but not a fleet-wide or race-free protocol.

With one shared application database login and a shared connection pool, a backend termination affects whichever request happens to be using that connection; it cannot selectively terminate one human's request. Conversely, invalidating a human's web session does not itself terminate an already-open PostgreSQL backend. The two controls therefore need separate APIs, audit events, completion semantics and blast-radius labels.

### 20.2.1 Backend identity model options and current disposition

| Model | What PostgreSQL can authenticate | Human-level attribution | Operational impact | Current disposition |
|---|---|---|---|---|
| One shared runtime login / pool (current) | The application service login | Not from backend identity | Lowest connection and credential cardinality; runtime credential compromise has broad reach | Retain only as a service identity; no human-specific backend termination |
| One login per tenant, with tenant-partitioned pools | Tenant/service security domain | Still does not identify an individual human | More credentials and pools; tenant-wide fencing is possible | Candidate for tenant-level isolation/revocation research |
| One login per human/session | A database login dedicated to that human/session | Potentially, if the application can prove the connection-to-session binding and prevent credential sharing | High role/credential cardinality, connection churn, pool fragmentation, provisioning and rotation burden | Not selected; prototype only if a measured threat model justifies cost |
| Per-request signed context / database API | Signed actor context validated by an unavoidable database boundary | Request actor, not persistent backend ownership | Requires cryptographic verifier, nonce/replay design and freshness-safe authority checks | Separate identity-provenance workstream; does not make PID a human-owned resource |
| Trusted database gateway | Gateway-authenticated workload and policy context | Depends on gateway's independently verified actor binding | New high-value service and operational dependency | Research option; no gateway implementation authorised |

**Recommended scope correction for B17:** implement and prove constrained registration of *database runtime-principal revocation intents* only, not human-specific backend revocation. A registration intent must explicitly state its target class (`application_session`, `tenant_membership`, `database_runtime_principal`, or another separately approved class), but only the database-runtime-principal class may enter the B16 PostgreSQL termination queue. Human session and membership intents must route to their own authority mechanisms and must never be converted into a PID termination request.

For the database-runtime-principal class, discovery is keyed from a protected mapping of an approved database login and PostgreSQL cluster/instance identity—not a human subject or caller-supplied PID. The controller must enumerate every matching backend across all databases on that instance (the B16 tuple retains each backend's database OID and name), and separately enumerate every explicitly registered instance in a fleet. It must fence new logins before enumerating existing backends, account for connection attempts already in flight when the fence commits, repeat discovery until a documented stable-drain condition is met, and account for pool reconnection. `NOLOGIN` alone is not proof that no new backend can complete an authentication already in flight. If the controller cannot establish a complete stable drain, it must report incomplete. A successful per-instance queue execution must not be described as complete fleet revocation.

If the runtime credential may have been compromised, re-enabling the same login after `NOLOGIN` is unsafe: credential rotation and controlled secret distribution must precede any restoration of login capability. The registration controller must not possess the role-administration or secret-management authority needed to do this itself; those are separate approval-gated operations.

For the human/application-session class, the authoritative target is a server-side session identifier or session-family record, not a PostgreSQL PID. For tenant membership, the target is the protected membership authority record. Both paths require freshness and concurrency guarantees independent of B16.

### 20.3 Transaction and concurrency requirements

- Intent approval, registration claim, queue insertion and audit append must be atomic or use a durable idempotent state machine with explicit uncertain-commit recovery.
- A concurrent duplicate registration must yield one durable registration and the same receipt for an exact retry; changed intent content under the same idempotency key must be rejected.
- Discovery and registration must be bound to the same current intent and lifecycle generation. If the target authority changes between discovery and registration, the operation must reject or be fenced by a shared, documented authority lock.
- Registration expiry and queue expiry must be explicit. Expired, superseded, revoked, already-consumed and environment-mismatched intents must fail closed.
- The design must state whether it authorises one observed backend or all backends for a target database identity. Partial discovery must never be reported as complete fleet-wide revocation.
- No claim of race-free PID handling is permitted. B16 still performs identity comparison and `pg_terminate_backend(pid)` as separate operations. A future design must either obtain a genuinely atomic compare-and-signal primitive, prove a safe PostgreSQL-native fencing protocol under PID reuse, or retain this as a documented residual risk with a bounded, reviewed threat statement.

### 20.4 B17 disposable proof coverage and remaining requirements

The initial disposable PostgreSQL 16 prototype now verifies the approval, registration, privilege-separation, two-session discovery, idempotency, forced-rollback and cleanup controls described in Section 20.6. The following list records the wider proof requirements; controls not explicitly evidenced by the current runner remain outstanding:

1. An unapproved, expired, rejected, already-consumed or wrong-environment intent cannot create a queue row.
2. A requester cannot approve their own intent; a cross-tenant approver cannot approve it; approval is bound to the exact action digest.
3. A caller cannot register a caller-chosen PID, role, database, tenant or target principal.
4. A registration principal cannot call discovery/verifier functions, read statistics, inspect queue rows, invoke the signal API directly, or terminate a backend.
5. The discovery/verifier role cannot insert, update or delete queue rows, approve intents, administer roles or terminate backends.
6. The registration owner cannot SELECT `pg_stat_activity` after the harness removes PUBLIC SELECT, cannot call the discovery helper directly, cannot be assumed with `SET ROLE`, and has no direct queue read or signal capability. The fixed registration SECURITY DEFINER entrypoint is the only granted path to the helper. The helper's own `current_user` is its discovery-function owner; the outer registration function independently verifies its own owner context. Because nested SECURITY DEFINER execution changes `current_user`, do not claim that the inner helper directly observes the outer function owner.
7. The execution owner cannot create or approve registrations, inspect unrelated lifecycle intents, or administer login roles.
8. Duplicate registration is idempotent; altered intent/key reuse is rejected; transaction rollback leaves no partial queue/audit/claim state.
9. A target role with multiple live sessions is handled according to an explicit all-sessions or single-session policy; partial discovery and concurrent connection creation are detected or conservatively reported as incomplete.
10. Shared database-role ambiguity fails closed for principal-specific revocation.
11. Direct privilege, role-membership, PUBLIC EXECUTE, schema CREATE, default-privilege, SECURITY DEFINER `search_path`, RLS and function-owner assertions cover every new object.
12. Audit records identify requester, approver, registration actor, target identity, exact backend tuple, reason, environment, intent digest, timestamps and outcome, with append-only grants and explicit limits against owner/superuser tampering.

Run the proof only against a disposable PostgreSQL 16 service with synthetic roles and data. Require exact-head push and PR CI, then independent review of the role graph, function bodies, grants, queue semantics and residual PID race. B17 passing CI would be prototype evidence only.

### 20.5 Explicit non-goals and gates

B17 does not authorise production provisioning, production role changes, credential rotation, secrets handling, a live identity provider, production migrations, deployment, customer-data processing or a production revocation SLA. Human approval remains required for any production or permission change.

Those design gates were satisfied sufficiently to implement the disposable runtime-principal registration prototype: B16 evidence was recorded; the intent and target-identity model were separated; all-session semantics were tested for two existing sessions; shared-role ambiguity remains explicitly out of scope; and intent claim, queue insertion and audit were verified as one transaction. These results do not approve a production implementation. If a future identity architecture cannot bind a human/session to a database backend without trusting caller-controlled metadata, the correct result remains to block principal-specific registration rather than weaken the trust boundary.


### 20.6 B17 prototype implementation boundary (PostgreSQL prototype verified; production gates remain)

The B17 runner creates separate synthetic requester, approver, same-principal alias approver, cross-tenant approver, registrar, protected-principal owner, authority owner, discovery owner, registration owner and signal owner roles. The protected target registry maps an opaque target key to one synthetic database runtime login and a synthetic PostgreSQL instance identifier. The request API derives target identity and environment from that registry; it does not accept a PID, database name, role name, tenant identifier or backend tuple from the caller. Approval is authenticated through distinct PostgreSQL login mappings. A second approver login mapped to the requester's same principal ID is rejected, as is a cross-tenant approver. Approval must present the exact action digest; the approved digest is persisted separately and compared again during registration, so post-approval mutation of the action digest fails closed.

The discovery helper is owned by a NOLOGIN role with `pg_read_all_stats`, explicit SELECT on `pg_stat_activity`, and no signal capability. The harness temporarily revokes the original PUBLIC SELECT grant on `pg_stat_activity`, verifies that only the discovery role retains view access, and restores the original PUBLIC ACL during cleanup. The helper returns backend-incarnation tuples and is executable only by the NOLOGIN registration-function owner; the registrar login receives no direct EXECUTE grant. The registration owner has no statistics-reader or signal membership, cannot query `pg_stat_activity`, and receives INSERT-only queue access plus column-limited intent state updates. The separate signal owner has no discovery, approval or queue-registration capability. The test fences the synthetic runtime login with `NOLOGIN` using the disposable administrator before registration, verifies that new login attempts fail while the two existing sessions remain, and checks that both extant sessions are discovered and registered. Exact registration retries return the stored bounded receipt; altered idempotency-key reuse is rejected. A protected-registry lookup in the request function and registration API replaces a direct foreign key to the protected target table; the API verifies the mapping at both intent creation and registration without granting the requester direct registry access.

**Known limitations — do not promote the current prototype to a complete B17 proof:**

- The disposable administrator performs the `NOLOGIN` fence. B17 does not yet implement a separately approved production fence controller.
- The instance identifier is synthetic and supplied by the protected test registry; cluster identity attestation and multi-instance fleet enumeration are not implemented.
- The prototype observes a single snapshot after fencing. It does not prove that authentication attempts already in flight at fence commit cannot complete, does not repeat discovery to a stable-drain condition, and does not invalidate or prevent application-pool reconnection.
- The proof covers two sessions for one runtime role in one disposable database. It does not yet demonstrate cross-database session discovery, concurrent connection races, partial discovery reporting, or complete fleet coverage.
- The registration audit records the approved target, actors, digest, backend count and receipt; it does not yet duplicate every exact backend-incarnation tuple into an individual audit event. Exact tuples are retained in the termination queue. Audit tamper resistance against the table owner or superuser is not established.
- The action digest in this synthetic harness is a deterministic binding value, not a cryptographic signature or externally anchored approval receipt. The prototype does not prove tamper resistance against database owners or superusers.
- Same-principal alias approval, cross-tenant approval, altered approval digest, and post-approval digest mutation are now explicit negative controls. The approved digest is stored separately and revalidated during registration.
- A forced audit-trigger exception is raised after queue insertion and intent claim. The test asserts that the error is the expected trigger failure and that intent status, stored backend count, queue rows and audit rows all roll back atomically.
- Cleanup is explicitly verified: synthetic roles and schema are removed, and the original `pg_stat_activity` PUBLIC ACL is restored.
- B16 still validates the backend tuple and invokes `pg_terminate_backend(pid)` in separate operations. B17 does not eliminate the documented PID-reuse race or establish atomic compare-and-signal semantics.
- Credential rotation, secret distribution, production role administration, a production revocation SLA and production operational readiness remain out of scope.

The B17 status is **implemented / verified (disposable PostgreSQL 16 prototype)**, not operational. Both exact-code-head PostgreSQL push and pull-request jobs passed, and the logs confirmed the positive path, negative controls, forced rollback and cleanup assertions. This is prototype evidence only. Independent review of the role graph, SECURITY DEFINER bodies, function grants, transaction rollback, audit boundary, multi-session semantics and residual PID race remains required before any production design decision.


## 21. B18 — authentication-fence settlement and fleet-complete drain semantics (design gate; not implemented)

**Objective:** establish when a database runtime-principal revocation can truthfully be reported as drained, including authentication attempts already in flight when NOLOGIN commits, connection-pool reconnection and multiple PostgreSQL instances.

**Status:** the B18a disposable fence-controller and paused-SCRAM subproofs are implemented and verified; the wider B18 workstream remains incomplete and is not approved for production. The latest exact code head `05cd83c24105d96066d69a8ca6f97eb7026da020` passed the PostgreSQL tenant-isolation job in push run `52311184893` (job `161781925336`) and pull-request run `52311194660` (job `161782014878`). B17 proves one-snapshot registration of two already-established sessions after a fence; B18a proves a controlled SECURITY DEFINER fence can apply NOLOGIN to one approved registry-mapped target and records the outcome of one paused direct-TCP SCRAM authentication attempt. Neither proves stable drain or complete fleet coverage, and the single-path SCRAM result must not be generalised to other authentication methods, proxies, poolers or connection paths.

### 21.1 Threat and correctness boundary

ALTER ROLE ... NOLOGIN prevents subsequent successful logins after the server observes the committed role attribute, but it is not, by itself, evidence that every authentication exchange already in progress has failed or that every connection pool has stopped reconnecting. A backend may be created while the authentication exchange is still underway, and pg_stat_activity is not a sufficient substitute for an independently controlled connection-establishment barrier.

The protocol must therefore distinguish:

- **Login fenced:** the target role is confirmed NOLOGIN on one named PostgreSQL instance.
- **Connection establishment quiesced:** every authorised ingress path and application/pooler connector for that target has stopped initiating new connections, and in-flight connection attempts have either completed or been conclusively failed under a documented bound.
- **Existing sessions drained:** no established backend authenticated as the target role remains on that instance.
- **Stable drain:** the connection-establishment barrier remains closed, all in-flight attempts are accounted for, and repeated backend discovery remains empty for the full configured settlement interval.
- **Fleet complete:** every expected registered instance has independently reached stable drain. Any unreachable, unverified, stale or partially observed instance makes the aggregate result incomplete.

These are separate states and must never be collapsed into a single revoked=true flag.

### 21.2 Required per-instance state machine

The design should model each instance/target pair with monotonic, auditable transitions:

1. APPROVED — a separately approved runtime-principal revocation intent exists and is bound to the protected target mapping and action digest.
2. FENCING — the narrowly scoped fence controller is applying NOLOGIN to the mapped role on the selected instance.
3. LOGIN_FENCED — a read-back confirms the target role is NOLOGIN; the receipt identifies the instance and target role.
4. INGRESS_QUIESCING — all registered application pools, poolers and connection gateways are told to stop new connection creation and to close or quarantine the target credential.
5. AUTHENTICATION_SETTLING — all already-started connection attempts are allowed to finish or are failed by an independently enforced connection deadline/barrier. The protocol must not infer completion merely from an empty pg_stat_activity query.
6. DRAINING — the discovery authority enumerates all established target-role backends across every database on that instance; exact B16 tuples are registered for execution.
7. STABLE_DRAINED — the barrier remains closed, no in-flight connection attempts remain within the defined ingress scope, and at least two consecutive full-instance discovery snapshots are empty, separated by the documented settlement interval.
8. INCOMPLETE — any ingress path, pool, authentication attempt, database, instance or discovery source is unaccounted for, unavailable, stale or outside the protocol's bound.
9. ROTATION_PENDING / RESTORE_PENDING — separate approval-gated operations. If compromise is suspected, the old credential must never be restored; replacement secret distribution must complete before any new login is enabled.

Transitions must be monotonic for a given intent generation. A retry returns the existing state/receipt; it must not silently restart or downgrade a completed instance result. Reversal requires a new, separately approved lifecycle intent.

### 21.3 Connection-establishment barrier

B18 must identify and test every path capable of creating a backend:

- application process pools and their reconnect loops;
- external poolers and proxies;
- scheduled jobs, workers, migration runners and administrative clients;
- direct service-to-database paths;
- failover, read-replica and region-specific connection endpoints.

The barrier needs an authoritative inventory of these connectors and an acknowledgement/quiescence protocol. A connector that cannot be enumerated or confirmed quiescent is an explicit coverage gap. Pool shutdown alone is insufficient if another service can still use the credential.

The database fence controller is a separate high-trust component. PostgreSQL 16 requires both CREATEROLE and ADMIN OPTION on the target role to change that role's attributes. The B18a prototype grants the NOLOGIN/NOINHERIT fence owner ADMIN OPTION on only the protected target role with INHERIT FALSE and SET FALSE; this prevents the owner from inheriting or assuming the target role, while preserving the role-administration capability required for ALTER ROLE. This is not a narrow PostgreSQL grant: CREATEROLE remains broad, and ADMIN OPTION can itself grant target-role membership to other roles if the SECURITY DEFINER owner is compromised or misused. B18 must not describe this as least privilege merely because a SECURITY DEFINER wrapper accepts an opaque intent ID. The role graph, dynamic identifier handling, owner trust, role-admin scope, NOLOGIN read-back and bypass resistance need independent review. The controller must derive the target role from the protected registry, never accept a role name from the caller, and must not possess credential-vault or secret-distribution authority.

### 21.4 Stable-drain condition and bounded claims

A stable-drain claim is allowed only when all of the following are true for one instance:

- the target role is confirmed NOLOGIN after the fence transaction commits;
- every registered connection creator for that target is confirmed quiescent;
- the system has a documented maximum lifetime for an authentication attempt already in progress, or a stronger independently enforced barrier that conclusively fails those attempts;
- the settlement interval exceeds that documented bound;
- the discovery authority has complete visibility across all databases on the instance;
- at least two consecutive full-instance snapshots contain no target-role backend tuples;
- no connector has re-opened, no target backend has reappeared, and the barrier remained closed for the entire observation interval.

If PostgreSQL or an upstream connector does not expose enough evidence to prove that an authentication attempt has completed or failed, the protocol must remain INCOMPLETE; it must not invent a timeout-based guarantee. Any configured timeout is a policy bound, not proof that the server has no hidden in-flight attempt, unless the relevant connection path is independently forced to terminate at that bound.

The result must state the exact instance, target role, databases covered, snapshot count, observation interval, ingress connectors acknowledged, and any excluded path. STABLE_DRAINED is an instance-scoped result, not a fleet result.

### 21.5 Fleet coverage and aggregation

A protected instance registry must enumerate the expected PostgreSQL cluster identities and their approved endpoints for the revocation scope. The caller cannot supply or omit endpoints. Every instance receives its own state machine, fence receipt, ingress-barrier receipt, discovery receipts and stable-drain result.

The aggregate result is FLEET_COMPLETE only when every expected instance is verified and STABLE_DRAINED for the same intent generation. Otherwise it is PARTIAL or INCOMPLETE, with the exact set of successful, failed, unreachable and unverified instance IDs. An unavailable replica, failover target or region cannot be silently omitted. A successful termination on one instance must never be described as complete revocation across the fleet.

### 21.6 Required disposable proof before B18 implementation is accepted

Use isolated PostgreSQL 16 instances and synthetic credentials only. The proof should include:

1. a dedicated fence-owner privilege experiment, including whether a NOLOGIN SECURITY DEFINER owner can apply NOLOGIN to only the registry-mapped role without exposing general role administration to the caller;
2. **Verified for one direct TCP SCRAM-SHA-256 path:** an authentication attempt is paused after the server challenge while NOLOGIN is committed, then resumed; PostgreSQL rejects session startup before ReadyForQuery. Repeat this for every supported authentication method and ingress path before generalising the result;
3. a second test in which the independent ingress barrier closes before the role fence, proving the ordering and identifying which control actually prevents a late connection;
4. repeated discovery while a connector attempts reconnection, proving that an empty snapshot alone is not stable drain;
5. application-pool and pooler quiescence acknowledgements, including a negative control for an unregistered connector;
6. two independent PostgreSQL instances, with one unreachable or deliberately omitted, proving the aggregate remains PARTIAL/INCOMPLETE;
7. failover or replica endpoint inventory and an explicit result when a registered endpoint is offline;
8. stable-drain receipt idempotency, monotonic state transitions, concurrent retries, expiry and altered-payload rejection;
9. cleanup proving all synthetic roles, grants, credentials, network barriers and temporary ACL changes are removed or restored.

The current paused-SCRAM probe covers one direct TCP PostgreSQL 16 authentication path. It does not cover MD5, password, certificate, GSS, proxies, poolers, TLS/channel-binding variants or failover paths; all such paths remain unverified until separately tested. If a mid-handshake test cannot reliably create or observe the race in another supported environment, record that limitation. Do not infer safety from a test that only opens fully authenticated sessions before applying NOLOGIN.

### 21.7 B18a disposable fence-controller subproof (verified; not stable drain)

The runner `apps/platform/database/tests/isolated-runtime-principal-fence-b18-prototype.sh` creates a NOLOGIN, NOINHERIT CREATEROLE fence owner and grants it ADMIN OPTION on each synthetic target role with INHERIT FALSE and SET FALSE. The SECURITY DEFINER API accepts only an approved intent ID, resolves the operator through session_user, validates the exact target mapping and approval digest, executes a safely identifier-quoted ALTER ROLE ... NOLOGIN, reads back rolcanlogin=false, updates the intent and appends a fence audit record in the same transaction.

The authenticated operator receives EXECUTE only. CI confirms it cannot directly ALTER ROLE or SET ROLE into the fence owner. The fence owner cannot inherit or SET ROLE into the target role despite its ADMIN membership. Pending, wrong-environment, expired and digest-mismatched intents are rejected without changing LOGIN state. The positive case fences the approved target, records the audit receipt, rejects a new login and leaves the already-established backend alive. Push and pull-request PostgreSQL 16 jobs both passed on the exact code head identified above.

The companion probe `apps/platform/database/tests/postgres-scram-inflight-auth-b18-prototype.mjs` uses the PostgreSQL wire protocol and SCRAM-SHA-256 to pause a direct TCP connection after the server challenge but before the client proof. It invokes the approved fence API on a separate operator connection, then resumes the proof. On the tested PostgreSQL 16 configuration, SCRAM proof verification reached AuthenticationOk, but session startup was rejected with the NOLOGIN error before ReadyForQuery and no target backend appeared. This is evidence for that one direct-TCP SCRAM path only; it does not prove equivalent behavior for MD5, password, certificate, GSS, proxy/pooler, failover or other authentication paths.

**Security qualification:** the fence owner has broad underlying CREATEROLE authority and ADMIN OPTION on the target. It can administer roles and, if its code/authority is compromised, may grant target-role membership elsewhere. INHERIT FALSE and SET FALSE reduce direct privilege inheritance/assumption; they do not remove this administrative blast radius. This remains a high-trust disposable proof, not a production least-privilege conclusion.

### 21.8 Explicit gates and non-goals

B18 is a design/proof workstream only. It does not authorise production role administration, production network or pooler changes, secret-vault access, credential rotation, production migrations, deployment, customer-data processing or a production revocation SLA. The fence controller's underlying role-admin capability is a high-trust security boundary and requires independent review before any production proposal. Human approval remains required for all production, permission and secret changes.


### 21.9 B18b disposable ingress-barrier and instance-drain prototype (CI pending)

Added `apps/platform/database/tests/isolated-runtime-principal-ingress-barrier-b18b-prototype.sh` and wired it into the PostgreSQL 16 quality job.

The proof uses a synthetic runtime login and one cooperative connector process. A local file-backed ingress controller rejects the connector's subsequent connection-creation requests independently of PostgreSQL role state; these are local controller rejections, not external TCP reconnect attempts. The connector acknowledges quiescence only after its current short-lived session exits. The harness observes further rejected ingress requests while the barrier remains closed, then applies `NOLOGIN` and reads the role state back. It takes two empty `pg_stat_activity` snapshots separated by an observation interval; the view is instance-wide and therefore includes all databases on that PostgreSQL instance.

Two fixture-level negative/aggregation controls are explicit: a missing acknowledgement in a two-connector expected inventory leaves connector coverage incomplete, and a second expected PostgreSQL instance marked unreachable keeps the fleet aggregate `PARTIAL` even when the tested instance is drained. These controls validate aggregation logic only; they are not backed by a protected live connector registry or distributed instance coordinator. This prevents a per-instance result from being promoted to fleet completion.

**Evidence boundary:** this is a synthetic local connector and file-backed barrier, not an integration with the actual COVERT PULSE pool, an external pooler, proxy, worker, scheduler or credential gateway. The connector inventory and instance aggregation are fixture-level controls, not a production registry or distributed coordinator. The test does not establish multi-instance discovery, failover coverage, a bound for every authentication mechanism, or fleet-wide stable drain. CI must pass on the exact code head before this increment is marked verified. B18 remains disposable prototype work only; no production network/pooler changes, role administration, secret rotation, migration, deployment or customer-data processing is authorised.


### 21.10 B18c generation-bound connector inventory fixture (CI pending)

Extended the B18b disposable harness with PostgreSQL-backed fixture tables for connector registration, drain acknowledgements and instance state. Each expected connector is keyed by a drain-generation UUID. The acknowledgement table uses a composite foreign key to the exact `(connector_id, drain_generation)` registration, so an acknowledgement from an earlier generation or from an unregistered connector is rejected by the database. The coverage query joins on both identity and generation; an expected connector without an acknowledgement keeps coverage incomplete. The second-instance fixture remains unreachable, so fleet aggregation remains `PARTIAL`.

This is stronger than the previous shell-counter assertions: the generation and referential-integrity negative controls now execute in PostgreSQL. It is still a disposable test fixture. The schema is created and dropped by the harness; it is not protected by a separately authenticated registry authority, has no signed connector credentials, no authenticated runtime acknowledgement API, no monotonic state-transition API, no durable production audit, and no distributed coordinator. It does not establish that a live connector is the entity submitting its acknowledgement. CI must pass on the exact commit before this increment is verified.


### 21.11 B18d authenticated generation-bound connector acknowledgements (CI pending)

Added `apps/platform/database/tests/isolated-runtime-principal-connector-ack-b18d-prototype.sh` and wired it into the PostgreSQL 16 quality job.

The disposable proof creates distinct synthetic PostgreSQL LOGIN identities for two registered connectors, one unregistered connector, and a drain finaliser. The acknowledgement API derives connector identity from PostgreSQL `session_user`; callers cannot nominate another connector ID. The protected fixture registry binds each login role to one connector and one PostgreSQL instance. The API requires the exact active drain generation and a `draining` instance state.

Connector roles receive function execution only: direct writes to the acknowledgement table are denied. An unregistered login with function execution is rejected because it has no protected registry mapping. A stale generation and a post-terminal acknowledgement are rejected. An exact retry returns the original persisted acknowledgement receipt rather than creating a new one.

The separate finaliser identity cannot mark an instance stable-drained until every enabled connector in the fixture registry has acknowledged for that instance and generation. It changes only `draining` to `stable_drained`, creates a stable receipt, and returns that same receipt on an exact retry. An incomplete inventory blocks finalisation.

**Evidence boundary:** this is a disposable PostgreSQL 16 proof using synthetic LOGIN roles and a test-admin-created registry. It establishes database-authenticated role provenance for the tested direct PostgreSQL connections, not cryptographic identity for a remote workload behind a shared pooler or proxy. The registry provisioning process, credential lifecycle, operator approval, real connector quiescence, external ingress barriers, instance discovery, failover/replica coverage, fleet aggregation, durable production audit and production authority remain unimplemented/unverified. The SECURITY DEFINER owner is a high-trust component. CI must pass on the exact head before B18d is marked verified. No production changes are authorised.


### 21.12 B18e generation-bound connector inventory freeze (CI pending)

Added `apps/platform/database/tests/isolated-runtime-principal-inventory-freeze-b18e-prototype.sh` and wired it into the PostgreSQL 16 quality job.

The proof addresses a race left open by B18d: finalisation locked the instance-drain row and counted the currently enabled connector registry rows, but that alone did not prevent a concurrent registry insertion from changing the inventory underneath the completion decision.

B18e introduces a shared transaction-scoped advisory-lock protocol in the disposable fixture. Every connector registration trigger and the finaliser acquire the same instance-scoped lock before reading or changing drain state. The inventory is append-only during the drain generation; update and delete attempts are rejected. Registrations are accepted only while the matching instance generation remains `draining`. The finaliser waits for an in-flight registration transaction, then evaluates coverage against the resulting inventory. A concurrently registered connector without an acknowledgement keeps finalisation incomplete. After its acknowledgement, finalisation succeeds and exact retries return the same stable receipt. Late and stale-generation registrations are rejected after the terminal transition.

**Evidence boundary:** this is a disposable PostgreSQL 16 concurrency proof, not a production registry or distributed lock service. Advisory-lock correctness depends on every authorised registry writer and finaliser using the same protected database protocol. The harness uses a test-admin-created schema, synthetic connector IDs and a simplified append-only inventory. It does not prove production registration authority, connector identity, actual quiescence, multi-instance/fleet coordination, failover/replica coverage, or protection against superusers/table owners disabling triggers. B18e is pending exact-head CI; no production changes are authorised.
