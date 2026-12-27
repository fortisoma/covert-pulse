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

## 5. Explicitly unresolved

- The current GUC identity context is caller-settable under the shared runtime credential.
- Current RLS policies do not uniformly enforce active tenant status.
- Tenant suspension/revocation can race a protected transaction under the current preflight pattern.
- The advisory-lock prototype is not wired into protected paths or authority mutations.
- No production lock-key scheme, lock API, DB role topology, cryptographic proof, provider, key custody, or migration strategy has been selected.
- External poolers, multi-process fleet revocation, and connection-creation races remain unproven.
- Runtime grants must be inspected from the actual deployment role manifest; migrations intentionally do not create or grant the production runtime role.

## 6. Acceptance rule

Do not describe tenant isolation, suspension, revocation, or authority ordering as production-secure until the identified gaps are closed and the complete acceptance suite is verified against the exact candidate commit. This inventory authorizes documentation and disposable experiments only. It does not authorize production schema changes, role changes, credentials, deployment, or customer-data processing.
