# Platform database

The initial PostgreSQL migration is `migrations/001_initial_tenant_schema.sql`.

## Runtime contract

- Apply migrations with a dedicated migration identity, never the application runtime identity.
- Application connections must use a non-superuser role with `NOBYPASSRLS`; do not connect as the table owner.
- Verify the production grants explicitly. The migration intentionally does not create roles or grant broad table privileges.
- For every request, derive the user and tenant from a verified server session. The repository rechecks the active membership and compares its database role with the principal role inside the transaction. Never accept either value from request JSON, query parameters or browser state.
- Start a database transaction and set `app.tenant_id` and `app.user_id` transaction-locally using parameterised `set_config(name, value, true)`. Execute all tenant reads/writes inside that transaction. Roll back on any failure.
- The membership lookup itself must run in a transaction with the candidate tenant and authenticated user context; reject missing, revoked or suspended membership before constructing the application principal.
- Use a separate internal FORTISOMA service identity and database for platform operator data. Do not reuse a customer tenant context for internal records.

## Schema

The first migration creates tenants, identity-provider subject mappings, memberships, enquiries and append-only audit events. Enquiries use GBP as the initial product currency at the domain layer; monetary quote columns are intentionally deferred until the quote model is implemented.

Row-level security is enabled and forced for tenant metadata, identity mappings, tenant memberships, enquiries and audit events. Missing tenant context returns no rows and denies writes. Cross-tenant writes are rejected by policy.

## Verification

`tests/tenant-isolation.sql` is an executable integration test intended for a disposable PostgreSQL database. It verifies read isolation, cross-tenant write rejection and append-only audit behaviour. Never run it against a database containing customer data.
