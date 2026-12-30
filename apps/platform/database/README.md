# Platform database

The PostgreSQL migrations are applied in numeric order: `001_initial_tenant_schema.sql`, `002_follow_up_tasks_and_activity.sql`, then `003_trusted_identity_lookup.sql`, followed by `004_quotes.sql`, `005_invoices_and_payment_ledger.sql` and `006_invoice_payment_idempotency.sql`, followed by `007_quote_lifecycle_integrity.sql`.

## Runtime contract

- Apply migrations with a dedicated migration identity, never the application runtime identity.
- Application connections must use a non-superuser role with `NOBYPASSRLS`; do not connect as the table owner.
- Verify the production grants explicitly. The migration intentionally does not create roles or grant broad table privileges.
- For every request, derive the user and tenant from a verified server session. The repository rechecks the active membership and compares its database role with the principal role inside the transaction. Never accept either value from request JSON, query parameters or browser state.
- Start a database transaction and set `app.tenant_id` and `app.user_id` transaction-locally using parameterised `set_config(name, value, true)`. Execute all tenant reads/writes inside that transaction. Roll back on any failure.
- Pre-authentication membership resolution uses only `public.resolve_active_tenant_membership(issuer, subject, tenant_id)`. This fixed, read-only `SECURITY DEFINER` function is owned by `covert_pulse_identity_lookup_owner`, a `NOLOGIN`, non-superuser `BYPASSRLS` role with column-level SELECT on only identity, membership and tenant status fields. It has no write privileges and no schema CREATE after function ownership is transferred. PUBLIC execution is revoked. Grant EXECUTE only to the dedicated application runtime role.
- The runtime role itself must remain non-superuser and `NOBYPASSRLS`; it must not be a member of the identity function owner. It must not connect as the function owner or table owner.
- The function matches the verified issuer and subject, requested tenant, active membership and active tenant. It returns only the internal user ID, tenant ID and role. The application must still use the normal tenant transaction, which independently rechecks active membership, tenant status and role before every operation.
- Use a separate internal FORTISOMA service identity and database for platform operator data. Do not reuse a customer tenant context for internal records.

## Schema

The first migration creates tenants, identity-provider subject mappings, memberships, enquiries and append-only audit events. Migration 003 scopes external identity uniqueness to `(auth_issuer, auth_subject)` and adds the restricted pre-authentication membership lookup function. Migration 004 adds tenant-scoped quotations with GBP integer-pence amounts, versioned lifecycle state, expiry/decision timestamps and forced row-level security. Migration 005 adds tenant-scoped invoices and an immutable payment ledger, with at most one invoice linked to a quotation. Invoice value and received cash are separate records; payment entries are GBP integer pence and are either receipts or refunds linked to their original receipt. A database trigger serialises payment writes on the invoice row and rejects overpayments, refunds above the original receipt, and refunds that do not reference a receipt on the same invoice. The application service also checks invoice balances and updates invoice status in the same transaction as the ledger and activity/audit writes. Migration 006 adds tenant-scoped idempotency claims: a request hash and key are claimed and settled with the payment ledger entry in one transaction. A retry with the same key and payload resolves to the original ledger entry; reusing a key for a different payload is rejected. The runtime role requires SELECT/INSERT/UPDATE on the idempotency table, while DELETE is denied; a database trigger permits only the one-time null-to-payment settlement update.

Row-level security is enabled and forced for tenant metadata, identity mappings, tenant memberships, enquiries, audit events, quotations, invoices, invoice payment entries and invoice payment idempotency claims. Payment entries reject UPDATE and DELETE; corrections must be represented by additional ledger entries. Idempotency claims reject DELETE and permit only one guarded update from an unsettled claim to its matching payment entry. The authenticated request boundary's runtime-role readiness check requires invoice SELECT/INSERT/UPDATE and payment SELECT/INSERT while explicitly rejecting payment UPDATE/DELETE privileges. Missing tenant context returns no rows and denies writes. Cross-tenant writes are rejected by policy.


The commercial reporting service reads a single tenant-scoped aggregate inside the normal verified tenant transaction. It keeps accepted quotation value, issued invoice value, gross receipts, refunds, net cash collected and outstanding balances separate. Cash collected is calculated from immutable receipt/refund ledger entries, not from enquiry, quotation or invoice status.

## Verification

- Apply migration 007 only after reviewing the duplicate-acceptance preflight output. It deliberately aborts if an enquiry already has multiple accepted quotations; resolve those records explicitly rather than silently choosing a winner.
- On a disposable database containing migrations 001–006, run the migration-preflight test first, then the quote lifecycle concurrency test after migration 007 has succeeded:
  - `CP_DISPOSABLE_DATABASE_URL=postgres://.../covert_pulse_test node apps/platform/database/tests/quote-lifecycle-migration-preflight.mjs`
  - `CP_DISPOSABLE_DATABASE_URL=postgres://.../covert_pulse_test node apps/platform/database/tests/quote-lifecycle-concurrency.mjs`
- Both scripts refuse database names that do not contain `test`, `disposable` or `ci`. Use a dedicated disposable database with a test-only superuser or BYPASSRLS role able to create fixtures and inspect lock waits; never grant BYPASSRLS to the application runtime role. Never point these tests at customer or production data.

`tests/tenant-isolation.sql` is an executable integration test intended for a disposable PostgreSQL database. It verifies read isolation, cross-tenant write rejection, append-only audit and payment-ledger behaviour, invoice/payment tenant isolation, and the restricted identity lookup function, including revoked and cross-tenant membership rejection. Never run it against a database containing customer data.
