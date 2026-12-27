# Tenant authorization enforcement inventory

**Status:** Engineering inventory of the current branch. Not a security approval, architecture decision, or production readiness declaration.
**Source of truth inspected:** database migrations 001–006, `database/README.md`, and the disposable identity/authority prototypes.
**Purpose:** Identify where tenant authorization is currently enforced, where the authority-ordering experiment is not integrated, and what must be covered before a shared lock or other serialization mechanism could be relied on.

## 1. Relation and policy inventory

| Relation | Introduced | RLS forced | Current policy basis | Active-tenant predicate in policy |
|---|---:|---:|---|---:|
| `app_users` | 001 | Yes | Current user ID | No |
| `tenants` | 001 | Yes | Current tenant ID and active membership | No direct tenant-status check; row is tenant metadata |
| `tenant_memberships` | 001 | Yes | Current tenant/user IDs and active membership status | No |
| `enquiries` | 001 | Yes | Current tenant ID and active membership | No |
| `audit_events` | 001 | Yes | Current tenant ID and active membership | No |
| `follow_up_tasks` | 002 | Yes | Current tenant ID and active membership; write attribution constraints | No |
| `enquiry_activities` | 002 | Yes | Current tenant ID and active membership; actor attribution on insert | No |
| `quotes` | 004 | Yes | Current tenant ID and active membership; creator attribution on write | No |
| `invoices` | 005 | Yes | Current tenant ID and active membership; creator attribution on write | No |
| `invoice_payments` | 005 | Yes | Current tenant ID and active membership; recorder attribution on write | No |
| `invoice_payment_idempotency` | 006 | Yes | Current tenant ID and active membership; creator attribution on write | No |

The policy predicates use caller-settable PostgreSQL custom settings `app.tenant_id` and `app.user_id`. Transaction-local setting in application code prevents ordinary pool leakage, but does not make the settings authenticated against arbitrary SQL executed with the same runtime credential. The existing diagnostics intentionally demonstrate full valid-pair substitution.

The policies above generally test active membership, not active tenant status. The tenant transaction repository performs a separate tenant-status preflight, but that check is not an unavoidable serialization boundary shared with every direct SQL/RLS path. Existing diagnostics reproduce direct access under a suspended tenant and a suspension race. These are known security-boundary gaps, not theoretical concerns.

## 2. Non-table authorization entry points and database functions

### Pre-authentication identity lookup

Migration 003 defines `public.resolve_active_tenant_membership(issuer, subject, tenant_id)` as a read-only `SECURITY DEFINER` function. Its dedicated owner is `NOLOGIN`, non-superuser and `BYPASSRLS`, with narrowly granted column-level SELECT on `app_users`, `tenant_memberships` and `tenants`. PUBLIC execution is revoked and the documented runtime contract grants EXECUTE only to the runtime role.

The function checks active membership and active tenant status before tenant context exists. It is a privileged identity lookup exception, not a general business-data access API. Its owner, grants, function definition, execution exposure and migration idempotence remain part of the security review.

### Trigger functions

- `reject_audit_mutation` rejects UPDATE/DELETE on audit events.
- `reject_enquiry_activity_mutation` rejects UPDATE/DELETE on enquiry activities.
- `reject_invoice_payment_mutation` rejects UPDATE/DELETE on payment ledger rows.
- `enforce_invoice_payment_invariants` locks the invoice row with `FOR UPDATE` while validating payment arithmetic.
- `guard_invoice_payment_idempotency_mutation` restricts claim settlement to one guarded transition.

These triggers enforce append-only or payment-domain invariants. The invoice row lock serializes payment arithmetic for one invoice; it is not a tenant membership/revocation lock and must not be counted as an implementation of the authority-ordering protocol.

## 3. Application enforcement currently documented

The database README documents this request path:

1. Resolve an external issuer/subject and requested tenant through the restricted identity lookup.
2. Verify the application session and construct a server-side principal.
3. Start a tenant transaction and set transaction-local tenant/user GUCs.
4. Recheck active membership, compare database role to principal role, and check active tenant status before business operations.
5. Roll back on failure.

The preflight lookup and tenant transaction checks are important application controls, but current evidence does not show a common lock acquired by every protected operation and every authority mutation. A transaction-scoped advisory lock only orders participants that acquire the same key. The disposable advisory-lock prototype does not modify application repository code, RLS policies, triggers, grants, or any authority mutation path.

## 4. Required coverage before an authority fence can be accepted

The implementation review must enumerate and test every path in these categories:

- Every read and write repository method, including aggregate/reporting queries.
- Direct SQL and any code path that can obtain a runtime database connection.
- Every RLS `USING` and `WITH CHECK` policy, including new relations and future migrations.
- Every SECURITY DEFINER function, its callers, owner, grants and internal SQL.
- Every trigger function and cascaded database operation.
- Membership invitation, activation, suspension, revocation, role change and deletion.
- Tenant activation, suspension, closure and reactivation.
- Background workers, scheduled jobs, webhooks, retry/recovery paths and administrative tools.
- Migrations, repair scripts, support operations and any other privileged connection.
- Pool checkout, connection setup, transaction start, reconnect, failover and pooler behaviour.

For each path, evidence must show the same authoritative tenant/principal, authority version and serialization rule are used; no path can skip or substitute the lock; lock lifetime covers the protected database work through commit/rollback; and timeout, deadlock, missing authority, connection loss and uncertain commit fail closed.

A code search or checklist is not proof of runtime enforcement. Required evidence includes negative integration tests that deliberately attempt to bypass the common boundary, concurrent revocation/suspension tests, least-privilege role tests, and coverage of every supported transaction/pool mode.

## 5. Direct-SQL authority-lock bypass evidence

A disposable negative control now exercises the key gap in the proposed ordering mechanism. A non-owner, `NOBYPASSRLS` runtime role with direct SELECT/UPDATE grants updates a forced-RLS business table while a separate revocation transaction holds the exclusive advisory lock. The runtime SQL follows the current GUC + active-membership RLS pattern but does not acquire the shared advisory lock. The write is expected to commit before revocation commits because PostgreSQL advisory locks are cooperative and the RLS policy does not acquire one.

The test is intentionally a vulnerability reproduction. It is wired into the PostgreSQL CI job, but its result is not verified until the exact branch head's workflow completes. A successful negative-control test means the bypass was reproduced as expected; it does not mean the authorization boundary passed.

## 6. Explicitly unresolved

- The current GUC identity context is caller-settable under the shared runtime credential.
- Current RLS policies do not uniformly enforce active tenant status.
- Tenant suspension/revocation can race a protected transaction under the current preflight pattern.
- The advisory-lock prototype is not wired into protected paths or authority mutations.
- No production lock-key scheme, lock API, DB role topology, cryptographic proof, provider, key custody, or migration strategy has been selected.
- External poolers, multi-process fleet revocation, and connection-creation races remain unproven.
- Runtime grants must be inspected from the actual deployment role manifest; migrations intentionally do not create or grant the production runtime role.

## 7. Acceptance rule

Do not describe tenant isolation, suspension, revocation, or authority ordering as production-secure until the identified gaps are closed and the complete acceptance suite is verified against the exact candidate commit. This inventory authorizes documentation and disposable experiments only. It does not authorize production schema changes, role changes, credentials, deployment, or customer-data processing.

## 7. Concrete repository entry-point map (current branch)

The following map is derived from `apps/platform/src/infrastructure/postgres-repository.mjs`. Every method below runs on the same checked-out transaction client created by `withTenantTransaction`; none currently acquires the advisory lock used by the disposable ordering prototype.

| Repository entry point | Protected relations / operation | Current tenant boundary | Authority-fence status |
|---|---|---|---|
| `insertEnquiry` | `enquiries` INSERT | GUC + RLS + repository preflight | No common lock |
| `getEnquiry`, `listEnquiries` | `enquiries` SELECT | GUC + RLS + tenant predicate | No common lock |
| `updateEnquiry` | `enquiries` UPDATE | GUC + RLS + tenant predicate/version | No common lock |
| `insertFollowUpTask` | `follow_up_tasks` INSERT | GUC + RLS + tenant predicate | No common lock |
| `getFollowUpTask`, `listFollowUpTasks` | `follow_up_tasks` SELECT | GUC + RLS + tenant predicate | No common lock |
| `completeFollowUpTask`, `cancelFollowUpTask` | `follow_up_tasks` UPDATE | GUC + RLS + tenant predicate/version | No common lock |
| `insertQuote` | `quotes` INSERT | GUC + RLS + tenant predicate | No common lock |
| `getQuote`, `listQuotes` | `quotes` SELECT | GUC + RLS + tenant predicate | No common lock |
| `listDueQuotes` | `quotes` SELECT FOR UPDATE | GUC + RLS + tenant predicate | No common lock |
| `updateQuote` | `quotes` UPDATE | GUC + RLS + tenant predicate/version | No common lock |
| `insertInvoice` | `invoices` INSERT | GUC + RLS + tenant predicate | No common lock |
| `getInvoice`, `listInvoices` | `invoices` SELECT (optional invoice row lock) | GUC + RLS + tenant predicate | No common lock |
| `updateInvoice` | `invoices` UPDATE | GUC + RLS + tenant predicate/version | No common lock |
| `getCommercialSummary` | Aggregate SELECT over enquiries, quotes, invoices and invoice payments | GUC + RLS + tenant predicates in aggregates | No common lock |
| `claimInvoicePaymentIdempotency` | `invoice_payment_idempotency` INSERT/SELECT FOR UPDATE | GUC + RLS + tenant predicate | No common lock |
| `completeInvoicePaymentIdempotency` | `invoice_payment_idempotency` UPDATE | GUC + RLS + tenant predicate | No common lock |
| `getInvoicePayment`, `listInvoicePayments` | `invoice_payments` SELECT | GUC + RLS + tenant predicate | No common lock |
| `insertInvoicePayment` | `invoice_payments` INSERT; invokes invoice invariant trigger | GUC + RLS + trigger; invoice row lock for payment arithmetic only | No common lock |
| `appendActivity`, `listActivity` | `enquiry_activities` INSERT/SELECT | GUC + RLS + append-only trigger | No common lock |
| `appendAudit` | `audit_events` INSERT | GUC + RLS + append-only trigger | No common lock |

### Shared transaction wrapper

`withTenantTransaction` is the only connection acquisition point in this repository factory. Its current order is: validate principal UUID syntax; acquire a pool client; BEGIN; set transaction-local tenant/user GUCs; read active membership and compare role; read active tenant status; run the callback; COMMIT. There is no authority lock before the checks or protected work, no database-issued proof validation, and no shared lock protocol enforced by RLS or triggers. The constrained callback does not prevent other code holding the pool or another database client from creating a separate SQL entry point.

### Authority mutation paths still requiring a writer audit

The migrations define membership/tenant relations and the restricted pre-authentication identity lookup, but this repository factory contains no corresponding authority-mutation API. The complete application, operational scripts and deployment control plane must locate (or explicitly establish the absence of) membership activation/invitation, suspension/revocation, role change/deletion; tenant suspension/closure/reactivation; user disablement/identity-link changes; support/repair/migration paths; and background jobs, scheduled work, webhooks and retry handlers. Every discovered writer must acquire the matching exclusive boundary. Unenumerated writers are blockers, not assumed compliant.

### Negative-control bypass cases to add

Hold an exclusive authority lock in one session and attempt protected work through: (1) direct SELECT/INSERT/UPDATE/DELETE on every RLS relation; (2) every granted SECURITY DEFINER function; (3) trigger-invoking writes and cascades; (4) repository reads, writes and aggregates; (5) a separate pool/client that never acquired the lock; (6) missing, malformed, mismatched and substituted GUC context; and (7) every discovered membership/tenant writer. A successful protected operation while the lock is held demonstrates a bypass. Positive controls after release are mandatory. The current implementation is expected to fail these negative controls; they characterize the gap and are not a security pass.


## 8. RLS-enforced authority-fence prototype (disposable CI mechanics verified)

A new disposable prototype, `isolated-identity-authority-fence-prototype.mjs`, tests a stronger integration than the cooperative advisory-lock experiment:

- The forced-RLS business-table policy invokes one VOLATILE SECURITY DEFINER predicate in both `USING` and `WITH CHECK`.
- The predicate obtains the tenant's shared transaction-scoped advisory lock before checking active membership and active tenant status.
- Membership INSERT/UPDATE/DELETE and tenant status UPDATE/DELETE triggers obtain the corresponding exclusive transaction-scoped lock.
- The function owner is a dedicated NOLOGIN, non-superuser, NOBYPASSRLS role with SELECT on the authority lookup tables. The runtime role has no direct SELECT on membership or tenant tables and can invoke only the predicate.
- The test covers a positive active-authority read, protected work ordered before revocation, protected direct SQL ordered after revocation, and a protected read ordered after tenant suspension.

The critical concurrency assertion is that the RLS predicate waits for the exclusive lock, then its post-lock authority query sees the committed inactive/suspended state at READ COMMITTED. This is why the predicate is VOLATILE and why the exact post-wait integration outcome matters; merely acquiring a lock or declaring a function VOLATILE is not sufficient evidence.

The prototype passed on exact commit `6eff2e7e4d119d466703af80af9feee44c8d2127` in push workflow `52157167284` (PostgreSQL job `161281408579`) and pull-request workflow `52157171442`. It verifies these mechanics only for the disposable schema, PostgreSQL 16 and READ COMMITTED. It does not prove all production RLS policies use the helper, every authority writer is covered, multi-tenant lock ordering is deadlock-safe, lock-key governance is adequate, or pooler/fleet behaviour is correct. It also does not solve caller-controlled GUC identity substitution: the user ID remains supplied through a caller-settable setting, so arbitrary SQL may still impersonate another valid principal. Identity provenance and authority freshness are separate security requirements.

No production migration, grant, runtime role, repository path, provider, credential, or customer-data permission has been changed or approved by this experiment.


### 8.1 Transaction snapshot boundary — REPEATABLE READ challenge (negative control reproduced)

The disposable authority-fence test now establishes a REPEATABLE READ transaction snapshot before a separate transaction commits membership revocation. The original transaction then issues protected direct SQL through forced RLS, whose VOLATILE SECURITY DEFINER predicate acquires the shared advisory lock after revocation has committed. The expected negative control is that the old REPEATABLE READ snapshot still reports the membership as active and admits the read. The exact-head CI run reproduced this result: the old REPEATABLE READ snapshot still reported active membership and admitted the read. Correct lock acquisition alone does not refresh a transaction-wide snapshot.

The negative control is intentionally expected to reproduce stale-snapshot admission; it is not a passing security assertion. Safe ordering has so far been demonstrated only at READ COMMITTED. If the negative control reproduces, a production design must either strictly constrain protected transactions to READ COMMITTED with enforcement at the database boundary, or use an authority-validation design that remains correct under the application's supported isolation levels. SERIALIZABLE remains untested. The reproduction is a successful negative control, not a security pass.

The disposable cleanup was also corrected to drop the schema (and dependent policy/trigger functions) before dropping role-owned grants, addressing a cleanup dependency warning observed in the prior CI run.


### 8.2 Paired-GUC identity substitution negative control (verified vulnerability reproduction)

The authority-fence prototype now includes two tenants and two matching active users. Its forced-RLS policy requires the row tenant to match `app.tenant_id` and requires the authority helper to validate `app.user_id` membership. Starting from Tenant A / User A, the runtime SQL role changes only the tenant setting to Tenant B (denied), then only the user setting to User B (denied), and finally changes both settings to the valid Tenant B / User B pair. The exact-head CI run confirmed the negative control: the complete pair substitution read Tenant B's record successfully.

This demonstrates the remaining identity-provenance gap even when the row tenant is explicitly compared with the tenant GUC: custom settings are caller-settable by arbitrary SQL under the shared runtime credential. A successful test is an expected vulnerability reproduction, not evidence of tenant isolation. This result is verified on commit `6eff2e7e4d119d466703af80af9feee44c8d2127`, push workflow `52157167284`, PostgreSQL job `161281408579`, and pull-request workflow `52157171442`. Production remains blocked pending an independently authenticated identity context or a materially different database identity boundary, together with full adversarial integration coverage.


### 8.3 Exact-head CI evidence and interpretation

At commit `6eff2e7e4d119d466703af80af9feee44c8d2127`, both push workflow `52157167284` and pull-request workflow `52157171442` completed successfully. The push workflow's PostgreSQL tenant-isolation job `161281408579` completed all steps, including the node-postgres pool revocation prototype, independent-pool revocation, transaction-scoped ordering, direct SQL bypass negative control, RLS authority-fence prototype and tenant-suspension ordering diagnostic. The build-and-test job `161281408974` also completed successfully, including browser checks.

The paired-GUC result is explicit: tenant-only substitution was denied; user-only substitution was denied; changing both caller-settable settings to a different valid tenant/user pair admitted cross-tenant access. The REPEATABLE READ negative control also admitted a protected read after revocation committed, using the transaction's earlier snapshot. Both are expected vulnerability reproductions.

The authority-fence positive ordering result remains bounded to READ COMMITTED and the disposable schema. SERIALIZABLE, production policy coverage, all authority writers, deterministic multi-tenant lock ordering/deadlock behaviour, pooler/fleet semantics and trusted identity provenance remain unresolved. These CI results do not authorize production use, real customer data, or any provider, key, role, migration or deployment decision.


### 8.4 B6 exact-head PostgreSQL evidence — commit `3f637488`

Push workflow `52157742994`, PostgreSQL job `161283266896`, completed successfully on exact head `3f637488e447dd8047bbbb2af9115ad555d47788`.

The run verified the node-postgres single-pool and independent-pool revocation prototypes, both transaction-scoped advisory-lock ordering cases, the RLS authority-fence READ COMMITTED experiment, and the paired-GUC and REPEATABLE READ negative controls. It also reproduced the direct-SQL lock bypass and the tenant-suspension preflight race. The paired-GUC test denied tenant-only and user-only substitutions but admitted a different valid tenant/user pair when both caller-settable GUCs were changed. The REPEATABLE READ test admitted a protected read using its pre-revocation snapshot after revocation committed.

These results are bounded to disposable PostgreSQL 16 experiments. The positive mechanics do not establish a production trust boundary. The negative controls confirm unresolved gaps: caller-controlled identity provenance, stale snapshots outside the tested READ COMMITTED condition, SQL paths that do not acquire the authority lock, and tenant-suspension ordering through the existing repository preflight. The tenant-suspension diagnostic rolled back its test write. At the time of this entry, the build-and-test and PR workflows had not yet completed on this head. Production remains blocked.
